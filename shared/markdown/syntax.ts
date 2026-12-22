/**
 * micromark syntax extension for the Obsidian constructs that CommonMark and
 * GFM do not have: wikilinks, embeds, tags, comments, highlights, math,
 * footnote references that need no definition and inline footnotes.
 *
 * Every construct here follows design/compat/markdown.md section 2.
 */
import { factorySpace } from 'micromark-factory-space';
import { splice } from 'micromark-util-chunked';
import { resolveAll } from 'micromark-util-resolve-all';
import type {
  Code,
  Construct,
  Effects,
  Event,
  Extension,
  State,
  TokenizeContext,
} from 'micromark-util-types';

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    wikilink: 'wikilink';
    embed: 'embed';
    tag: 'tag';
    inlineComment: 'inlineComment';
    commentFlow: 'commentFlow';
    commentMarker: 'commentMarker';
    commentTrailing: 'commentTrailing';
    commentProbe: 'commentProbe';
    highlight: 'highlight';
    highlightSequence: 'highlightSequence';
    highlightSequenceTemporary: 'highlightSequenceTemporary';
    highlightText: 'highlightText';
    inlineMath: 'inlineMath';
    mathFlow: 'mathFlow';
    mathFlowFence: 'mathFlowFence';
    mathFlowFenceSequence: 'mathFlowFenceSequence';
    mathFlowFenceMeta: 'mathFlowFenceMeta';
    mathFlowValue: 'mathFlowValue';
    footnoteReference: 'footnoteReference';
    inlineFootnote: 'inlineFootnote';
    inlineFootnoteMarker: 'inlineFootnoteMarker';
  }
}

// Character codes. Negative codes are micromark's virtual characters:
// -5 CR, -4 LF, -3 CRLF, -2 tab, -1 the filler after a tab.
const TAB = -2;
const VIRTUAL_SPACE = -1;
const SPACE = 32;
const BANG = 33;
const HASH = 35;
const DOLLAR = 36;
const PERCENT = 37;
const DIGIT_0 = 48;
const DIGIT_9 = 57;
const EQUALS = 61;
const LEFT_BRACKET = 91;
const BACKSLASH = 92;
const RIGHT_BRACKET = 93;
const CARET = 94;

function isLineEnding(code: Code): boolean {
  return code !== null && code < TAB;
}

function isEnd(code: Code): boolean {
  return code === null || code < TAB;
}

function isBlank(code: Code): boolean {
  return code === SPACE || code === TAB || code === VIRTUAL_SPACE;
}

