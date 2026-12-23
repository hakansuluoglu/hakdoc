/* eslint-disable @typescript-eslint/no-explicit-any */
// The `hypermd` stream mode: a wrapper around the `markdown` mode of ./markdown-mode that adds
// frontmatter, math, tables, hashtags, link kinds, the `HyperMD-*` line classes and the `hmd-*`
// token classes of design/compat/editor.md §5.
//
// Derived from the MIT-licensed HyperMD mode (`src/mode/hypermd.ts`):
//   Copyright (C) 2017-2018 by laobubu <laobubu@gmail.com>
//   Distributed under an MIT license: http://codemirror.net/LICENSE

type Stream = any;
type State = any;

const listRE = /^(?:[*\-+]|^[0-9]+([.)]))\s+/;
// from CodeMirror/mode/gfm
const urlRE =
  /^((?:(?:aaas?|about|acap|adiumxtra|af[ps]|aim|apt|attachment|aw|beshare|bitcoin|bolo|callto|cap|chrome(?:-extension)?|cid|coap|com-eventbrite-attendee|content|crid|cvs|data|dav|dict|dlna-(?:playcontainer|playsingle)|dns|doi|dtn|dvb|ed2k|facetime|feed|file|finger|fish|ftp|geo|gg|git|gizmoproject|go|gopher|gtalk|h323|hcp|https?|iax|icap|icon|im|imap|info|ipn|ipp|irc[6s]?|iris(?:\.beep|\.lwz|\.xpc|\.xpcs)?|itms|jar|javascript|jms|keyparc|lastfm|ldaps?|magnet|mailto|maps|market|message|mid|mms|ms-help|msnim|msrps?|mtqp|mumble|mupdate|mvn|news|nfs|nih?|nntp|notes|obsidian|oid|opaquelocktoken|palm|paparazzi|platform|pop|pres|proxy|psyc|query|res(?:ource)?|rmi|rsync|rtmp|rtsp|secondlife|service|session|sftp|sgn|shttp|sieve|sips?|skype|sm[bs]|snmp|soap\.beeps?|soldat|spotify|ssh|steam|svn|tag|teamspeak|tel(?:net)?|tftp|things|thismessage|tip|tn3270|tv|udp|unreal|urn|ut2004|vemmi|ventrilo|view-source|webcal|wss?|wtai|wyciwyg|xcon(?:-userid)?|xfire|xmlrpc\.beeps?|xmpp|xri|ymsgr|z39\.50[rs]?):(?:\/{1,3}|[a-z0-9%])|www\d{0,3}[.]|[a-z0-9.\-]+[.][a-z]{2,4}\/)(?:[^\s()<>]|\([^\s()<>]*\))+(?:\([^\s()<>]*\)|[^\s`*!()\[\]{};:'".,<>?«»“”‘’]))/i;
const emailRE = /^[a-zA-Z0-9._%+-]+@(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}/;
// A tag body: anything but white space and punctuation other than `_`, `-` and `/`.
const tagRE = /^[^ -⁯⸀-⹿'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]+/;
const tagCharRE = /[^ -⁯⸀-⹿'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]/;
const rtlRE = /[֐-״؀-ۿ܀-ࢬﭐ-﷿]/;

const enum HashtagType {
  NONE = 0,
  NORMAL,
}

const enum TableType {
  NONE = 0,
  SIMPLE, //   table | column
  NORMAL, // | table | column |
}

const SimpleTableRE = /^\s*[^|].*?\|.*[^|]\s*$/;
const SimpleTableLooseRE = /^\s*[^|].*\|/; // unfinished | row
const NormalTableRE = /^\s*\|[^|]+\|.+\|\s*$/;
const NormalTableLooseRE = /^\s*\|/; // | unfinished row

const enum NextMaybe {
  NONE = 0,
  FRONT_MATTER, // only appears once, for each Doc
  FRONT_MATTER_END, // endline of front_matter not reached
}

const enum LinkType {
  NONE = 0,
  BARELINK, // [link]
  NORMAL, // [text](url) or [text][doc]
  BARELINK2, // [some-name][]  except latter []
  FOOTREF2, // [text][doc]  the [doc] part
}

const linkStyle: Record<number, string> = {
  [LinkType.BARELINK]: 'hmd-barelink',
  [LinkType.BARELINK2]: 'hmd-barelink2',
  [LinkType.FOOTREF2]: 'hmd-footref2',
};

function resetTable(state: State): void {
  state.hmdTable = TableType.NONE;
  state.hmdTableColumns = [];
  state.hmdTableCol = state.hmdTableRow = 0;
  state.hmdTableRTL = false;
}

/** The `tag-<id>` class of a tag: its text with every character outside `[A-Za-z0-9_-]` removed. */
export function tagClass(text: string): string {
  return 'tag-' + text.replace(/[^A-Za-z0-9_-]/g, '');
}

const defaultTokenTypeOverrides: Record<string, string> = {
  hr: 'line-HyperMD-hr line-background-HyperMD-hr-bg hr',
  list1: 'list-1',
  list2: 'list-2',
  list3: 'list-3',
  code: 'inline-code',
  hashtag: 'hashtag meta',
};

/** Options of the `hypermd` mode with their defaults (design/compat/editor.md §5.3). */
export interface HyperMDOptions {
  front_matter?: boolean;
  math?: boolean;
  table?: boolean;
  toc?: boolean;
  orgModeMarkup?: boolean;
  hashtag?: boolean;
  fencedCodeBlockHighlighting?: boolean;
  highlightFormatting?: boolean;
  taskLists?: boolean;
  strikethrough?: boolean;
  highlight?: boolean;
  headers?: boolean;
  blockquotes?: boolean;
  indentedCode?: boolean;
  lists?: boolean;
  hr?: boolean;
  blockId?: boolean;
  emoji?: boolean;
  tokenTypeOverrides?: Record<string, string>;
}

export function defineHyperMDMode(CodeMirror: any): void {
  CodeMirror.defineMode(
    'hypermd',
    function (cmCfg: any, modeCfgUser: any) {
      const modeCfg: any = {
        front_matter: true,
        math: true,
        table: true,
        toc: true, // support [TOC] and [TOCM]
        orgModeMarkup: true, // support OrgMode-like Markup like #+TITLE: my document
        hashtag: true, // support #hashtag

        fencedCodeBlockHighlighting: true,
        name: 'markdown',
        highlightFormatting: true,
        taskLists: true,
        strikethrough: true,
        highlight: true,
        headers: true,
        blockquotes: true,
        indentedCode: true,
        lists: true,
        hr: true,
        blockId: true,
        emoji: false,

        tokenTypeOverrides: defaultTokenTypeOverrides,
      };
      Object.assign(modeCfg, modeCfgUser);
      if (modeCfg.tokenTypeOverrides !== defaultTokenTypeOverrides) {
        modeCfg.tokenTypeOverrides = Object.assign({}, defaultTokenTypeOverrides, modeCfg.tokenTypeOverrides);
      }
      modeCfg.name = 'markdown';

      const rawMode: any = CodeMirror.getMode(cmCfg, modeCfg);
      const newMode: any = { ...rawMode };

      newMode.startState = function () {
        const ans = rawMode.startState();
        resetTable(ans);
        ans.hmdOverride = null;
        ans.hmdInnerExitChecker = null;
        ans.hmdInnerMode = null;
        ans.hmdInnerState = null;
        ans.hmdInnerStyle = null;
        ans.hmdMath = 0;
        ans.hmdMathEnd = -1;
        ans.hmdLinkType = LinkType.NONE;
        ans.hmdNextMaybe = modeCfg.front_matter ? NextMaybe.FRONT_MATTER : NextMaybe.NONE;
        ans.hmdHashtag = HashtagType.NONE;
        return ans;
      };

      const copiedKeys = [
        'hmdLinkType',
        'hmdNextMaybe',
        'hmdTable',
        'hmdTableCol',
        'hmdTableRow',
        'hmdTableRTL',
        'hmdOverride',
        'hmdInnerMode',
        'hmdInnerStyle',
        'hmdInnerExitChecker',
        'hmdMath',
        'hmdMathEnd',
        'hmdHashtag',
      ];

      newMode.copyState = function (s: State) {
        const ans = rawMode.copyState(s);
        for (const key of copiedKeys) ans[key] = s[key];
        ans.hmdTableColumns = s.hmdTableColumns.slice(0);
        ans.hmdInnerState = s.hmdInnerMode ? CodeMirror.copyState(s.hmdInnerMode, s.hmdInnerState) : null;
        return ans;
      };

      newMode.blankLine = function (state: State) {
        let ans: string | void = '';

        const innerMode = state.hmdInnerMode;
        if (innerMode) {
          if (innerMode.blankLine) ans = innerMode.blankLine(state.hmdInnerState);
          if (state.hmdMath == 2) ans = (ans || '') + mathLineClass(state);
        } else {
          if (state.footnote) ans = ' line-HyperMD-footnote';
          rawMode.blankLine(state);
        }
        // Frontmatter starts on the very first line only.
        if (state.hmdNextMaybe === NextMaybe.FRONT_MATTER) state.hmdNextMaybe = NextMaybe.NONE;

        if (!ans) ans = '';

        if (state.code === -1) {
          ans += ' line-HyperMD-codeblock line-background-HyperMD-codeblock-bg';
          if (state.listStack.length) ans += ' line-HyperMD-list-line line-HyperMD-list-line-nobullet';
        }
        resetTable(state);
        return ans.trim() || null;
      };

      newMode.indent = function (state: State, ...rest: unknown[]) {
        const mode = state.hmdInnerMode || rawMode;
        const f = mode.indent;

        if (typeof f === 'function') return f.call(mode, state.hmdInnerMode ? state.hmdInnerState : state, ...rest);
        return CodeMirror.Pass;
      };

      newMode.innerMode = function (state: State) {
        if (state.hmdInnerMode) return { mode: state.hmdInnerMode, state: state.hmdInnerState };
        return rawMode.innerMode(state);
      };

      /** Line classes of a `$$` block line: inside a quote the quote classes take their place. */
      function mathLineClass(state: State): string {
        if (state.quote) return ` line-HyperMD-quote line-HyperMD-quote-${state.quote} line-HyperMD-quote-lazy`;
        return ' line-HyperMD-math';
      }

      /** Line classes every quote line gets from its last token. */
      function quoteLineClass(stream: Stream, state: State): string {
        if (!state.quote || !stream.eol()) return '';
        let ans = ' line-HyperMD-quote line-HyperMD-quote-' + state.quote;
        if (!/^ {0,3}>/.test(stream.string)) ans += ' line-HyperMD-quote-lazy'; // ">" is omitted
        return ans;
      }

      /** Position of the `$` that closes inline math opened at `from`, or -1. */
      function inlineMathEnd(text: string, from: number): number {
        const first = text.charAt(from + 1);
        if (!first || first == '$' || /\s/.test(first)) return -1;
        for (let i = from + 2; i < text.length; i++) {
          const ch = text.charAt(i);
          if (ch == '\\') {
            i++;
          } else if (ch == '$') {
            if (/\s/.test(text.charAt(i - 1)) || /\d/.test(text.charAt(i + 1))) continue;
            return i;
          }
        }
        return -1;
      }

      newMode.token = function (stream: Stream, state: State) {
        // Markdown measures indentation with four-column tabs whatever the editor shows.
        stream.tabSize = 4;

        if (state.hmdOverride) return state.hmdOverride(stream, state);

        if (state.hmdNextMaybe === NextMaybe.FRONT_MATTER) {
          // Only appears once for each Doc
          if (stream.string === '---') {
            state.hmdNextMaybe = NextMaybe.FRONT_MATTER_END;
            return enterMode(stream, state, 'yaml', {
              style: 'hmd-frontmatter',
              fallbackMode: () => createDummyMode('---'),
              exitChecker: function (stream: Stream, state: State) {
                if (stream.string === '---') {
                  // found the endline of front_matter
                  state.hmdNextMaybe = NextMaybe.NONE;
                  return { endPos: 3 };
                } else {
                  return null;
                }
              },
            });
          } else {
            state.hmdNextMaybe = NextMaybe.NONE;
          }
        }

        const wasInHTML = rawMode.inHtmlBlock(state);
        const wasInCodeFence = state.code === -1;
        const bol = stream.start === 0;

        const wasLinkText = state.linkText;
        const wasLinkHref = state.linkHref;

        let inMarkdown = !(wasInCodeFence || wasInHTML);
        let inMarkdownInline = inMarkdown && !(state.code || state.indentedCode || state.linkHref || state.wikilink || state.quoteFence);

        let ans = '';
        let tmp: RegExpMatchArray | null;

        if (inMarkdown) {
          // now implement some extra features that require higher priority than CodeMirror's markdown

          //#region Math
          if (modeCfg.math && inMarkdownInline && (tmp = stream.match(/^\${1,2}/, false))) {
            const endTag = tmp[0];
            const mathLevel = endTag.length;
            const end = mathLevel === 2 ? -1 : inlineMathEnd(stream.string, stream.pos);
            if (mathLevel === 2 || end > -1) {
              // $$ may span lines, $ must be paired
              const texMode = CodeMirror.getMode(cmCfg, { name: 'stex' });
              const noTexMode = texMode.name !== 'stex';
              // A `$$` with nothing but indentation or quote markers before it opens a block.
              const block = mathLevel === 2 && /^[\s>]*$/.test(stream.string.slice(0, stream.pos));
              state.hmdMath = block ? 2 : 1;
              state.hmdMathEnd = end;
              ans += enterMode(stream, state, texMode, {
                style: 'math',
                skipFirstToken: noTexMode, // if stex mode exists, current token is valid in stex
                fallbackMode: () => createDummyMode(endTag),
                exitChecker: mathExitChecker(endTag),
              });
              if (noTexMode) stream.pos += endTag.length;
              ans += ' formatting formatting-math formatting-math-begin';
              if (mathLevel === 2) ans += ' math-block';
              if (block) ans += mathLineClass(state);
              else ans += quoteLineClass(stream, state);
              return ans;
            }
          }
          //#endregion

          //#region [OrgMode] markup
          if (bol && modeCfg.orgModeMarkup && (tmp = stream.match(/^#\+(\w+:?)\s*/))) {
            // Support #+TITLE: This is the title of the document

            if (!stream.eol()) {
              state.hmdOverride = (stream: Stream, state: State) => {
                stream.skipToEnd();
                state.hmdOverride = null;
                return 'string hmd-orgmode-markup';
              };
            }

            return 'meta formatting-hmd-orgmode-markup hmd-orgmode-markup line-HyperMD-orgmode-markup';
          }
          //#endregion

          //#region [TOC] in a single line
          if (bol && modeCfg.toc && stream.match(/^\[TOCM?\]\s*$/i)) {
            return 'meta line-HyperMD-toc hmd-toc';
          }
          //#endregion

          //#region Extra markdown inline extension
          if (inMarkdownInline && !bol && !state.hmdLinkType && !state.linkText && !state.image && rawMode.inPlainInline(state)) {
            // transform unformatted URL into link
            const before = stream.string.charAt(stream.pos - 1);
            if (!/[\w@.]/.test(before) && (stream.match(urlRE) || stream.match(emailRE))) {
              return 'url' + quoteLineClass(stream, state);
            }
          }
          //#endregion
        }

        // now enter markdown

        const fresh = bol && state.thisLine.stream !== stream;
        ans += ' ' + (rawMode.token(stream, state) || '');

        // A bare URL at the very start of a line: the markdown mode has to see the line first, so
        // that block constructs (setext headings, lists, quotes) are recognised.
        if (fresh && inMarkdownInline && !rawMode.inHtmlBlock(state) && state.code !== -1 && /^\s*$/.test(ans)) {
          const from = stream.start;
          const rest = stream.string.slice(from);
          const m = urlRE.exec(rest) || emailRE.exec(rest);
          if (m && m.index == 0 && !state.linkText && !state.hmdLinkType) {
            stream.pos = from + m[0].length;
            state.hmdHashtag = HashtagType.NONE;
            return ('url' + ans + quoteLineClass(stream, state)).trim();
          }
        }

        // add extra styles
        if (state.hmdHashtag !== HashtagType.NONE) {
          ans += ' ' + modeCfg.tokenTypeOverrides.hashtag;
        }

        const inHTML = rawMode.inHtmlBlock(state);
        const inCodeFence = state.code === -1;
        inMarkdown = inMarkdown && !(inHTML || inCodeFence);
        inMarkdownInline = inMarkdownInline && inMarkdown && !(state.code || state.indentedCode || state.linkHref || state.wikilink || state.quoteFence);

        let current: string = stream.current();

        if (inHTML != wasInHTML) {
          if (inHTML) {
            ans += ' hmd-html-begin';
          } else {
            ans += ' hmd-html-end';
          }
        }

        if (wasInCodeFence || inCodeFence) {
          ans = ans.replace('inline-code', '');
          ans += ' hmd-codeblock line-HyperMD-codeblock line-background-HyperMD-codeblock-bg';
          if (inCodeFence !== wasInCodeFence) {
            if (!inCodeFence) ans += ' line-HyperMD-codeblock-end line-background-HyperMD-codeblock-end-bg';
            else if (!wasInCodeFence) ans += ' line-HyperMD-codeblock-begin line-background-HyperMD-codeblock-begin-bg';
          }
          // A fenced block inside a list item keeps the item's hanging indent.
          if (state.listStack.length) ans += ' line-HyperMD-list-line line-HyperMD-list-line-nobullet';
        }

        if (state.thisLine.footnote && bol) ans += ' line-HyperMD-footnote';

        if (inMarkdown) {
          let tableType: TableType = state.hmdTable;

          //#region [Table] Reset
          if (bol && tableType) {
            const rowRE = tableType == TableType.SIMPLE ? SimpleTableLooseRE : NormalTableLooseRE;
            if (rowRE.test(stream.string)) {
              // still in table
              state.hmdTableCol = 0;
              state.hmdTableRow++;
            } else {
              // end of a table
              resetTable(state);
              tableType = TableType.NONE;
            }
          }
          //#endregion

          //#region Header, indentedCode, quote

          if (bol && state.header) {
            if (/^(?:---+|===+)\s*$/.test(stream.string) && state.prevLine && state.prevLine.header) {
              ans += ' line-HyperMD-header-line line-HyperMD-header-line-' + state.header;
            } else {
              ans += ' line-HyperMD-header line-HyperMD-header-' + state.header;
            }
          }

          if (state.indentedCode) {
            ans += ' hmd-indented-code';
          }

          //#endregion

          //#region List

          const maxNonCodeIndentation = (state.listStack[state.listStack.length - 1] || 0) + 3;
          const tokenIsIndent = bol && /^\s+$/.test(current) && (state.list !== false || stream.indentation() <= maxNonCodeIndentation);
          const tokenIsListBullet = state.list && /formatting-list/.test(ans);

          if (modeCfg.lists && (tokenIsListBullet || (tokenIsIndent && (state.list !== false || stream.match(listRE, false))))) {
            let listLevel = (state.listStack && state.listStack.length) || 0;
            if (tokenIsIndent) {
              if (stream.match(listRE, false)) {
                // next token is 1. 2. or bullet
                if (state.list === false) listLevel++;
              } else {
                while (listLevel > 0 && stream.pos < state.listStack[listLevel - 1]) {
                  listLevel--; // find the real indent level
                }
                if (!listLevel) {
                  // not even a list
                  return (ans + quoteLineClass(stream, state)).trim() || null;
                }
                ans += ` line-HyperMD-list-line-nobullet line-HyperMD-list-line line-HyperMD-list-line-${listLevel}`;
              }
              ans += ` hmd-list-indent hmd-list-indent-${listLevel}`;
            } else if (tokenIsListBullet) {
              // no space before bullet!
              ans += ` line-HyperMD-list-line line-HyperMD-list-line-${listLevel}`;
            }
          }

          //#endregion

          //#region Link, BareLink, Footnote etc

          if (wasLinkText !== state.linkText) {
            if (!wasLinkText) {
              // entering a link
              tmp = stream.match(/^([^\]]+)\](\(| ?\[|:)?/, false);
              if (!tmp) {
                // maybe met a line-break in link text?
                state.hmdLinkType = LinkType.BARELINK;
              } else if (!tmp[2]) {
                // barelink
                state.hmdLinkType = LinkType.BARELINK;
              } else if ((tmp[2] === '[' || tmp[2] === ' [') && stream.string.charAt(stream.pos + tmp[0].length) === ']') {
                // [barelink2][]
                state.hmdLinkType = LinkType.BARELINK2;
              } else {
                state.hmdLinkType = LinkType.NORMAL;
              }
            } else {
              // leaving a link
              if (state.hmdLinkType in linkStyle) ans += ' ' + linkStyle[state.hmdLinkType];
              state.hmdLinkType = LinkType.NONE;
            }
          }

          if (wasLinkHref !== state.linkHref) {
            if (!wasLinkHref) {
              // [link][doc] the [doc] part
              if (current === '[' && stream.peek() !== ']') {
                state.hmdLinkType = LinkType.FOOTREF2;
              }
            } else if (state.hmdLinkType) {
              // leaving a Href
              if (state.hmdLinkType in linkStyle) ans += ' ' + linkStyle[state.hmdLinkType];
              state.hmdLinkType = LinkType.NONE;
            }
          }

          if (state.hmdLinkType !== LinkType.NONE) {
            if (state.hmdLinkType in linkStyle) ans += ' ' + linkStyle[state.hmdLinkType];
          }

          //#endregion

          //#region start of an escaped char
          if (/formatting-escape/.test(ans) && current.length > 1) {
            // CodeMirror merge backslash and escaped char into one token, which is not good
            // Use hmdOverride to separate them

            const escapedLength = current.length - 1;
            const escapedCharStyle = ans.replace('formatting-escape', 'escape') + ' hmd-escape-char';
            state.hmdOverride = (stream: Stream, state: State) => {
              // one-time token() func
              stream.pos += escapedLength;
              state.hmdOverride = null;
              return (escapedCharStyle + quoteLineClass(stream, state)).trim();
            };

            ans += ' hmd-escape-backslash';
            stream.pos -= escapedLength;
            return ans;
          }
          //#endregion

          //#region [Table] Creating Table and style Table Separators

          if (!ans.trim() && modeCfg.table) {
            // string is unformatted

            let isTableSep = false;

            if (current.charAt(0) === '|') {
              // is "|xxxxxx", separate "|" and "xxxxxx"
              stream.pos = stream.start + 1; // rewind to end of "|"
              current = '|';
              isTableSep = true;
            }

            if (isTableSep) {
              // if not inside a table, try to construct one
              if (!tableType) {
                // check 1: current line meet the table format
                if (SimpleTableRE.test(stream.string)) tableType = TableType.SIMPLE;
                else if (NormalTableRE.test(stream.string)) tableType = TableType.NORMAL;

                // check 2: check every column's alignment style
                let rowStyles: string[] = [];
                if (tableType) {
                  let nextLine: string = stream.lookAhead(1) || '';

                  if (tableType === TableType.NORMAL) {
                    if (!NormalTableRE.test(nextLine)) {
                      tableType = TableType.NONE;
                    } else {
                      // remove leading / tailing pipe char
                      nextLine = nextLine.replace(/^\s*\|/, '').replace(/\|\s*$/, '');
                    }
                  } else if (tableType === TableType.SIMPLE) {
                    if (!SimpleTableRE.test(nextLine)) {
                      tableType = TableType.NONE;
                    }
                  }

                  if (tableType) {
                    rowStyles = nextLine.split('|');
                    for (let i = 0; i < rowStyles.length; i++) {
                      let row = rowStyles[i]!;

                      if (/^\s*-+\s*:\s*$/.test(row)) row = 'right';
                      else if (/^\s*:\s*-+\s*$/.test(row)) row = 'left';
                      else if (/^\s*:\s*-+\s*:\s*$/.test(row)) row = 'center';
                      else if (/^\s*-+\s*$/.test(row)) row = 'default';
                      else {
                        // ouch, can't be a table
                        tableType = TableType.NONE;
                        break;
                      }

                      rowStyles[i] = row;
                    }
                  }
                }

                // step 3: made it
                if (tableType) {
                  // successfully made one
                  state.hmdTable = tableType;
                  state.hmdTableColumns = rowStyles;
                  state.hmdTableRow = state.hmdTableCol = 0;
                  state.hmdTableRTL = rtlRE.test(stream.string);
                }
              }

              // then
              if (tableType) {
                const colUbound = state.hmdTableColumns.length - 1;
                if (
                  tableType === TableType.NORMAL &&
                  ((state.hmdTableCol === 0 && /^\s*\|$/.test(stream.string.slice(0, stream.pos))) || stream.match(/^\s*$/, false))
                ) {
                  ans += ` hmd-table-sep hmd-table-sep-dummy`;
                } else if (state.hmdTableCol < colUbound) {
                  const row = state.hmdTableRow;
                  const col = state.hmdTableCol++;
                  if (col == 0) {
                    ans += ` line-HyperMD-table-${tableType} line-HyperMD-table-row line-HyperMD-table-row-${row}`;
                    if (state.hmdTableRTL) ans += ' line-HyperMD-table-rtl';
                  }
                  ans += ` hmd-table-sep hmd-table-sep-${col}`;
                }
              }
            }
          }
          //#endregion

          //#region HTML Block
          //
          // See https://github.github.com/gfm/#html-blocks type3-5

          if (inMarkdownInline && current === '<') {
            let endTag: string | null = null;
            if (stream.match(/^![A-Z]+/)) endTag = '>';
            else if (stream.match('?')) endTag = '?>';
            else if (stream.match('![CDATA[')) endTag = ']]>';

            if (endTag != null) {
              return enterMode(stream, state, null, {
                endTag,
                style: (ans + ' comment hmd-cdata-html').trim(),
              });
            }
          }

          //#endregion

          //#region Hashtag
          if (modeCfg.hashtag && inMarkdownInline) {
            switch (state.hmdHashtag) {
              case HashtagType.NONE:
                if (
                  current === '#' &&
                  !state.linkText &&
                  !state.image &&
                  (bol || /^\s*$/.test(stream.string.charAt(stream.start - 1)))
                ) {
                  const rest = stream.string.slice(stream.pos);
                  if ((tmp = tagRE.exec(rest)) && !/^\d+$/.test(tmp[0])) {
                    state.hmdHashtag = HashtagType.NORMAL;
                    ans += ' formatting formatting-hashtag hashtag-begin ' + modeCfg.tokenTypeOverrides.hashtag + ' ' + tagClass(tmp[0]);
                  }
                }
                break;
              case HashtagType.NORMAL: {
                let endHashTag = false;

                if (!/formatting/.test(ans) && !/^\s*$/.test(current)) {
                  // if invalid hashtag char found, break current parsed text part
                  tmp = current.match(tagRE);
                  const backUpChars = current.length - (tmp ? tmp[0].length : 0);
                  if (backUpChars > 0 && backUpChars < current.length) {
                    stream.backUp(backUpChars);
                    current = stream.current();
                    endHashTag = true;
                  } else if (backUpChars > 0) {
                    // The token is not part of the tag at all: the tag ended before it.
                    ans = ans.replace(' ' + modeCfg.tokenTypeOverrides.hashtag, '');
                    state.hmdHashtag = HashtagType.NONE;
                    break;
                  }
                } else {
                  ans = ans.replace(' ' + modeCfg.tokenTypeOverrides.hashtag, '');
                  state.hmdHashtag = HashtagType.NONE;
                  break;
                }

                if (!endHashTag) endHashTag = stream.eol(); // end of line
                if (!endHashTag) endHashTag = !tagCharRE.test(stream.peek()); // or next char is invalid to hashtag name

                if (endHashTag) {
                  ans += ' hashtag-end ' + tagClass(current);
                  state.hmdHashtag = HashtagType.NONE;
                }
                break;
              }
            }
          } else if (state.hmdHashtag !== HashtagType.NONE) {
            state.hmdHashtag = HashtagType.NONE;
          }
          //#endregion

          ans += quoteLineClass(stream, state);
        }

        return ans.trim() || null;
      };

      function mathExitChecker(endTag: string) {
        return function (stream: Stream, state: State) {
          const inline = endTag.length == 1;
          if (inline ? stream.start === state.hmdMathEnd : stream.string.substr(stream.start, endTag.length) === endTag) {
            return {
              endPos: stream.start + endTag.length,
              style: 'formatting formatting-math formatting-math-end math-',
            };
          }
          return null;
        };
      }

      function modeOverride(stream: Stream, state: State): string | null {
        const exit = state.hmdInnerExitChecker(stream, state);
        const extraStyle = state.hmdInnerStyle;
        const math = state.hmdMath;

        let ans = ((!exit || !exit.skipInnerMode) && state.hmdInnerMode.token(stream, state.hmdInnerState)) || '';

        // Inline math never runs past its closing `$`.
        if (math == 1 && !exit && state.hmdMathEnd > stream.start && stream.pos > state.hmdMathEnd) stream.pos = state.hmdMathEnd;

        if (extraStyle) ans += ' ' + extraStyle;
        if (exit) {
          if (exit.style) ans += ' ' + exit.style;
          if (exit.endPos) stream.pos = exit.endPos;

          state.hmdInnerExitChecker = null;
          state.hmdInnerMode = null;
          state.hmdInnerState = null;
          state.hmdOverride = null;
          state.hmdMath = 0;
          state.hmdMathEnd = -1;
        }
        if (math == 2) ans += mathLineClass(state);
        else if (math == 1) ans += quoteLineClass(stream, state);

        return ans.trim() || null;
      }

      function createDummyMode(endTag: string): any {
        return {
          token(stream: Stream) {
            const endTagSince = stream.string.indexOf(endTag, stream.start);
            if (endTagSince === -1) stream.skipToEnd(); // endTag not in this line
            else if (endTagSince === stream.start) stream.pos += endTag.length; // current token is endTag
            else {
              stream.pos = endTagSince;
              if (stream.string.charAt(endTagSince - 1) === '\\') stream.pos++;
            }

            return null;
          },
        };
      }

      function createSimpleInnerModeExitChecker(endTag: string, retInfo?: any) {
        if (!retInfo) retInfo = {};

        return function (stream: Stream) {
          if (stream.string.substr(stream.start, endTag.length) === endTag) {
            retInfo.endPos = stream.start + endTag.length;
            return retInfo;
          }
          return null;
        };
      }

      /**
       * switch to another mode
       *
       * @returns if `skipFirstToken` not set, returns `innerMode.token(stream, innerState)`, meanwhile, stream advances
       */
      function enterMode(stream: Stream, state: State, mode: any, opt: any): string {
        if (typeof mode === 'string') mode = CodeMirror.getMode(cmCfg, mode);

        if (!mode || mode.name === 'null') {
          if ('endTag' in opt) mode = createDummyMode(opt.endTag);
          else mode = typeof opt.fallbackMode === 'function' && opt.fallbackMode();

          if (!mode) throw new Error('no mode');
        }

        state.hmdInnerExitChecker = 'endTag' in opt ? createSimpleInnerModeExitChecker(opt.endTag) : opt.exitChecker;
        state.hmdInnerStyle = opt.style;
        state.hmdInnerMode = mode;
        state.hmdOverride = modeOverride;
        state.hmdInnerState = CodeMirror.startState(mode);

        let ans = opt.style || '';
        if (!opt.skipFirstToken) {
          ans += ' ' + (mode.token(stream, state.hmdInnerState) || '');
        }
        return ans.trim();
      }

      return newMode;
    },
    'markdown',
  );

  CodeMirror.defineMIME('text/x-hypermd', 'hypermd');
}
