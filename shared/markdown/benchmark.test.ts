/**
 * Prints the throughput of `extractMetadata`, which runs once per note when a
 * vault is first indexed. Informational: the target is 2 MB/s of Markdown on
 * a laptop, and the figure depends on what else the machine is doing.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('throughput', () => {
  it('prints MB/s for a vault-like mix of notes', () => {
    const script = fileURLToPath(new URL('./benchmark.run.ts', import.meta.url));
    // A fresh process: no test-runner flags, so the production build of the tokeniser is measured.
    const output = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    console.info('[markdown benchmark] ' + output.trim());
    expect(output).toMatch(/extractMetadata \d+\.\d+ MB\/s/);
  }, 120_000);
});