/** Whitespace in the JavaScript `\s` sense, plus micromark's virtual characters. */
function isWhitespace(code: Code): boolean {
  if (code === null) return false;
  if (code < 0 || code === SPACE) return true;
  if (code < 0x80) return code >= 9 && code <= 13;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

// ------------------------------------------------------ wikilink / embed ---

/**
 * The part after the first `[` of `[[target]]`. The inner text ends at the
 * first `]]`, stays on one line, does not contain `[[` and is not blank.
 */
function wikilinkBody(effects: Effects, ok: State, nok: State, type: 'wikilink' | 'embed'): State {
  let previous: Code = null;
  let filled = false;
  return open;

  function open(code: Code): State | undefined {
    if (code !== LEFT_BRACKET) return nok(code);
    effects.consume(code);
    return inside;
  }

  function inside(code: Code): State | undefined {
    if (isEnd(code)) return nok(code);
    if (code === LEFT_BRACKET && previous === LEFT_BRACKET) return nok(code);
    if (code === RIGHT_BRACKET) {
      effects.consume(code);
      return closing;
    }
    if (!isWhitespace(code)) filled = true;
    previous = code;
    effects.consume(code);
    return inside;
  }

  function closing(code: Code): State | undefined {
    if (code === RIGHT_BRACKET) {
      if (!filled) return nok(code);
      effects.consume(code);
      effects.exit(type);
      return ok;
    }
    // A lone `]` belongs to the text.
    previous = RIGHT_BRACKET;
    filled = true;
    return inside(code);
  }
}

const wikilink: Construct = {
  name: 'wikilink',
  tokenize(effects, ok, nok) {
    const body = wikilinkBody(effects, ok, nok, 'wikilink');
    return function (code) {
      effects.enter('wikilink');
      effects.consume(code);
      return body;
    };
  },
};

const embed: Construct = {
  name: 'embed',
  tokenize(effects, ok, nok) {
    const body = wikilinkBody(effects, ok, nok, 'embed');
    return function (code) {
      effects.enter('embed');
      effects.consume(code);
      return afterBang;
    };

    function afterBang(code: Code): State | undefined {
      if (code !== LEFT_BRACKET) return nok(code);
      effects.consume(code);
      return body;
    }
  },
};

// ------------------------------------------------------------------ tags ---

/** `' ! " # $ % & ( ) * + , . : ; < = > ? @ ^ ` { | } ~ [ ] \` end a tag. */
const TAG_STOP = new Uint8Array(128);
for (const char of '\'!"#$%&()*+,.:;<=>?@^`{|}~[]\\') TAG_STOP[char.charCodeAt(0)] = 1;

function isTagCharacter(code: Code): boolean {
  if (code === null || code < 0) return false;
  if (code < 128) return code > SPACE && TAG_STOP[code] !== 1;
  if ((code >= 0x2000 && code <= 0x206f) || (code >= 0x2e00 && code <= 0x2e7f)) return false;
  return !isWhitespace(code);
}

/**
 * A tag starts an inline run or follows whitespace. "Starts an inline run"
 * includes the position right after another inline token, which is why
 * `#a#b`, `[#x]` and `*#x*` contain tags while `(#x)` and `word#x` do not:
 * `(` and `d` are plain text, `[` and `*` are tokens.
 */
function tagPrevious(this: TokenizeContext, code: Code): boolean {
  if (code === null || isWhitespace(code)) return true;
  const tail = this.events[this.events.length - 1];
  return tail === undefined || tail[0] !== 'enter' || tail[1].type !== 'data';
}

const tag: Construct = {
  name: 'tag',
  previous: tagPrevious,
  tokenize(effects, ok, nok) {
    const self = this;
    let size = 0;
    let onlyDigits = true;
    return start;

    function start(code: Code): State | undefined {
      if (!tagPrevious.call(self, self.previous)) return nok(code);
      effects.enter('tag');
      effects.consume(code);
      return inside;
    }

    function inside(code: Code): State | undefined {
      if (isTagCharacter(code)) {
        if (code! < DIGIT_0 || code! > DIGIT_9) onlyDigits = false;
        size++;
        effects.consume(code);
        return inside;
      }
      // `#2026` is not a tag; `#y2026` and `#1a` are.
      if (size === 0 || onlyDigits) return nok(code);
      effects.exit('tag');
      return ok(code);
    }
  },
};

// -------------------------------------------------------------- comments ---

/** Succeeds at `%%` without consuming it for the caller. */
const commentMarkerProbe: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return function (code) {
      effects.enter('commentProbe');
      effects.consume(code);
      return second;
    };

    function second(code: Code): State | undefined {
      if (code !== PERCENT) return nok(code);
      effects.consume(code);
      effects.exit('commentProbe');
      return ok;
    }
  },
};

/** `%%text%%` on one line. An unmatched `%%` stays literal. */
const inlineComment: Construct = {
  name: 'inlineComment',
  tokenize(effects, ok, nok) {
    let inChunk = false;
    return start;

    function start(code: Code): State | undefined {
      effects.enter('inlineComment');
      effects.enter('commentMarker');
      effects.consume(code);
      return openSecond;
    }

    function openSecond(code: Code): State | undefined {
      if (code !== PERCENT) return nok(code);
      effects.consume(code);
      effects.exit('commentMarker');
      return content;
    }

    function content(code: Code): State | undefined {
      if (isEnd(code)) return nok(code);
      if (code === PERCENT) return effects.check(commentMarkerProbe, close, contentConsume)(code);
      return contentConsume(code);
    }

    function contentConsume(code: Code): State | undefined {
      if (!inChunk) {
        effects.enter('chunkText', { contentType: 'text' });
        inChunk = true;
      }
      effects.consume(code);
      return content;
    }

    function close(code: Code): State | undefined {
      if (inChunk) effects.exit('chunkText');
      effects.enter('commentMarker');
      effects.consume(code);
      return closeSecond;
    }

    function closeSecond(code: Code): State | undefined {
      effects.consume(code);
      effects.exit('commentMarker');
      effects.exit('inlineComment');
      return ok;
    }
  },
};

