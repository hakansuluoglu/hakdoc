// `obsidian://` URLs (vault-format §5.7). HakDoc cannot be the operating system's handler for the
// scheme, so it accepts the same actions in two other ways: as the query of its own page URL
// (`https://host/?action=open&file=…`) and by intercepting clicks on `obsidian://` links.
import type * as O from 'obsidian';

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseQuery(query: string, into: Record<string, string>): void {
  for (const pair of query.split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    // A key without `=` carries the string "true".
    if (eq === -1) into[decode(pair)] = 'true';
    else into[decode(pair.slice(0, eq))] = decode(pair.slice(eq + 1).replace(/\+/g, '%20'));
  }
}

/** Parses an `obsidian://` URL into the parameter object a protocol handler receives, or `null`. */
export function parseObsidianUrl(url: string): O.ObsidianProtocolData | null {
  const match = /^obsidian:\/\/([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(url.trim());
  if (!match) return null;
  const [, path = '', query = '', hash] = match;
  const params: Record<string, string> = {};
  let action: string;
  if (path.startsWith('/')) {
    // `obsidian:///absolute/path`: shorthand for `open` with `path`.
    action = 'open';
    params.path = decode(path);
  } else if (/^vault\//i.test(path)) {
    // `obsidian://vault/<vault>/<file path>`: shorthand for `open`.
    const segments = path.split('/').slice(1).map(decode);
    action = 'open';
    params.vault = segments[0] ?? '';
    if (segments.length > 1) params.file = segments.slice(1).join('/');
  } else {
    action = decode(path.replace(/\/+$/, ''));
  }
  parseQuery(query, params);
  if (hash !== undefined) params.hash = decode(hash);
  if (!action) return null;
  return { ...params, action };
}

/** Reads an action from the query of HakDoc's own URL (`?action=open&file=…`), or `null`. */
export function parsePageUrlAction(search: string, hash: string = ''): O.ObsidianProtocolData | null {
  const params: Record<string, string> = {};
  parseQuery(search.replace(/^\?/, ''), params);
  const action = params.action;
  if (!action) return null;
  if (hash && hash !== '#') params.hash = decode(hash.replace(/^#/, ''));
  return { ...params, action };
}

/** The URL the app generates for a file. */
export function buildObsidianUrl(vaultName: string, filePath: string): string {
  const withoutMd = filePath.replace(/\.md$/i, '');
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(withoutMd)}`;
}
