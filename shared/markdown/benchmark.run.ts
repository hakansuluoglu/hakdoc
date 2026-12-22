/**
 * Throughput measurement, run as a plain script (`node shared/markdown/benchmark.run.ts`).
 * It is a script rather than test code because the test runner loads the
 * tokeniser's development build, which is about half as fast as the build the
 * server and the browser bundle use.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractMetadata } from './metadata.ts';
import { parseMarkdown } from './parse.ts';

const dir = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const samples = readdirSync(dir)
  .filter((file) => file.endsWith('.md'))
  .map((file) => readFileSync(dir + file, 'utf8'))
  .filter((text) => text.length > 0);

// About 1 MB: every sample note many times over, each parsed as a separate note.
const notes: string[] = [];
let totalChars = 0;
while (totalChars < 1_000_000) {
  for (const sample of samples) {
    notes.push(sample);
    totalChars += sample.length;
  }
}

function megabytesPerSecond(run: (text: string) => unknown): number {
  let best = 0;
  // The first rounds warm the JIT; the best round is the steady-state figure.
  for (let round = 0; round < 5; round++) {
    const started = performance.now();
    for (const note of notes) run(note);
    best = Math.max(best, totalChars / 1e6 / ((performance.now() - started) / 1000));
  }
  return best;
}

const parse = megabytesPerSecond(parseMarkdown);
const extract = megabytesPerSecond(extractMetadata);
console.log(
  `${notes.length} notes, ${(totalChars / 1e6).toFixed(1)} MB: ` +
    `parseMarkdown ${parse.toFixed(2)} MB/s, extractMetadata ${extract.toFixed(2)} MB/s`,
);
