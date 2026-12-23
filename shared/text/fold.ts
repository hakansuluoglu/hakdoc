// Case- and diacritic-insensitive text for search. The server's first pass and the page's exact
// matching both fold with this one function, so the server can never be stricter than the page.

const table = new Uint16Array(0x10000);
const known = new Uint8Array(0x10000);
const NON_ASCII = /[^\x00-\x7f]/;
const MARKS = /^\p{M}+$/u;

function foldUnit(code: number): number {
  // Surrogate halves cannot be normalised on their own.
  if (code >= 0xd800 && code <= 0xdfff) return code;
  // Dotless i has no decomposition; without this "sinif" would not find "sınıf".
  if (code === 0x131) return 0x69;
  const unit = String.fromCharCode(code);
  const lower = unit.toLowerCase();
  const decomposed = lower.normalize('NFD');
  if (decomposed.length === 1) return decomposed.charCodeAt(0);
  // A letter with diacritics reduces to the letter ("İ" lower-cases to "i" plus a combining dot).
  const base = decomposed.charAt(0);
  if (MARKS.test(decomposed.slice(1)) && !MARKS.test(base)) return base.charCodeAt(0);
  return lower.length === 1 ? lower.charCodeAt(0) : code;
}

/**
 * Lower case without diacritics. The result has exactly the length of the input (in UTF-16 code
 * units), so an offset into the folded text is the same offset into the original. Text stored
 * with combining marks keeps the marks; only precomposed letters lose their diacritics.
 */
export function foldText(text: string): string {
  if (!NON_ASCII.test(text)) return text.toLowerCase();
  const length = text.length;
  const out = new Uint16Array(length);
  for (let i = 0; i < length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out[i] = code >= 0x41 && code <= 0x5a ? code + 0x20 : code;
      continue;
    }
    if (known[code] === 0) {
      table[code] = foldUnit(code);
      known[code] = 1;
    }
    out[i] = table[code] as number;
  }
  let result = '';
  // In pieces: one call with a very long argument list overflows the stack.
  for (let at = 0; at < length; at += 0x8000) {
    result += String.fromCharCode.apply(null, out.subarray(at, at + 0x8000) as unknown as number[]);
  }
  return result;
}
