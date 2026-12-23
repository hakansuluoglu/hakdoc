/* eslint-disable @typescript-eslint/no-explicit-any */
// The CodeMirror-5 `markdown` stream mode, extended for the note syntax the editor highlights
// (design/compat/editor.md §5): wikilinks and embeds, footnote references, inline footnotes,
// `==highlight==` with colours, `%%comments%%`, block ids, callout markers, any-character task
// markers, fenced code inside quotes, closing-marker classes (`formatting-…-end`) and the option
// switches of the inline-only variant.
//
// Forked from CodeMirror 5 `mode/markdown/markdown.js` (MIT):
//   CodeMirror, copyright (c) by Marijn Haverbeke and others
//   Distributed under an MIT license: https://codemirror.net/5/LICENSE

type Stream = any;
type State = any;
type TokenFn = (stream: Stream, state: State) => string | null | undefined;

/** Colour emoji that may directly follow an opening `==`. */
const HIGHLIGHT_COLORS: Record<string, string> = {
  '\u{1F534}': 'red',
  '\u{1F7E5}': 'red',
  '\u{1F7E0}': 'orange',
  '\u{1F7E7}': 'orange',
  '\u{1F7E1}': 'yellow',
  '\u{1F7E8}': 'yellow',
  '\u{1F7E2}': 'green',
  '\u{1F7E9}': 'green',
  '\u{1F535}': 'blue',
  '\u{1F7E6}': 'blue',
  '\u{1F7E3}': 'purple',
  '\u{1F7EA}': 'purple',
};

const FOOTNOTE_DEF_STYLE = 'hmd-barelink hmd-footnote line-HyperMD-footnote';
const URL_START = /^(?:[a-z][a-z0-9+.-]*:\/{0,3}[^\s/]|www\d{0,3}\.|\.{0,2}\/[^\s>]|<)/i;

