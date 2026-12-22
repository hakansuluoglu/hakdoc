// @vitest-environment node
// The heavy libraries (Mermaid, MathJax, PDF.js, Prism and its language table) must only ever be
// reached through a dynamic import(), or the bundler puts them into the entry chunk. A production
// build shows that best, but takes too long for a unit test; this scans the client sources instead.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(here, '../..');

const HEAVY = ['mermaid', 'mathjax', 'pdfjs-dist', 'prismjs', '@mermaid-js'];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** Module specifiers a file loads eagerly: `import ... from 'x'`, `import 'x'`, `export ... from 'x'`. Type-only ones are erased. */
function staticImports(code: string): string[] {
  const out: string[] = [];
  // Comments may quote import statements; they are not code.
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const statement = /^\s*(import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
  for (const match of stripped.matchAll(statement)) {
    if (!match[2]) out.push(match[3] as string);
  }
  return out;
}

function isHeavy(specifier: string): boolean {
  return HEAVY.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

describe('heavy libraries stay out of the entry chunk', () => {
  const files = sourceFiles(webSrc);

  it('finds the client sources and understands import statements', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain(path.join(here, 'loaders.ts'));
    expect(
      staticImports(
        [
          "import a from 'mermaid';",
          "import type { B } from 'pdfjs-dist';",
          "import 'prismjs/components/prism-python';",
          "export { c } from 'mathjax/es5/tex-chtml-full.js';",
          "const d = await import('mermaid');",
          "// import e from 'mermaid';",
          "import {\n  f,\n  g,\n} from './lazy/prism-languages';",
        ].join('\n'),
      ),
    ).toEqual(['mermaid', 'prismjs/components/prism-python', 'mathjax/es5/tex-chtml-full.js', './lazy/prism-languages']);
  });

  it('no client module imports a heavy library statically, except the lazily loaded modules', () => {
    const offenders: string[] = [];
    for (const file of files) {
      // Modules under base/lazy/ are themselves only loaded on demand (checked below).
      if (file.startsWith(path.join(here, 'lazy') + path.sep)) continue;
      for (const specifier of staticImports(fs.readFileSync(file, 'utf8'))) {
        if (isHeavy(specifier)) offenders.push(`${path.relative(webSrc, file)} -> ${specifier}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('nothing imports the base/lazy modules statically', () => {
    const lazyDir = path.join(here, 'lazy');
    const offenders: string[] = [];
    for (const file of files) {
      for (const specifier of staticImports(fs.readFileSync(file, 'utf8'))) {
        if (!specifier.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), specifier);
        if (target === lazyDir || target.startsWith(lazyDir + path.sep)) offenders.push(`${path.relative(webSrc, file)} -> ${specifier}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('loaders.ts reaches each library through import()', () => {
    const code = fs.readFileSync(path.join(here, 'loaders.ts'), 'utf8');
    for (const specifier of ['prismjs', 'mermaid', 'mathjax/es5/tex-chtml-full.js', 'pdfjs-dist/legacy/build/pdf.mjs', './lazy/prism-languages', './lazy/mathjax-fonts']) {
      expect(code, specifier).toContain(`import('${specifier}')`);
    }
  });
});
