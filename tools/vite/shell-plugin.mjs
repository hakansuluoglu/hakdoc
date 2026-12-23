// Build step of the app shell (web/src/shell, web/public/sw.js).
//
// 1. Works out which emitted files make up the app shell: everything the first screen needs. That
//    is the entry chunk, the chunks the start-up modules import dynamically (the app itself), their
//    static imports, the stylesheets and the worker scripts. Chunks that are only reached through a
//    later dynamic import (Mermaid, MathJax, PDF.js, Prism languages, editor language modes) are
//    on-demand: the service worker caches them the first time they are used.
// 2. Adds `<link rel="modulepreload">` for the shell chunks to index.html, so they are fetched in
//    parallel with the entry instead of one after the other.
// 3. Writes the precache list and a version derived from it into the copied service worker. The
//    version is what makes a new deployment a new service worker.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Modules whose dynamic imports belong to start-up rather than to a feature used later. */
const STARTUP_MODULES = [/\/web\/src\/main\.ts$/, /\/web\/src\/start\.ts$/];

/** Emitted files that are part of the shell although no chunk imports them. */
const SHELL_ASSET = /(^|\/)index-worker-[^/]+\.js$/;

const PLACEHOLDER = /\/\*__HAKDOC_BUILD__\*\/[\s\S]*?\/\*__END__\*\//;

/** File names (relative to the output folder) of the chunks and stylesheets the first screen needs. */
export function shellFiles(bundle) {
  const chunks = Object.values(bundle).filter((file) => file.type === 'chunk');
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const isStartup = (chunk) => chunk.isEntry || Object.keys(chunk.modules ?? {}).some((id) => STARTUP_MODULES.some((pattern) => pattern.test(id)));
  const seen = new Set();
  const visit = (fileName) => {
    if (seen.has(fileName)) return;
    const chunk = byName.get(fileName);
    if (!chunk) return;
    seen.add(fileName);
    for (const name of chunk.imports) visit(name);
    if (isStartup(chunk)) for (const name of chunk.dynamicImports) visit(name);
  };
  for (const chunk of chunks) if (chunk.isEntry) visit(chunk.fileName);
  const scripts = [...seen];
  const styles = new Set();
  for (const name of scripts) for (const css of byName.get(name).viteMetadata?.importedCss ?? []) styles.add(css);
  const extra = Object.keys(bundle).filter((name) => SHELL_ASSET.test(name) && !name.endsWith('.map'));
  return { scripts, styles: [...styles], extra };
}

export function hakdocShell() {
  let outDir = '';
  let entryFiles = [];
  return {
    name: 'hakdoc-shell',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        if (!context.bundle) return html;
        const { scripts } = shellFiles(context.bundle);
        // The entry and what it imports statically already have their tags.
        const present = new Set([...html.matchAll(/(?:src|href)="\/([^"]+)"/g)].map((match) => match[1]));
        entryFiles = scripts;
        return scripts
          .filter((name) => !present.has(name))
          .map((name) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: `/${name}` }, injectTo: 'head' }));
      },
    },
    async writeBundle(_options, bundle) {
      const { scripts, styles, extra } = shellFiles(bundle);
      const files = [...new Set([...scripts, ...styles, ...extra])].map((name) => `/${name}`).sort();
      // Every hashed file of this build: what may stay in the on-demand cache after an update.
      const assets = Object.keys(bundle)
        .filter((name) => name.startsWith('assets/') && !name.endsWith('.map'))
        .map((name) => name.slice('assets/'.length))
        .sort();
      const swPath = path.join(outDir, 'sw.js');
      const source = await readFile(swPath, 'utf8');
      if (!PLACEHOLDER.test(source)) throw new Error('hakdoc-shell: web/public/sw.js has no build placeholder');
      const html = await readFile(path.join(outDir, 'index.html'));
      const version = createHash('sha256')
        .update(files.join('\n'))
        .update(html)
        .update(source.replace(PLACEHOLDER, ''))
        .digest('hex')
        .slice(0, 12);
      const build = { version, precache: files, assets };
      await writeFile(swPath, source.replace(PLACEHOLDER, () => `/*__HAKDOC_BUILD__*/ ${JSON.stringify(build)} /*__END__*/`));
      await writeFile(path.join(outDir, 'shell-manifest.json'), JSON.stringify({ version, precache: files, preload: entryFiles }, null, 2));
    },
  };
}