/** Consumes a line ending when the next line belongs to the same container without laziness. */
const nonLazyContinuation: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const self = this;
    return function (code) {
      if (code === null) return nok(code);
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return lineStart;
    };

    function lineStart(code: Code): State | undefined {
      // At the end of the document there is no next line: leave the line ending to the caller,
      // so an unclosed block ends at its last character like every other block.
      return code === null || self.parser.lazy[self.now().line] ? nok(code) : ok(code);
    }
  },
};

/**
 * A `%%` that opens a line and is not closed on that same line starts a
 * comment block. It may contain blank lines and runs to the next `%%`, or to
 * the end of the document when there is none.
 */
const commentFlow: Construct = {
  name: 'commentFlow',
  // Like fenced code: a new container on a later line cannot cut into the comment.
  concrete: true,
  tokenize(effects, ok, nok) {
    const self = this;
    let inChunk = false;
    let inTrailing = false;
    return start;

    function start(code: Code): State | undefined {
      effects.enter('commentFlow');
      effects.enter('commentMarker');
      effects.consume(code);
      return openSecond;
    }

    function openSecond(code: Code): State | undefined {
      if (code !== PERCENT) return nok(code);
      effects.consume(code);
      effects.exit('commentMarker');
      return firstLine;
    }

    function firstLine(code: Code): State | undefined {
      if (isEnd(code)) {
        endChunk();
        // When only probing whether this can interrupt a paragraph, the opening line is enough.
        return self.interrupt ? ok(code) : lineEnd(code);
      }
      // Closed on its own line: that is an inline comment inside a paragraph.
      if (code === PERCENT) return effects.check(commentMarkerProbe, nok, firstLineConsume)(code);
      return firstLineConsume(code);
    }

    function firstLineConsume(code: Code): State | undefined {
      startChunk();
      effects.consume(code);
      return firstLine;
    }

    function lineEnd(code: Code): State | undefined {
      if (code === null) return done(code);
      return effects.attempt(nonLazyContinuation, content, done)(code);
    }

    function content(code: Code): State | undefined {
      if (isEnd(code)) {
        endChunk();
        return lineEnd(code);
      }
      if (code === PERCENT) return effects.check(commentMarkerProbe, close, contentConsume)(code);
      return contentConsume(code);
    }

    function contentConsume(code: Code): State | undefined {
      startChunk();
      effects.consume(code);
      return content;
    }

    function close(code: Code): State | undefined {
      endChunk();
      effects.enter('commentMarker');
      effects.consume(code);
      return closeSecond;
    }

    function closeSecond(code: Code): State | undefined {
      effects.consume(code);
      effects.exit('commentMarker');
      return trailing;
    }

    // Anything after the closing marker on its line is swallowed with the comment.
    function trailing(code: Code): State | undefined {
      if (isEnd(code)) {
        if (inTrailing) effects.exit('commentTrailing');
        return done(code);
      }
      if (!inTrailing) {
        effects.enter('commentTrailing');
        inTrailing = true;
      }
      effects.consume(code);
      return trailing;
    }

    function done(code: Code): State | undefined {
      effects.exit('commentFlow');
      return ok(code);
    }

    function startChunk(): void {
      if (inChunk) return;
      effects.enter('chunkText', { contentType: 'text' });
      inChunk = true;
    }

    function endChunk(): void {
      if (!inChunk) return;
      effects.exit('chunkText');
      inChunk = false;
    }
  },
};

// ------------------------------------------------------------ highlights ---

/**
 * `==text==`. Works like strikethrough: sequences are collected first and
 * paired afterwards, so emphasis and links inside resolve normally. The
 * opening `==` must not be followed by whitespace, the closing one must not
 * be preceded by it, and a longer run of `=` is never a delimiter.
 */
