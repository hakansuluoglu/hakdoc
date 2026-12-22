// Shared by every skeleton stub in this folder. Not generated: tools/gen never touches this file.

const warned = new Set<string>();

/**
 * Creates the error a stub throws for an API that has no behaviour yet.
 *
 *   throw notImplemented('Vault.read');
 *
 * In dev (and in tests) the first hit per name is also logged, so a plugin that swallows the
 * exception still leaves a trace of which API it needed.
 */
export function notImplemented(name: string): Error {
  if (import.meta.env?.DEV && !warned.has(name)) {
    warned.add(name);
    console.warn(`[obsidian] not implemented: ${name}`);
  }
  const error = new Error(`obsidian API not implemented: ${name}`);
  error.name = 'NotImplementedError';
  return error;
}
