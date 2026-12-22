/**
 * Prints the throughput of `extractMetadata`, which runs once per note when a
 * vault is first indexed. Informational only: the target is 2 MB/s of
 * Markdown on a laptop, and the figure depends on what else the machine is
 * doing, so nothing is asserted about it.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractMetadata } from './metadata.ts';
import { parseMarkdown } from './parse.ts';

const here = fileURLToPath(new URL('./', import.meta.url));

/** About 1 MB: every sample note many times over, each parsed as a separate note. */
function corpus(): { notes: string[]; megabytes: number } {
  const samples = readdirSync(here + '__fixtures__/')
    .filter((file) => file.endsWith('.md'))
    .map((file) => readFileSync(here + '__fixtures__/' + file, 'utf8'))
    .filter((text) => text.length > 0);
  const notes: string[] = [];
  let chars = 0;
  while (chars < 1_000_000) {
    for (const sample of samples) {
      notes.push(sample);
      chars += sample.length;
    }
  }
  return { notes, megabytes: chars / 1e6 };
}

/**
 * The same measurement as a stand-alone script. The test runner loads the
 * tokeniser's development build (assertions on, about half as fast); a fresh
 * Node process loads the build the server and the browser bundle use.
 */
const SCRIPT = `
import { readFileSync } from 'node:fs';
const [metadataUrl, parseUrl] = process.argv.slice(-2);
const { extractMetadata } = await import(metadataUrl);
const { parseMarkdown } = await import(parseUrl);
const notes = JSON.parse(readFileSync(0, 'utf8'));
const megabytes = notes.reduce((sum, note) => sum + note.length, 0) / 1e6;
const measure = (run) => {
  let best = 0;
  for (let round = 0; round < 3; round++) {
    const started = performance.now();
    for (const note of notes) run(note);
    best = Math.max(best, megabytes / ((performance.now() - started) / 1000));
  }
  return best.toFixed(2);
};
const parse = measure(parseMarkdown);
console.log('parseMarkdown ' + parse + ' MB/s, extractMetadata ' + measure(extractMetadata) + ' MB/s');
`;

function measure(run: (text: string) => unknown, notes: string[], megabytes: number): string {
  let best = 0;
  // The first round warms the JIT; the best round is the steady-state figure.
  for (let round = 0; round < 3; round++) {
    const started = performance.now();
    for (const note of notes) run(note);
    best = Math.max(best, megabytes / ((performance.now() - started) / 1000));
  }
  return best.toFixed(2);
}

describe('throughput', () => {
  it('prints MB/s for a vault-like mix of notes', () => {
    const { notes, megabytes } = corpus();
    let line: string;
    try {
      const output = execFileSync(
        process.execPath,
        [
          '--experimental-strip-types',
          '--no-warnings',
          '--input-type=module',
          '--eval',
          SCRIPT,
          pathToFileURL(here + 'metadata.ts').href,
          pathToFileURL(here + 'parse.ts').href,
        ],
        {
          encoding: 'utf8',
          input: JSON.stringify(notes),
          env: { ...process.env, NODE_OPTIONS: '' },
          timeout: 60_000,
          stdio: ['pipe', 'pipe', 'ignore'],
        },
      );
      line = output.trim() + ' (production build, separate process)';
    } catch {
      // No type stripping in this Node, or the machine is too busy: measure here instead.
      const few = notes.slice(0, Math.ceil(notes.length / 4));
      const parse = measure(parseMarkdown, few, megabytes / 4);
      line = `parseMarkdown ${parse} MB/s, extractMetadata ${measure(extractMetadata, few, megabytes / 4)} MB/s (in the test runner, development build)`;
    }
    console.info(`[markdown benchmark] ${notes.length} notes, ${megabytes.toFixed(1)} MB: ${line}`);
    expect(line).toMatch(/extractMetadata \d+\.\d+ MB\/s/);
  }, 180_000);
});