const highlight: Construct = {
  name: 'highlight',
  tokenize(effects, ok, nok) {
    const previous = this.previous;
    const events = this.events;
    let size = 0;
    return start;

    function start(code: Code): State | undefined {
      if (previous === EQUALS && events[events.length - 1]?.[1].type !== 'characterEscape') return nok(code);
      effects.enter('highlightSequenceTemporary');
      return more(code);
    }

    function more(code: Code): State | undefined {
      if (code === EQUALS) {
        if (size > 1) return nok(code);
        effects.consume(code);
        size++;
        return more;
      }
      if (size < 2) return nok(code);
      const token = effects.exit('highlightSequenceTemporary');
      token._open = code !== null && !isWhitespace(code);
      token._close = previous !== null && !isWhitespace(previous);
      return ok(code);
    }
  },
  resolveAll: resolveAllHighlight,
};

function resolveAllHighlight(events: Event[], context: TokenizeContext): Event[] {
  // Exit events of the sequences that can still open, nearest last. Looking
  // back through all events for every closer instead would be quadratic on a
  // line of closers that have nothing to close (`a== a== a== ...`).
  const openers: number[] = [];
  let index = -1;
  while (++index < events.length) {
    const event = events[index]!;
    if (event[1].type !== 'highlightSequenceTemporary') continue;
    if (event[0] === 'exit') {
      // Still unpaired after its enter event was seen: it may open a later highlight.
      if (event[1]._open) openers.push(index);
      continue;
    }
    if (!event[1]._close || openers.length === 0) continue;
    // Everything spliced below lies at or after the opener, so the earlier
    // entries of `openers` keep their positions.
    const open = openers.pop()!;
    const closer = event;
    const opener = events[open]!;
    closer[1].type = 'highlightSequence';
    opener[1].type = 'highlightSequence';
    const group = {
      type: 'highlight' as const,
      start: Object.assign({}, opener[1].start),
      end: Object.assign({}, closer[1].end),
    };
    const text = {
      type: 'highlightText' as const,
      start: Object.assign({}, opener[1].end),
      end: Object.assign({}, closer[1].start),
    };
    const nextEvents: Event[] = [
      ['enter', group, context],
      ['enter', opener[1], context],
      ['exit', opener[1], context],
      ['enter', text, context],
    ];
    const insideSpan = context.parser.constructs.insideSpan.null;
    if (insideSpan) {
      splice(nextEvents, nextEvents.length, 0, resolveAll(insideSpan, events.slice(open + 1, index), context));
    }
    splice(nextEvents, nextEvents.length, 0, [
      ['exit', text, context],
      ['enter', closer[1], context],
      ['exit', closer[1], context],
      ['exit', group, context],
    ]);
    splice(events, open - 1, index - open + 3, nextEvents);
    index = open + nextEvents.length - 2;
  }
  for (const event of events) {
    if (event[1].type === 'highlightSequenceTemporary') event[1].type = 'data';
  }
  return events;
}

// ------------------------------------------------------------------ math ---

/**
 * `$x$` and `$$x$$` inside a paragraph, on one line. For the single form the
 * opening `$` must not be followed by a blank, the closing `$` must not be
 * preceded by one nor followed by a digit, so `$5 and $10` stays text.
 */
const inlineMath: Construct = {
  name: 'inlineMath',
  tokenize(effects, ok, nok) {
    let sizeOpen = 0;
    let size = 0;
    let previous: Code = null;
    return start;

    function start(code: Code): State | undefined {
      effects.enter('inlineMath');
      return opening(code);
    }

    function opening(code: Code): State | undefined {
      if (code === DOLLAR) {
        if (sizeOpen === 2) return nok(code);
        effects.consume(code);
        sizeOpen++;
        return opening;
      }
      if (sizeOpen === 1 && isBlank(code)) return nok(code);
      return content(code);
    }

    function content(code: Code): State | undefined {
      if (isEnd(code)) return nok(code);
      if (code === DOLLAR) {
        if (sizeOpen === 2) {
          effects.consume(code);
          return closeSecond;
        }
        // A `$` after a blank cannot close, and it ends the attempt: the opening `$` was literal.
        if (isBlank(previous)) return nok(code);
        effects.consume(code);
        return afterSingleClose;
      }
      previous = code;
      size++;
      effects.consume(code);
      return code === BACKSLASH ? escaped : content;
    }

    function escaped(code: Code): State | undefined {
      if (isEnd(code)) return nok(code);
      // Whatever follows a backslash is content, a dollar sign included.
      previous = BACKSLASH;
      size++;
      effects.consume(code);
      return content;
    }

    function afterSingleClose(code: Code): State | undefined {
      if (code !== null && code >= DIGIT_0 && code <= DIGIT_9) return nok(code);
      effects.exit('inlineMath');
      return ok(code);
    }

    function closeSecond(code: Code): State | undefined {
      if (code === DOLLAR) {
        if (size === 0) return nok(code);
        effects.consume(code);
        effects.exit('inlineMath');
        return ok;
      }
      previous = DOLLAR;
      size++;
      return content(code);
    }
  },
};