export function defineMarkdownMode(CodeMirror: any): void {
  CodeMirror.defineMode(
    'markdown',
    function (cmCfg: any, modeCfg: any) {
      const htmlMode = CodeMirror.getMode(cmCfg, 'text/html');
      const htmlModeMissing = htmlMode.name == 'null';

      function getMode(name: string): any {
        if (CodeMirror.findModeByName) {
          const found = CodeMirror.findModeByName(name);
          if (found) name = found.mime || found.mimes[0];
        }
        const mode = CodeMirror.getMode(cmCfg, name);
        return mode.name == 'null' ? null : mode;
      }

      const opt = (key: string, fallback: unknown): void => {
        if (modeCfg[key] === undefined) modeCfg[key] = fallback;
      };
      // Should characters that affect highlighting be highlighted separately?
      opt('highlightFormatting', false);
      // Maximum number of nested blockquotes. 0 for infinite nesting.
      opt('maxBlockquoteDepth', 0);
      opt('taskLists', false);
      opt('strikethrough', false);
      opt('highlight', false);
      opt('emoji', false);
      opt('fencedCodeBlockHighlighting', true);
      opt('fencedCodeBlockDefaultMode', 'text/plain');
      opt('xml', true);
      // Block constructs that the inline-only variant turns off.
      opt('headers', true);
      opt('blockquotes', true);
      opt('indentedCode', true);
      opt('lists', true);
      opt('hr', true);
      opt('blockId', true);
      opt('tokenTypeOverrides', {});

      const tokenTypes: Record<string, string> = {
        header: 'header',
        code: 'comment',
        quote: 'quote',
        list1: 'variable-2',
        list2: 'variable-3',
        list3: 'keyword',
        hr: 'hr',
        image: 'image',
        imageAltText: 'image-alt-text',
        imageMarker: 'image-marker',
        formatting: 'formatting',
        linkInline: 'link',
        linkEmail: 'link',
        linkText: 'link',
        linkHref: 'string',
        em: 'em',
        strong: 'strong',
        strikethrough: 'strikethrough',
        highlight: 'highlight',
        emoji: 'builtin',
      };
      for (const tokenType in tokenTypes) {
        if (Object.prototype.hasOwnProperty.call(tokenTypes, tokenType) && modeCfg.tokenTypeOverrides[tokenType]) {
          tokenTypes[tokenType] = modeCfg.tokenTypeOverrides[tokenType];
        }
      }

      const hrRE = /^([*\-_])(?:\s*\1){2,}\s*$/,
        listRE = /^(?:[*\-+]|^[0-9]+([.)]))\s+/,
        taskListRE = /^\[(.)\](?=\s)/, // Must follow listRE
        atxHeaderRE = modeCfg.allowAtxHeaderWithoutSpace ? /^(#+)/ : /^(#+)(?: |$)/,
        setextHeaderRE = /^ {0,3}(?:={1,}|-{2,})\s*$/,
        textRE = /^[^#!\[\]*_\\<>` "'(~:%=^$|]+/,
        fencedCodeRE = /^(~~~+|```+)[ \t]*([\w\/+#-]*)[^\n`]*$/,
        linkDefRE = /^\s*\[[^\]]+?\]:.*$/, // naive link-definition
        calloutRE = /^\[!([^\]]+)\]([+-]?)(?:\s|$)/,
        escapableRE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/,
        punctuation =
          /[!"#$%&'()*+,\-.\/:;<=>?@\[\\\]^_`{|}~\xA1\xA7\xAB\xB6\xB7\xBB\xBF;·՚-՟։֊־׀׃׆׳״؉؊،؍؛؞؟٪-٭۔܀-܍߷-߹࠰-࠾࡞।॥॰૰෴๏๚๛༄-༒༔༺-༽྅࿐-࿔࿙࿚၊-၏჻፠-፨᐀᙭᙮᚛᚜᛫-᛭᜵᜶។-៖៘-៚᠀-᠊᥄᥅᨞᨟᪠-᪦᪨-᪭᭚-᭠᯼-᯿᰻-᰿᱾᱿᳀-᳇᳓‐-‧‰-⁃⁅-⁑⁓-⁞⁽⁾₍₎⌈-⌋〈〉❨-❵⟅⟆⟦-⟯⦃-⦘⧘-⧛⧼⧽⳹-⳼⳾⳿⵰⸀-⸮⸰-⹂、-〃〈-】〔-〟〰〽゠・꓾꓿꘍-꘏꙳꙾꛲-꛷꡴-꡷꣎꣏꣸-꣺꣼꤮꤯꥟꧁-꧍꧞꧟꩜-꩟꫞꫟꫰꫱꯫﴾﴿︐-︙︰-﹒﹔-﹡﹣﹨﹪﹫！-＃％-＊，-／：；？＠［-］＿｛｝｟-･]|\uD800[\uDD00-\uDD02\uDF9F\uDFD0]|𐕯|\uD802[\uDC57\uDD1F\uDD3F\uDE50-\uDE58\uDE7F\uDEF0-\uDEF6\uDF39-\uDF3F\uDF99-\uDF9C]|\uD804[\uDC47-\uDC4D\uDCBB\uDCBC\uDCBE-\uDCC1\uDD40-\uDD43\uDD74\uDD75\uDDC5-\uDDC9\uDDCD\uDDDB\uDDDD-\uDDDF\uDE38-\uDE3D\uDEA9]|\uD805[\uDCC6\uDDC1-\uDDD7\uDE41-\uDE43\uDF3C-\uDF3E]|\uD809[\uDC70-\uDC74]|\uD81A[\uDE6E\uDE6F\uDEF5\uDF37-\uDF3B\uDF44]|𛲟|\uD836[\uDE87-\uDE8B]/,
        expandedTab = '    '; // CommonMark specifies tab as 4 spaces

      function switchInline(stream: Stream, state: State, f: TokenFn): ReturnType<TokenFn> {
        state.f = state.inline = f;
        return f(stream, state);
      }

      function switchBlock(stream: Stream, state: State, f: TokenFn): ReturnType<TokenFn> {
        state.f = state.block = f;
        return f(stream, state);
      }

      function lineIsEmpty(line: any): boolean {
        return !line || !/\S/.test(line.string);
      }

      // Blocks

      function blankLine(state: State): null {
        // Reset linkTitle state
        state.linkTitle = false;
        state.linkHref = false;
        state.linkText = false;
        // Reset EM state
        state.em = false;
        // Reset STRONG state
        state.strong = false;
        // Reset strikethrough and highlight state
        state.strikethrough = false;
        state.highlight = false;
        state.highlightColor = null;
        // Reset state.quote
        state.quote = 0;
        state.quoteFence = null;
        // Reset state.indentedCode
        state.indentedCode = false;
        if (state.f == htmlBlock) {
          let exit = htmlModeMissing;
          if (!exit) {
            const inner = CodeMirror.innerMode(htmlMode, state.htmlState);
            exit =
              inner.mode.name == 'xml' &&
              inner.state.tagStart === null &&
              !inner.state.context &&
              inner.state.tokenize.isInText;
          }
          if (exit) {
            state.f = inlineNormal;
            state.block = blockNormal;
            state.htmlState = null;
          }
        } else if (state.f != local && state.f != blockNormal) {
          // A multi-token inline construct (wikilink, footnote) never spans a blank line.
          state.f = state.inline = inlineNormal;
        }
        // Reset state.trailingSpace
        state.trailingSpace = 0;
        state.trailingSpaceNewLine = false;
        // Mark this line as blank
        state.prevLine = state.thisLine;
        state.thisLine = { stream: null };
        return null;
      }

      function blockNormal(stream: Stream, state: State): ReturnType<TokenFn> {
        const firstTokenOnLine = stream.column() === state.indentation;
        const prevLineLineIsEmpty = lineIsEmpty(state.prevLine.stream);
        const prevLineIsIndentedCode = state.indentedCode;
        const prevLineIsHr = state.prevLine.hr;
        const prevLineIsList = state.list !== false;
        const maxNonCodeIndentation = (state.listStack[state.listStack.length - 1] || 0) + 3;

        state.indentedCode = false;

        const lineIndentation = state.indentation;
        // compute once per line (on first token)
        if (state.indentationDiff === null) {
          state.indentationDiff = state.indentation;
          if (prevLineIsList) {
            state.list = null;
            // While this list item's marker's indentation is less than the deepest
            //  list item's content's indentation,pop the deepest list item
            //  indentation off the stack, and update block indentation state
            while (lineIndentation < state.listStack[state.listStack.length - 1]) {
              state.listStack.pop();
              if (state.listStack.length) {
                state.indentation = state.listStack[state.listStack.length - 1];
                // less than the first list's indent -> the line is no longer a list
              } else {
                state.list = false;
              }
            }
            if (state.list !== false) {
              state.indentationDiff = lineIndentation - state.listStack[state.listStack.length - 1];
            }
          }
        }

        // not comprehensive (currently only for setext detection purposes)
        const allowsInlineContinuation =
          !prevLineLineIsEmpty &&
          !prevLineIsHr &&
          !state.prevLine.header &&
          (!prevLineIsList || !prevLineIsIndentedCode) &&
          !state.prevLine.fencedCodeEnd;

        const isHr =
          modeCfg.hr &&
          (state.list === false || prevLineIsHr || prevLineLineIsEmpty) &&
          state.indentation <= maxNonCodeIndentation &&
          stream.match(hrRE);

        let match: any = null;
        if (
          modeCfg.indentedCode &&
          state.indentationDiff >= 4 &&
          (prevLineIsIndentedCode || state.prevLine.fencedCodeEnd || state.prevLine.header || prevLineLineIsEmpty)
        ) {
          stream.skipToEnd();
          state.indentedCode = true;
          return tokenTypes.code;
        } else if (stream.eatSpace()) {
          return null;
        } else if (
          modeCfg.headers &&
          firstTokenOnLine &&
          state.indentation <= maxNonCodeIndentation &&
          (match = stream.match(atxHeaderRE)) &&
          match[1].length <= 6
        ) {
          state.quote = 0;
          state.header = match[1].length;
          state.thisLine.header = true;
          if (modeCfg.highlightFormatting) state.formatting = 'header';
          state.f = state.inline;
          return getType(state);
        } else if (modeCfg.blockquotes && state.indentation <= maxNonCodeIndentation && stream.eat('>')) {
          // `state.quote` still holds the depth the previous line ended with.
          if (firstTokenOnLine) state.prevQuote = state.thisLine.continuesQuote ? state.quote : 0;
          state.quote = firstTokenOnLine ? 1 : state.quote + 1;
          if (modeCfg.highlightFormatting) state.formatting = 'quote';
          stream.eatSpace();
          let type = getType(state);
          // A callout marker directly after the first `>` of a quote block belongs to the marker token.
          if (state.quote > state.prevQuote && (match = stream.match(calloutRE))) {
            type += ' hmd-callout line-HyperMD-callout';
          } else if (stream.peek() != '>') {
            const fenced = quoteFence(stream, state);
            if (fenced) state.f = state.block = quoteFenceLine;
          }
          return type;
        } else if (
          modeCfg.lists &&
          !isHr &&
          !state.setext &&
          firstTokenOnLine &&
          state.indentation <= maxNonCodeIndentation &&
          (match = stream.match(listRE))
        ) {
          const listType = match[1] ? 'ol' : 'ul';

          state.indentation = lineIndentation + stream.current().length;
          state.list = true;
          state.quote = 0;

          // Add this list item's content's indentation to the stack
          state.listStack.push(state.indentation);
          // Reset inline styles which shouldn't propagate across list items
          state.em = false;
          state.strong = false;
          state.code = false;
          state.strikethrough = false;
          state.highlight = false;
          state.highlightColor = null;

          if (modeCfg.taskLists && stream.match(taskListRE, false)) {
            state.taskList = true;
          }
          state.f = state.inline;
          if (modeCfg.highlightFormatting) state.formatting = ['list', 'list-' + listType];
          return getType(state);
        } else if (firstTokenOnLine && state.indentation <= maxNonCodeIndentation && (match = stream.match(fencedCodeRE, true))) {
          state.quote = 0;
          state.fencedEndRE = new RegExp('^\\s*' + match[1] + '+ *$');
          // try switching mode
          state.localMode = modeCfg.fencedCodeBlockHighlighting && getMode(match[2] || modeCfg.fencedCodeBlockDefaultMode);
          if (state.localMode) state.localState = CodeMirror.startState(state.localMode);
          state.f = state.block = local;
          if (modeCfg.highlightFormatting) state.formatting = 'code-block';
          state.code = -1;
          return getType(state);
          // SETEXT has lowest block-scope precedence after HR, so check it after
          //  the others (code, blockquote, list...)
        } else if (
          modeCfg.headers &&
          // if setext set, indicates line after ---/===
          (state.setext ||
            // line before ---/===
            ((!allowsInlineContinuation || !prevLineIsList) &&
              !state.quote &&
              state.list === false &&
              !state.code &&
              !isHr &&
              !linkDefRE.test(stream.string) &&
              (match = stream.lookAhead(1)) &&
              (match = match.match(setextHeaderRE))))
        ) {
          if (!state.setext) {
            state.header = match[0].charAt(0) == '=' ? 1 : 2;
            state.setext = state.header;
          } else {
            state.header = state.setext;
            // has no effect on type so we can reset it now
            state.setext = 0;
            stream.skipToEnd();
            if (modeCfg.highlightFormatting) state.formatting = 'header';
          }
          state.thisLine.header = true;
          state.f = state.inline;
          return getType(state);
        } else if (isHr) {
          stream.skipToEnd();
          state.hr = true;
          state.thisLine.hr = true;
          return tokenTypes.hr;
        } else if (stream.peek() === '[') {
          return switchInline(stream, state, footnoteLink);
        }

        return switchInline(stream, state, state.inline);
      }

      /** At the text after a quote marker: opens or closes a fenced block inside the quote. */
      function quoteFence(stream: Stream, state: State): boolean {
        if (state.quoteFence) return true;
        const m = stream.match(fencedCodeRE, false);
        if (!m) return false;
        state.quoteFence = new RegExp('^' + m[1] + '+ *$');
        state.quoteFenceOpen = true;
        return true;
      }

      // The rest of a quote line that belongs to a fenced block: one code-styled token.
      function quoteFenceLine(stream: Stream, state: State): ReturnType<TokenFn> {
        const closes = !state.quoteFenceOpen && state.quoteFence && state.quoteFence.test(stream.string.slice(stream.pos));
        state.quoteFenceOpen = false;
        stream.skipToEnd();
        const saved = state.code;
        state.code = 1;
        const type = getType(state);
        state.code = saved;
        if (closes) state.quoteFence = null;
        state.f = state.inline = inlineNormal;
        state.block = blockNormal;
        return type;
      }

      function htmlBlock(stream: Stream, state: State): ReturnType<TokenFn> {
        const style = htmlMode.token(stream, state.htmlState);
        if (!htmlModeMissing) {
          const inner = CodeMirror.innerMode(htmlMode, state.htmlState);
          if (
            (inner.mode.name == 'xml' &&
              inner.state.tagStart === null &&
              !inner.state.context &&
              inner.state.tokenize.isInText) ||
            (state.md_inside && stream.current().indexOf('>') > -1)
          ) {
            state.f = inlineNormal;
            state.block = blockNormal;
            state.htmlState = null;
          }
        }
        return style;
      }

      function local(stream: Stream, state: State): ReturnType<TokenFn> {
        const currListInd = state.listStack[state.listStack.length - 1] || 0;
        const hasExitedList = state.indentation < currListInd;
        const maxFencedEndInd = currListInd + 3;
        // The closing fence may be indented (inside a list item); it is one token with its indentation.
        const atEnd = state.fencedEndRE && state.indentation <= maxFencedEndInd && (hasExitedList || stream.match(state.fencedEndRE));
        if (atEnd) {
          if (modeCfg.highlightFormatting) state.formatting = 'code-block';
          let returnType;
          if (!hasExitedList) returnType = getType(state);
          state.localMode = state.localState = null;
          state.block = blockNormal;
          state.f = inlineNormal;
          state.fencedEndRE = null;
          state.code = 0;
          state.thisLine.fencedCodeEnd = true;
          if (hasExitedList) return switchBlock(stream, state, state.block);
          return returnType;
        } else if (state.localMode) {
          return state.localMode.token(stream, state.localState);
        } else {
          stream.skipToEnd();
          return tokenTypes.code;
        }
      }

      // Inline
      function getType(state: State): string | null {
        const styles: string[] = [];

        if (state.formatting) {
          styles.push(tokenTypes.formatting!);

          if (typeof state.formatting === 'string') state.formatting = [state.formatting];

          for (let i = 0; i < state.formatting.length; i++) {
            const kind = state.formatting[i];
            styles.push(tokenTypes.formatting + '-' + kind);

            if (kind === 'header') {
              styles.push(tokenTypes.formatting + '-' + kind + '-' + state.header);
            }

            // Add `formatting-quote` and `formatting-quote-#` for blockquotes
            // Add `error` instead if the maximum blockquote nesting depth is passed
            if (kind === 'quote') {
              if (!modeCfg.maxBlockquoteDepth || modeCfg.maxBlockquoteDepth >= state.quote) {
                styles.push(tokenTypes.formatting + '-' + kind + '-' + state.quote);
              } else {
                styles.push('error');
              }
            }

            // Closing markers of paired inline constructs.
            if (state.formattingEnd && (state.formattingEnd === true || state.formattingEnd.indexOf(kind) > -1)) {
              styles.push(tokenTypes.formatting + '-' + kind + '-end');
            }
          }
        }
        state.formattingEnd = false;

        if (state.taskOpen) {
          styles.push('meta');
          return styles.length ? styles.join(' ') : null;
        }
        if (state.taskClosed) {
          styles.push('property');
          return styles.length ? styles.join(' ') : null;
        }

        if (state.linkHref) {
          styles.push(tokenTypes.linkHref!, 'url');
        } else {
          // Only apply inline styles to non-url text
          if (state.strong) styles.push(tokenTypes.strong!);
          if (state.em) styles.push(tokenTypes.em!);
          if (state.strikethrough) styles.push(tokenTypes.strikethrough!);
          if (state.highlight) {
            styles.push(tokenTypes.highlight!);
            if (state.highlightColor) styles.push(tokenTypes.highlight + '-' + state.highlightColor);
          }
          if (state.emoji) styles.push(tokenTypes.emoji!);
          if (state.linkText) styles.push(tokenTypes.linkText!);
          if (state.code) styles.push(tokenTypes.code!);
          if (state.image) styles.push(tokenTypes.image!);
          if (state.imageAltText) styles.push(tokenTypes.imageAltText!, 'link');
          if (state.imageMarker) styles.push(tokenTypes.imageMarker!);
        }

        if (state.comment) styles.push('comment');

        if (state.header) styles.push(tokenTypes.header!, tokenTypes.header + '-' + state.header);

        if (state.quote) {
          styles.push(tokenTypes.quote!);

          // Add `quote-#` where the maximum for `#` is modeCfg.maxBlockquoteDepth
          if (!modeCfg.maxBlockquoteDepth || modeCfg.maxBlockquoteDepth >= state.quote) {
            styles.push(tokenTypes.quote + '-' + state.quote);
          } else {
            styles.push(tokenTypes.quote + '-' + modeCfg.maxBlockquoteDepth);
          }
        }

        if (state.list !== false) {
          const listMod = (state.listStack.length - 1) % 3;
          if (!listMod) {
            styles.push(tokenTypes.list1!);
          } else if (listMod === 1) {
            styles.push(tokenTypes.list2!);
          } else {
            styles.push(tokenTypes.list3!);
          }
        }

        if (state.trailingSpaceNewLine) {
          styles.push('trailing-space-new-line');
        } else if (state.trailingSpace) {
          styles.push('trailing-space-' + (state.trailingSpace % 2 ? 'a' : 'b'));
        }

        return styles.length ? styles.join(' ') : null;
      }

      /** Styles of the enclosing constructs only (heading, quote, list, emphasis, comment …). */
      function contextType(state: State): string {
        const formatting = state.formatting;
        state.formatting = false;
        const type = getType(state);
        state.formatting = formatting;
        return type ? ' ' + type : '';
      }

      function handleText(stream: Stream, state: State): ReturnType<TokenFn> {
        if (stream.match(textRE, true)) {
          return getType(state);
        }
        return undefined;
      }

      function inlineNormal(stream: Stream, state: State): ReturnType<TokenFn> {
        // The title of a link definition may sit alone on the line after its URL.
        if (state.linkTitle) {
          state.linkTitle = false;
          if (stream.match(/^(?:"(?:[^"\\]|\\.)+"|'(?:[^'\\]|\\.)+'|\((?:[^)\\]|\\.)+\))(?=\s*$)/)) {
            return 'hmd-footnote-url-title line-HyperMD-footnote';
          }
        }

        const style = state.text(stream, state);
        if (typeof style !== 'undefined') return style;

        if (state.list) {
          // List marker (*, +, -, 1., etc)
          state.list = null;
          return getType(state);
        }

        if (state.taskList) {
          const taskOpen = stream.match(taskListRE, true)[1] === ' ';
          if (taskOpen) state.taskOpen = true;
          else state.taskClosed = true;
          if (modeCfg.highlightFormatting) state.formatting = 'task';
          state.taskList = false;
          state.thisLine.task = true;
          return getType(state) + ' line-HyperMD-task-line';
        }

        state.taskOpen = false;
        state.taskClosed = false;

        // A heading that opens a list item: `- # title`. The marker carries the heading classes only.
        if (
          modeCfg.headers &&
          state.list === null &&
          !state.header &&
          !state.thisLine.listText &&
          stream.column() === state.indentation
        ) {
          state.thisLine.listText = true;
          const m = stream.match(atxHeaderRE);
          if (m && m[1].length <= 6) {
            state.header = m[1].length;
            if (modeCfg.highlightFormatting) state.formatting = 'header';
            const list = state.list;
            state.list = false;
            const type = getType(state);
            state.list = list;
            return type;
          } else if (m) {
            stream.backUp(m[0].length);
          }
        }

        if (state.header && stream.match(/^#+$/, true)) {
          if (modeCfg.highlightFormatting) state.formatting = 'header';
          return getType(state);
        }

        const ch = stream.next();

        // If this block is changed, it may need to be updated in GFM mode
        if (ch === '`') {
          const previousFormatting = state.formatting;
          if (modeCfg.highlightFormatting) state.formatting = 'code';
          stream.eatWhile('`');
          const count = stream.current().length;
          if (state.code == 0 && (!state.quote || count == 1)) {
            state.code = count;
            return getType(state);
          } else if (count == state.code) {
            // Must be exact
            state.formattingEnd = true;
            const t = getType(state);
            state.code = 0;
            return t;
          } else {
            state.formatting = previousFormatting;
            return getType(state);
          }
        } else if (state.code) {
          return getType(state);
        }

        if (ch === '\\') {
          const next = stream.peek();
          if (next && escapableRE.test(next)) {
            stream.next();
            if (modeCfg.highlightFormatting) {
              const type = getType(state);
              const formattingEscape = tokenTypes.formatting + '-escape';
              return type ? type + ' ' + formattingEscape : formattingEscape;
            }
          }
          return getType(state);
        }

        // %%comment%%, also across lines
        if (ch === '%' && stream.eat('%')) {
          if (state.comment) {
            const type = contextType(state);
            state.comment = false;
            return 'comment-end formatting' + type;
          }
          state.comment = true;
          return 'comment-start formatting' + contextType(state);
        }

        if (ch === '!' && stream.match(/^\[\[[^\]\n]+\]\]/, false)) {
          stream.match('[[');
          return openWikilink(stream, state, true);
        }

        if (ch === '!' && stream.match(/\[[^\]]*\] ?(?:\(|\[)/, false)) {
          state.imageMarker = true;
          state.image = true;
          if (modeCfg.highlightFormatting) state.formatting = 'image';
          return getType(state);
        }

        if (ch === '[' && state.imageMarker && stream.match(/[^\]]*\](\(.*?\)| ?\[.*?\])/, false)) {
          state.imageMarker = false;
          state.imageAltText = true;
          if (modeCfg.highlightFormatting) state.formatting = 'image';
          return getType(state);
        }

        if (ch === ']' && state.imageAltText) {
          if (modeCfg.highlightFormatting) state.formatting = 'image';
          const type = getType(state);
          state.imageAltText = false;
          state.image = false;
          state.inline = state.f = linkHref;
          return type;
        }

        if (ch === '[' && !state.image && !state.linkText) {
          // [[wikilink]] and [[target|alias]]
          if (stream.match(/^\[[^\]\n]+\]\]/, false)) {
            stream.next();
            return openWikilink(stream, state, false);
          }
          // [^footnote reference]
          if (stream.match(/^\^[^\]\s]+\]/, false)) {
            stream.next();
            state.f = state.inline = footnoteRef;
            return 'footref formatting formatting-link formatting-link-start hmd-barelink' + contextType(state);
          }
        }

        // ^[inline footnote]
        if (ch === '^' && stream.match(/^\[[^\]\n]*\]/, false)) {
          stream.next();
          state.f = state.inline = inlineFootnote;
          return 'footref formatting-inline-footnote inline-footnote inline-footnote-start' + contextType(state);
        }

        // ^block-id at the end of a line
        if (
          ch === '^' &&
          modeCfg.blockId &&
          (stream.start === 0 || /\s/.test(stream.string.charAt(stream.start - 1))) &&
          stream.match(/^[a-zA-Z0-9-]+(?=\s*$)/)
        ) {
          return 'blockid';
        }

        if (ch === '[' && !state.image) {
          if (state.linkText && stream.match(/^.*?\]/)) return getType(state);
          state.linkText = true;
          if (modeCfg.highlightFormatting) state.formatting = 'link';
          return getType(state);
        }

        if (ch === ']' && state.linkText) {
          if (modeCfg.highlightFormatting) state.formatting = 'link';
          const type = getType(state);
          state.linkText = false;
          state.inline = state.f = stream.match(/\(.*?\)| ?\[.*?\]/, false) ? linkHref : inlineNormal;
          return type;
        }

        if (ch === '<' && stream.match(/^(https?|ftps?):\/\/(?:[^\\>]|\\.)+>/, false)) {
          state.f = state.inline = linkInline;
          if (modeCfg.highlightFormatting) state.formatting = 'link';
          let type = getType(state);
          if (type) {
            type += ' ';
          } else {
            type = '';
          }
          return type + tokenTypes.linkInline;
        }

        if (ch === '<' && stream.match(/^[^> \\]+@(?:[^\\>]|\\.)+>/, false)) {
          state.f = state.inline = linkInline;
          if (modeCfg.highlightFormatting) state.formatting = 'link';
          let type = getType(state);
          if (type) {
            type += ' ';
          } else {
            type = '';
          }
          return type + tokenTypes.linkEmail;
        }

        if (
          modeCfg.xml &&
          ch === '<' &&
          stream.match(/^(!--|\?|!\[CDATA\[|[a-z][a-z0-9-]*(?:\s+[a-z_:.\-]+(?:\s*=\s*[^>]+)?)*\s*(?:>|$))/i, false)
        ) {
          const end = stream.string.indexOf('>', stream.pos);
          if (end != -1) {
            const atts = stream.string.substring(stream.start, end);
            if (/markdown\s*=\s*('|"){0,1}1('|"){0,1}/.test(atts)) state.md_inside = true;
          }
          stream.backUp(1);
          state.htmlState = CodeMirror.startState(htmlMode);
          return switchBlock(stream, state, htmlBlock);
        }

        if (modeCfg.xml && ch === '<' && stream.match(/^\/\w*?>/)) {
          state.md_inside = false;
          return 'tag';
        } else if (ch === '*' || ch === '_') {
          let len = 1;
          const before = stream.pos == 1 ? ' ' : stream.string.charAt(stream.pos - 2);
          while (len < 3 && stream.eat(ch)) len++;
          const after = stream.peek() || ' ';
          // See http://spec.commonmark.org/0.27/#emphasis-and-strong-emphasis
          const leftFlanking = !/\s/.test(after) && (!punctuation.test(after) || /\s/.test(before) || punctuation.test(before));
          const rightFlanking = !/\s/.test(before) && (!punctuation.test(before) || /\s/.test(after) || punctuation.test(after));
          let setEm: boolean | null = null,
            setStrong: boolean | null = null;
          if (len % 2) {
            // Em
            if (!state.em && leftFlanking && (ch === '*' || !rightFlanking || punctuation.test(before))) setEm = true;
            else if (state.em == ch && rightFlanking && (ch === '*' || !leftFlanking || punctuation.test(after))) setEm = false;
          }
          if (len > 1) {
            // Strong
            if (!state.strong && leftFlanking && (ch === '*' || !rightFlanking || punctuation.test(before))) setStrong = true;
            else if (state.strong == ch && rightFlanking && (ch === '*' || !leftFlanking || punctuation.test(after))) setStrong = false;
          }
          if (setStrong != null || setEm != null) {
            if (modeCfg.highlightFormatting) state.formatting = setEm == null ? ['strong'] : setStrong == null ? ['em'] : ['strong', 'em'];
            const ends: string[] = [];
            if (setEm === false) ends.push('em');
            if (setStrong === false) ends.push('strong');
            state.formattingEnd = ends.length ? ends : false;
            if (setEm === true) state.em = ch;
            if (setStrong === true) state.strong = ch;
            const t = getType(state);
            if (setEm === false) state.em = false;
            if (setStrong === false) state.strong = false;
            return t;
          }
        } else if (ch === ' ') {
          if (stream.eat('*') || stream.eat('_')) {
            // Probably surrounded by spaces
            if (stream.peek() === ' ') {
              // Surrounded by spaces, ignore
              return getType(state);
            } else {
              // Not surrounded by spaces, back up pointer
              stream.backUp(1);
            }
          }
        }

        if (modeCfg.strikethrough) {
          if (ch === '~' && stream.eatWhile(ch)) {
            if (state.strikethrough) {
              // Remove strikethrough
              if (modeCfg.highlightFormatting) state.formatting = 'strikethrough';
              state.formattingEnd = true;
              const t = getType(state);
              state.strikethrough = false;
              return t;
            } else if (stream.match(/^[^\s]/, false)) {
              // Add strikethrough
              state.strikethrough = true;
              if (modeCfg.highlightFormatting) state.formatting = 'strikethrough';
              return getType(state);
            }
          } else if (ch === ' ') {
            if (stream.match('~~', true)) {
              // Probably surrounded by space
              if (stream.peek() === ' ') {
                // Surrounded by spaces, ignore
                return getType(state);
              } else {
                // Not surrounded by spaces, back up pointer
                stream.backUp(2);
              }
            }
          }
        }

        if (modeCfg.highlight) {
          if (ch === '=' && stream.eat('=')) {
            if (state.highlight) {
              // Remove highlight
              if (modeCfg.highlightFormatting) state.formatting = 'highlight';
              state.formattingEnd = true;
              const t = getType(state);
              state.highlight = false;
              state.highlightColor = null;
              return t;
            } else if (stream.match(/^[^\s=]/, false) && stream.string.indexOf('==', stream.pos) > -1) {
              // Add highlight; a colour emoji directly after the marker is part of it.
              state.highlight = true;
              const rest = stream.string.slice(stream.pos);
              const first = String.fromCodePoint(rest.codePointAt(0)!);
              const color = HIGHLIGHT_COLORS[first];
              if (color) {
                stream.pos += first.length;
                state.highlightColor = color;
              }
              if (modeCfg.highlightFormatting) state.formatting = 'highlight';
              return getType(state);
            }
          } else if (ch === ' ') {
            if (stream.match('==', true)) {
              if (stream.peek() === ' ') {
                return getType(state);
              } else {
                stream.backUp(2);
              }
            }
          }
        }

        if (modeCfg.emoji && ch === ':' && stream.match(/^(?:[a-z_\d+][a-z_\d+-]*|\-[a-z_\d+][a-z_\d+-]*):/)) {
          state.emoji = true;
          if (modeCfg.highlightFormatting) state.formatting = 'emoji';
          const retType = getType(state);
          state.emoji = false;
          return retType;
        }

        if (ch === ' ') {
          if (stream.match(/^ +$/, false)) {
            state.trailingSpace++;
          } else if (state.trailingSpace) {
            state.trailingSpaceNewLine = true;
          }
        }

        return getType(state);
      }

      // [[target|alias]] and ![[target]]: the opening brackets were consumed by the caller.
      function openWikilink(stream: Stream, state: State, embed: boolean): string {
        state.wikilink = embed ? 2 : 1;
        state.wikilinkAlias = false;
        state.f = state.inline = wikilink;
        return (embed ? 'formatting-embed ' : '') + 'formatting-link formatting-link-start' + contextType(state);
      }

      function wikilink(stream: Stream, state: State): string {
        const base = (state.wikilink == 2 ? 'hmd-embed ' : '') + 'hmd-internal-link';
        if (stream.match(']]')) {
          state.wikilink = 0;
          state.wikilinkAlias = false;
          state.f = state.inline = inlineNormal;
          return 'formatting-link formatting-link-end' + contextType(state);
        }
        if (!state.wikilinkAlias && stream.eat('|')) {
          state.wikilinkAlias = true;
          return base + ' link-alias-pipe' + contextType(state);
        }
        if (state.wikilinkAlias) {
          if (!stream.match(/^(?:[^\]]|\](?!\]))+/)) stream.next();
          return base + ' link-alias' + contextType(state);
        }
        if (!stream.match(/^(?:[^\]|]|\](?!\]))+/)) stream.next();
        return base + (stream.peek() == '|' ? ' link-has-alias' : '') + contextType(state);
      }

      // [^id]: the `[^` was consumed by the caller.
      function footnoteRef(stream: Stream, state: State): string {
        if (stream.eat(']')) {
          state.f = state.inline = inlineNormal;
          return 'footref formatting formatting-link formatting-link-end hmd-barelink' + contextType(state);
        }
        if (!stream.match(/^[^\]]+/)) stream.next();
        return 'footref hmd-barelink' + contextType(state);
      }

      // ^[text]: the `^[` was consumed by the caller.
      function inlineFootnote(stream: Stream, state: State): string {
        if (stream.eat(']')) {
          state.f = state.inline = inlineNormal;
          return 'footref formatting-inline-footnote inline-footnote inline-footnote-end' + contextType(state);
        }
        if (!stream.match(/^[^\]]+/)) stream.next();
        return 'footref inline-footnote' + contextType(state);
      }

      function linkInline(stream: Stream, state: State): ReturnType<TokenFn> {
        const ch = stream.next();

        if (ch === '>') {
          state.f = state.inline = inlineNormal;
          if (modeCfg.highlightFormatting) state.formatting = 'link';
          let type = getType(state);
          if (type) {
            type += ' ';
          } else {
            type = '';
          }
          return type + tokenTypes.linkInline;
        }

        stream.match(/^[^>]+/, true);

        return tokenTypes.linkInline + ' url';
      }

      function linkHref(stream: Stream, state: State): ReturnType<TokenFn> {
        // Check if space, and return NULL if so (to avoid marking the space)
        if (stream.eatSpace()) {
          return null;
        }
        const ch = stream.next();
        if (ch === '(' || ch === '[') {
          state.f = state.inline = getLinkHrefInside(ch === '(' ? ')' : ']');
          if (modeCfg.highlightFormatting) state.formatting = 'link-string';
          state.linkHref = true;
          return getType(state);
        }
        return 'error';
      }

      const linkRE: Record<string, RegExp> = {
        ')': /^(?:[^\\\(\)]|\\.|\((?:[^\\\(\)]|\\.)*\))*?(?=\))/,
        ']': /^(?:[^\\\[\]]|\\.|\[(?:[^\\\[\]]|\\.)*\])*?(?=\])/,
      };

      const linkHrefInside: Record<string, TokenFn> = {};
      function getLinkHrefInside(endChar: string): TokenFn {
        // One function per closing character, so that copied states compare equal by identity.
        return (linkHrefInside[endChar] ??= function (stream: Stream, state: State) {
          const ch = stream.next();

          if (ch === endChar) {
            state.f = state.inline = inlineNormal;
            if (modeCfg.highlightFormatting) state.formatting = 'link-string';
            const returnState = getType(state);
            state.linkHref = false;
            return returnState;
          }

          stream.match(linkRE[endChar]!);
          state.linkHref = true;
          return getType(state);
        });
      }

      // A definition at the start of a line: `[label]: url "title"` or `[^id]: text`.
      function footnoteLink(stream: Stream, state: State): ReturnType<TokenFn> {
        if (stream.match(/^([^\]\\]|\\.)*\]:/, false)) {
          state.f = footnoteLinkInside;
          stream.next(); // Consume [
          stream.eat('^');
          state.thisLine.footnote = true;
          state.footnote = true;
          return 'formatting formatting-link link ' + FOOTNOTE_DEF_STYLE;
        }
        return switchInline(stream, state, inlineNormal);
      }

      function footnoteLinkInside(stream: Stream, state: State): ReturnType<TokenFn> {
        if (stream.match(']:', true)) {
          state.f = state.inline = footnoteUrl;
          return 'formatting formatting-link link ' + FOOTNOTE_DEF_STYLE;
        }

        stream.match(/^([^\]\\]|\\.)+/, true);

        // The label carries the definition classes twice (design/compat/editor.md §5.5).
        return tokenTypes.linkText + ' hmd-barelink hmd-footnote ' + FOOTNOTE_DEF_STYLE;
      }

      function footnoteUrl(stream: Stream, state: State): ReturnType<TokenFn> {
        // Check if space, and return NULL if so (to avoid marking the space)
        if (stream.eatSpace()) {
          return null;
        }
        if (state.footnoteTitle) {
          state.footnoteTitle = false;
          state.f = state.inline = inlineNormal;
          if (stream.match(/^(?:"(?:[^"\\]|\\.)+"|'(?:[^'\\]|\\.)+'|\((?:[^)\\]|\\.)+\))/, true)) return 'hmd-footnote-url-title';
          return inlineNormal(stream, state);
        }
        // Only something that looks like a link target is a URL; a footnote's text is ordinary inline text.
        if (!URL_START.test(stream.string.slice(stream.pos))) return switchInline(stream, state, inlineNormal);
        if (!stream.match(/^<[^>]*>/, true)) stream.match(/^[^\s]+/, true);
        if (stream.peek() === undefined) {
          // End of line, set flag to check next line
          state.linkTitle = true;
          state.f = state.inline = inlineNormal;
        } else {
          state.footnoteTitle = true;
        }
        return 'hmd-footnote-url url';
      }

      const mode: any = {
        startState: function () {
          return {
            f: blockNormal,

            prevLine: { stream: null },
            thisLine: { stream: null },

            block: blockNormal,
            htmlState: null,
            indentation: 0,

            inline: inlineNormal,
            text: handleText,

            formatting: false,
            formattingEnd: false,
            linkText: false,
            linkHref: false,
            linkTitle: false,
            code: 0,
            em: false,
            strong: false,
            header: 0,
            setext: 0,
            hr: false,
            taskList: false,
            list: false,
            listStack: [],
            quote: 0,
            prevQuote: 0,
            quoteFence: null,
            quoteFenceOpen: false,
            trailingSpace: 0,
            trailingSpaceNewLine: false,
            strikethrough: false,
            highlight: false,
            highlightColor: null,
            comment: false,
            wikilink: 0,
            wikilinkAlias: false,
            footnote: false,
            footnoteTitle: false,
            emoji: false,
            fencedEndRE: null,
          };
        },

        copyState: function (s: State) {
          return {
            f: s.f,

            prevLine: s.prevLine,
            thisLine: s.thisLine,

            block: s.block,
            htmlState: s.htmlState && CodeMirror.copyState(htmlMode, s.htmlState),
            indentation: s.indentation,
            indentationDiff: s.indentationDiff,

            localMode: s.localMode,
            localState: s.localMode ? CodeMirror.copyState(s.localMode, s.localState) : null,

            inline: s.inline,
            text: s.text,
            formatting: false,
            formattingEnd: false,
            linkText: s.linkText,
            linkTitle: s.linkTitle,
            linkHref: s.linkHref,
            code: s.code,
            em: s.em,
            strong: s.strong,
            strikethrough: s.strikethrough,
            highlight: s.highlight,
            highlightColor: s.highlightColor,
            comment: s.comment,
            wikilink: s.wikilink,
            wikilinkAlias: s.wikilinkAlias,
            footnote: s.footnote,
            footnoteTitle: s.footnoteTitle,
            emoji: s.emoji,
            header: s.header,
            setext: s.setext,
            hr: s.hr,
            taskList: s.taskList,
            list: s.list,
            listStack: s.listStack.slice(0),
            quote: s.quote,
            prevQuote: s.prevQuote,
            quoteFence: s.quoteFence,
            quoteFenceOpen: s.quoteFenceOpen,
            indentedCode: s.indentedCode,
            trailingSpace: s.trailingSpace,
            trailingSpaceNewLine: s.trailingSpaceNewLine,
            md_inside: s.md_inside,
            fencedEndRE: s.fencedEndRE,
          };
        },

        token: function (stream: Stream, state: State) {
          // Reset state.formatting
          state.formatting = false;
          state.formattingEnd = false;

          if (stream != state.thisLine.stream) {
            state.header = 0;
            state.hr = false;

            if (stream.match(/^\s*$/, true)) {
              blankLine(state);
              return null;
            }

            state.prevLine = state.thisLine;
            // A line directly after a quote line may continue it (lazily or with its own marker).
            state.thisLine = { stream: stream, continuesQuote: state.quote > 0 };

            // Reset state.taskList
            state.taskList = false;
            state.taskOpen = false;
            state.taskClosed = false;

            // Reset state.trailingSpace
            state.trailingSpace = 0;
            state.trailingSpaceNewLine = false;

            // A multi-token inline construct that did not close on its line is abandoned.
            if (state.wikilink || state.footnoteTitle || state.f == footnoteRef || state.f == inlineFootnote || state.f == footnoteLinkInside || state.f == footnoteUrl) {
              state.wikilink = 0;
              state.footnoteTitle = false;
              state.inline = inlineNormal;
              if (state.f != local && state.f != htmlBlock) state.f = inlineNormal;
            }
            if (state.block == quoteFenceLine) state.block = blockNormal;

            if (state.block == local) {
              // Inside a fenced block the whole line, indentation included, goes to the block's
              // tokenizer; the indentation is only measured, so that a block inside a list item
              // ends where the item ends.
              state.f = local;
              state.indentation = /^\s*/.exec(stream.string)![0].replace(/\t/g, expandedTab).length;
              state.indentationDiff = null;
            } else if (!state.localState) {
              state.f = state.block;
              if (state.f != htmlBlock) {
                const indentation = stream.match(/^\s*/, true)[0].replace(/\t/g, expandedTab).length;
                state.indentation = indentation;
                state.indentationDiff = null;
                // A fenced block inside a quote ends with the quote.
                if (state.quoteFence && !/^ {0,3}>/.test(stream.string)) state.quoteFence = null;
                // A footnote definition continues over indented lines only.
                if (state.footnote && indentation == 0) state.footnote = false;
                else if (state.footnote) state.thisLine.footnote = true;
                if (indentation > 0) return null;
              }
            }
          }
          return state.f(stream, state);
        },

        innerMode: function (state: State) {
          if (state.block == htmlBlock) return { state: state.htmlState, mode: htmlMode };
          if (state.localState) return { state: state.localState, mode: state.localMode };
          return { state: state, mode: mode };
        },

        indent: function (state: State, textAfter: string, line: string) {
          if (state.block == htmlBlock && htmlMode.indent) return htmlMode.indent(state.htmlState, textAfter, line);
          if (state.localState && state.localMode.indent) return state.localMode.indent(state.localState, textAfter, line);
          return CodeMirror.Pass;
        },

        blankLine: blankLine,

        getType: getType,
        contextType: contextType,
        /** Whether the state is inside an HTML block (used by wrappers that add classes around it). */
        inHtmlBlock: (state: State): boolean => state.f == htmlBlock,
        /** Whether the next token is ordinary inline text (not inside a link target, wikilink, footnote …). */
        inPlainInline: (state: State): boolean => state.f == inlineNormal || state.f == blockNormal,

        blockCommentStart: '<!--',
        blockCommentEnd: '-->',
        closeBrackets: '()[]{}\'\'""``',
        fold: 'markdown',
      };
      return mode;
    },
    'xml',
  );

  CodeMirror.defineMIME('text/markdown', 'markdown');
  CodeMirror.defineMIME('text/x-markdown', 'markdown');
}
