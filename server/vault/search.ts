import type { VaultFs } from './vault-fs.ts';

export interface SearchMatch {
  /** 0-based line number. */
  line: number;
  /** 0-based column (UTF-16 code units) of the match start within the line. */
  col: number;
  /** The matching line, trimmed to a window around the match. */
  text: string;
}

export interface SearchFileResult {
  path: string;
  /** True when the file's name matched (independently of its content). */
  nameMatch: boolean;
  matches: SearchMatch[];
}

export interface SearchResult {
  results: SearchFileResult[];
  /** True when the limit cut the result set short. */
  truncated: boolean;
}

const TEXT_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'canvas', 'base', 'json', 'csv', 'css', 'js', 'ts', 'html', 'yaml', 'yml']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MATCHES_PER_FILE = 20;
const LINE_WINDOW = 160;

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function windowAround(line: string, col: number, length: number): string {
  if (line.length <= LINE_WINDOW) return line;
  const start = Math.max(0, col - Math.floor((LINE_WINDOW - length) / 2));
  const slice = line.slice(start, start + LINE_WINDOW);
  return (start > 0 ? '…' : '') + slice + (start + LINE_WINDOW < line.length ? '…' : '');
}

/** Plain substring search over visible text files. All space-separated terms must appear in a file. */
export async function searchVault(
  vault: VaultFs,
  query: string,
  options: { caseSensitive?: boolean; limit?: number } = {},
): Promise<SearchResult> {
  const fold = (value: string) => (options.caseSensitive ? value : value.toLocaleLowerCase());
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const results: SearchFileResult[] = [];
  if (terms.length === 0) return { results, truncated: false };

  const entries = (await vault.tree()).filter((entry) => entry.type === 'file');
  for (const entry of entries) {
    if (results.length >= limit) return { results, truncated: true };
    const nameMatch = terms.every((term) => fold(entry.path).includes(term));
    const matches: SearchMatch[] = [];

    if (TEXT_EXTENSIONS.has(extensionOf(entry.path)) && entry.size <= MAX_FILE_BYTES) {
      let content: string;
      try {
        content = (await vault.read(entry.path)).toString('utf8');
      } catch {
        continue;
      }
      const folded = fold(content);
      if (terms.every((term) => folded.includes(term))) {
        const lines = content.split('\n');
        for (let lineNumber = 0; lineNumber < lines.length && matches.length < MAX_MATCHES_PER_FILE; lineNumber++) {
          const line = lines[lineNumber] ?? '';
          const foldedLine = fold(line);
          for (const term of terms) {
            const col = foldedLine.indexOf(term);
            if (col !== -1) {
              matches.push({ line: lineNumber, col, text: windowAround(line, col, term.length) });
              break;
            }
          }
        }
      }
    }

    if (nameMatch || matches.length > 0) results.push({ path: entry.path, nameMatch, matches });
  }
  return { results, truncated: false };
}