/**
 * A `$$` fence on its own line, content lines, and a closing `$$` line.
 * Text after the opening fence is `meta` and cannot contain `$`, which is
 * what leaves a one-line `$$x$$` to the inline construct.
 */
const mathFlow: Construct = {
  name: 'mathFlow',
  concrete: true,
  tokenize(effects, ok, nok) {
    const self = this;
    const tail = self.events[self.events.length - 1];
    const initialSize = tail && tail[1].type === 'linePrefix' ? tail[2].sliceSerialize(tail[1], true).length : 0;
    let sizeOpen = 0;

    const closingFence: Construct = {
      partial: true,
      tokenize(effects, ok, nok) {
        let size = 0;
        return factorySpace(effects, beforeSequence, 'linePrefix', 4);

        function beforeSequence(code: Code): State | undefined {
          effects.enter('mathFlowFence');
          effects.enter('mathFlowFenceSequence');
          return sequence(code);
        }

        function sequence(code: Code): State | undefined {
          if (code === DOLLAR) {
            size++;
            effects.consume(code);
            return sequence;
          }
          if (size < sizeOpen) return nok(code);
          effects.exit('mathFlowFenceSequence');
          return factorySpace(effects, afterSequence, 'whitespace')(code);
        }

        function afterSequence(code: Code): State | undefined {
          if (!isEnd(code)) return nok(code);
          effects.exit('mathFlowFence');
          return ok(code);
        }
      },
    };

    return start;

    function start(code: Code): State | undefined {
      effects.enter('mathFlow');
      effects.enter('mathFlowFence');
      effects.enter('mathFlowFenceSequence');
      return sequenceOpen(code);
    }

    function sequenceOpen(code: Code): State | undefined {
      if (code === DOLLAR) {
        effects.consume(code);
        sizeOpen++;
        return sequenceOpen;
      }
      if (sizeOpen < 2) return nok(code);
      effects.exit('mathFlowFenceSequence');
      return factorySpace(effects, metaBefore, 'whitespace')(code);
    }

    function metaBefore(code: Code): State | undefined {
      if (isEnd(code)) return metaAfter(code);
      effects.enter('mathFlowFenceMeta');
      effects.enter('chunkString', { contentType: 'string' });
      return meta(code);
    }

    function meta(code: Code): State | undefined {
      if (isEnd(code)) {
        effects.exit('chunkString');
        effects.exit('mathFlowFenceMeta');
        return metaAfter(code);
      }
      if (code === DOLLAR) return nok(code);
      effects.consume(code);
      return meta;
    }

    function metaAfter(code: Code): State | undefined {
      effects.exit('mathFlowFence');
      if (self.interrupt) return ok(code);
      return effects.attempt(nonLazyContinuation, beforeLine, after)(code);
    }

    function beforeLine(code: Code): State | undefined {
      return effects.attempt(closingFence, after, contentStart)(code);
    }

    function contentStart(code: Code): State | undefined {
      return (initialSize ? factorySpace(effects, beforeChunk, 'linePrefix', initialSize + 1) : beforeChunk)(code);
    }

    function beforeChunk(code: Code): State | undefined {
      if (code === null) return after(code);
      if (isLineEnding(code)) return effects.attempt(nonLazyContinuation, beforeLine, after)(code);
      effects.enter('mathFlowValue');
      return chunk(code);
    }

    function chunk(code: Code): State | undefined {
      if (isEnd(code)) {
        effects.exit('mathFlowValue');
        return beforeChunk(code);
      }
      effects.consume(code);
      return chunk;
    }

    function after(code: Code): State | undefined {
      effects.exit('mathFlow');
      return ok(code);
    }
  },
};

// ------------------------------------------------------------- footnotes ---

