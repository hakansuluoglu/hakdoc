// The outgoing links of a note as data. DOM-free.

export interface LinkRef {
  /** Link target as written, subpath included. */
  link: string;
}

export interface OutgoingLink {
  /** Vault path of the target when it resolves, else the link path as written. */
  key: string;
  /** Path of the resolved target, or `null` for a link to a note that does not exist. */
  path: string | null;
  /** Link path without subpath, as first written. */
  linkpath: string;
  /** How many links of the note point there. */
  count: number;
}

/**
 * One entry per distinct target, in the order of first appearance, links that resolve first.
 * `resolve` maps a link path (no subpath) to the target's vault path or `null`.
 */
export function collectOutgoing(refs: LinkRef[], resolve: (linkpath: string) => string | null): OutgoingLink[] {
  const byKey = new Map<string, OutgoingLink>();
  for (const ref of refs) {
    const hash = ref.link.indexOf('#');
    const linkpath = (hash === -1 ? ref.link : ref.link.slice(0, hash)).trim();
    // A link to a heading of the note itself goes nowhere else.
    if (linkpath === '') continue;
    const path = resolve(linkpath);
    const key = path ?? `?${linkpath.toLocaleLowerCase()}`;
    const existing = byKey.get(key);
    if (existing) existing.count++;
    else byKey.set(key, { key, path, linkpath, count: 1 });
  }
  const all = Array.from(byKey.values());
  return all.filter((link) => link.path !== null).concat(all.filter((link) => link.path === null));
}

export function outgoingSignature(links: OutgoingLink[]): string {
  return links.map((link) => `${link.key}\u0001${link.count}`).join('\u0002');
}
