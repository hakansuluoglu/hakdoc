// Loaded on demand by loaders.ts (never import this statically): where the bundler put MathJax's
// web fonts. Keys are the file names MathJax's stylesheet asks for, values the addresses to use.
export const fontUrls: Record<string, string> = {};

for (const [path, url] of Object.entries(
  import.meta.glob('../../../../../node_modules/mathjax/es5/output/chtml/fonts/woff-v2/*.woff', {
    query: '?url',
    import: 'default',
    eager: true,
  }) as Record<string, string>,
)) {
  fontUrls[path.slice(path.lastIndexOf('/') + 1)] = url;
}