/** `[^id]`. Unlike GFM, a reference without a definition is still a reference. */
const footnoteReference: Construct = {
  name: 'footnoteReference',
  tokenize(effects, ok, nok) {
    let size = 0;
    return start;

    function start(code: Code): State | undefined {
      effects.enter('footnoteReference');
      effects.consume(code);
      return caret;
    }

    function caret(code: Code): State | undefined {
      if (code !== CARET) return nok(code);
      effects.consume(code);
      return label;
    }

    function label(code: Code): State | undefined {
      if (code === null || code === LEFT_BRACKET || isWhitespace(code)) return nok(code);
      if (code === RIGHT_BRACKET) {
        if (size === 0) return nok(code);
        effects.consume(code);
        effects.exit('footnoteReference');
        return ok;
      }
      size++;
      effects.consume(code);
      return code === BACKSLASH ? labelEscape : label;
    }

    function labelEscape(code: Code): State | undefined {
      if (code === LEFT_BRACKET || code === BACKSLASH || code === RIGHT_BRACKET) {
        size++;
        effects.consume(code);
        return label;
      }
      return label(code);
    }
  },
};

/**
 * Per parse: offsets of `^[` openers that are known to have no closing
 * bracket. A failed attempt scans to the end of its line; without this, each
 * of the `^[` it passed would scan the same tail again, which is quadratic on
 * a long line of unclosed openers.
 */
const unclosedFootnotes = new WeakMap<object, Set<number>>();

/** `^[text]` on one line; brackets inside must balance. */
const inlineFootnote: Construct = {
  name: 'inlineFootnote',
  tokenize(effects, ok, nok) {
    const self = this;
    let depth = 0;
    let inChunk = false;
    // For every `[` that is open inside the content: the offset of the `^`
    // right before it, or -1 for a plain bracket.
    const open: number[] = [];
    // Offset of the previous character when that was an unescaped `^`.
    let caret = -1;
    return start;

    function start(code: Code): State | undefined {
      if (unclosedFootnotes.get(self.parser)?.has(self.now().offset)) return nok(code);
      effects.enter('inlineFootnote');
      effects.enter('inlineFootnoteMarker');
      effects.consume(code);
      return bracket;
    }

    function bracket(code: Code): State | undefined {
      if (code !== LEFT_BRACKET) return nok(code);
      effects.consume(code);
      effects.exit('inlineFootnoteMarker');
      return content;
    }

    function content(code: Code): State | undefined {
      if (isEnd(code)) return unclosed(code);
      if (code === RIGHT_BRACKET && depth === 0) {
        if (!inChunk) return nok(code);
        effects.exit('chunkText');
        effects.enter('inlineFootnoteMarker');
        effects.consume(code);
        effects.exit('inlineFootnoteMarker');
        effects.exit('inlineFootnote');
        return ok;
      }
      if (!inChunk) {
        effects.enter('chunkText', { contentType: 'text' });
        inChunk = true;
      }
      if (code === LEFT_BRACKET) {
        depth++;
        open.push(caret);
      } else if (code === RIGHT_BRACKET) {
        depth--;
        open.pop();
      }
      caret = code === CARET ? self.now().offset : -1;
      effects.consume(code);
      return code === BACKSLASH ? escaped : content;
    }

    function escaped(code: Code): State | undefined {
      if (isEnd(code)) return unclosed(code);
      effects.consume(code);
      return content;
    }

    /** The line ended first. The `^[` openers still open were scanned to the same end: they cannot close either. */
    function unclosed(code: Code): State | undefined {
      let known = unclosedFootnotes.get(self.parser);
      for (const offset of open) {
        if (offset === -1) continue;
        if (known === undefined) unclosedFootnotes.set(self.parser, (known = new Set()));
        known.add(offset);
      }
      return nok(code);
    }
  },
};

// ------------------------------------------------------------- extension ---

/** The syntax extension with all Obsidian constructs. */
export function obsidianSyntax(): Extension {
  return {
    flow: {
      [PERCENT]: commentFlow,
      [DOLLAR]: mathFlow,
    },
    text: {
      [BANG]: embed,
      [HASH]: tag,
      [DOLLAR]: inlineMath,
      [PERCENT]: inlineComment,
      [EQUALS]: highlight,
      [LEFT_BRACKET]: [wikilink, footnoteReference],
      [CARET]: inlineFootnote,
    },
    insideSpan: { null: [highlight] },
  };
}
