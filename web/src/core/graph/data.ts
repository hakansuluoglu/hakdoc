// Builds the graph that is drawn from the vault's link index: which nodes exist under the current
// filters and how they are connected. DOM-free; the view feeds it from the metadata cache.
import { parseQuery, type QueryTarget } from './query';

export type NodeType = 'note' | 'attachment' | 'unresolved' | 'tag';

export interface SourceFile {
  path: string;
  /** A note (Markdown, canvas, base) rather than an attachment. */
  note: boolean;
  /** Tags with the leading `#`. */
  tags: string[];
}

export interface GraphSource {
  files: SourceFile[];
  /** Source path -> destination path -> count (`metadataCache.resolvedLinks`). */
  resolvedLinks: Record<string, Record<string, number>>;
  /** Source path -> link text -> count (`metadataCache.unresolvedLinks`). */
  unresolvedLinks: Record<string, Record<string, number>>;
}

export interface GraphFilters {
  search: string;
  showTags: boolean;
  showAttachments: boolean;
  /** "Existing files only". */
  hideUnresolved: boolean;
  showOrphans: boolean;
}

export interface LocalScope {
  /** The note the local graph is about. */
  path: string;
  /** How many links away from it a node may be. */
  depth: number;
  backlinks: boolean;
  forelinks: boolean;
  /** Also show the links among the neighbours themselves. */
  interlinks: boolean;
}

export interface GraphNode {
  /** Vault path for files, the link text for unresolved notes, `#tag` for tags. */
  id: string;
  type: NodeType;
  label: string;
  /** Number of links at this node. */
  weight: number;
  tags: string[];
  /** The note a local graph is about. */
  focused: boolean;
}

export interface GraphModel {
  nodes: GraphNode[];
  /** Pairs of node indices, source then target. */
  links: Array<[number, number]>;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function labelOf(path: string, note: boolean): string {
  const name = fileName(path);
  // Notes are known by their name; an attachment keeps its extension to tell `a.png` from `a.pdf`.
  return note && /\.md$/i.test(name) ? name.slice(0, -3) : name;
}

export function queryTargetOf(node: Pick<GraphNode, 'id' | 'type' | 'tags'>): QueryTarget {
  return { path: node.id, name: node.type === 'tag' ? node.id : fileName(node.id), tags: node.type === 'tag' ? [node.id] : node.tags };
}

export function buildGraph(source: GraphSource, filters: GraphFilters, local?: LocalScope | null): GraphModel {
  const matcher = parseQuery(filters.search);
  const ids = new Map<string, number>();
  const nodes: GraphNode[] = [];
  const edges = new Set<string>();
  const links: Array<[number, number]> = [];

  const addNode = (id: string, type: NodeType, label: string, tags: string[]): number => {
    const existing = ids.get(id);
    if (existing !== undefined) return existing;
    ids.set(id, nodes.length);
    nodes.push({ id, type, label, weight: 0, tags, focused: false });
    return nodes.length - 1;
  };
  const addLink = (from: number, to: number): void => {
    if (from === to) return;
    const key = `${from}>${to}`;
    if (edges.has(key)) return;
    edges.add(key);
    links.push([from, to]);
  };

  const byPath = new Map<string, SourceFile>();
  for (const file of source.files) byPath.set(file.path, file);
  // The local graph keeps its note even when the search would filter it out.
  const admitted = (file: SourceFile): boolean => {
    if (!file.note && !filters.showAttachments) return false;
    if (local && file.path === local.path) return true;
    return !matcher || matcher({ path: file.path, name: fileName(file.path), tags: file.tags });
  };

  for (const file of source.files) {
    if (admitted(file)) addNode(file.path, file.note ? 'note' : 'attachment', labelOf(file.path, file.note), file.tags);
  }
  for (const [from, targets] of Object.entries(source.resolvedLinks)) {
    const fromIndex = ids.get(from);
    if (fromIndex === undefined) continue;
    for (const to of Object.keys(targets)) {
      const toIndex = ids.get(to);
      if (toIndex !== undefined) addLink(fromIndex, toIndex);
    }
  }
  if (!filters.hideUnresolved) {
    for (const [from, targets] of Object.entries(source.unresolvedLinks)) {
      const fromIndex = ids.get(from);
      if (fromIndex === undefined) continue;
      for (const linktext of Object.keys(targets)) {
        // Two spellings of one missing note are one node.
        const id = linktext.replace(/\.md$/i, '');
        if (byPath.has(id)) continue;
        addLink(fromIndex, addNode(id, 'unresolved', fileName(id), []));
      }
    }
  }
  if (filters.showTags) {
    const fileCount = nodes.length;
    for (let index = 0; index < fileCount; index++) {
      const node = nodes[index] as GraphNode;
      if (node.type !== 'note') continue;
      for (const tag of node.tags) addLink(index, addNode(tag.toLowerCase(), 'tag', tag, []));
    }
  }

  let keep: boolean[] | null = null;
  let keptLinks = links;
  if (local) {
    // Breadth-first from the note, following the directions that are switched on.
    const start = ids.get(local.path);
    keep = nodes.map(() => false);
    const treeLinks = new Set<number>();
    if (start !== undefined) {
      const out: number[][] = nodes.map(() => []);
      const into: number[][] = nodes.map(() => []);
      links.forEach(([from, to], linkIndex) => {
        (out[from] as number[]).push(linkIndex);
        (into[to] as number[]).push(linkIndex);
      });
      keep[start] = true;
      (nodes[start] as GraphNode).focused = true;
      let frontier = [start];
      for (let step = 0; step < Math.max(1, local.depth) && frontier.length > 0; step++) {
        const next: number[] = [];
        for (const index of frontier) {
          const visit = (linkIndex: number, other: number): void => {
            treeLinks.add(linkIndex);
            if (!keep![other]) {
              keep![other] = true;
              next.push(other);
            }
          };
          // Tags and missing notes hang off notes whatever the direction switches say.
          for (const linkIndex of out[index] as number[]) {
            const other = (links[linkIndex] as [number, number])[1];
            if (local.forelinks || (nodes[other] as GraphNode).type !== 'note') visit(linkIndex, other);
          }
          if (local.backlinks) for (const linkIndex of into[index] as number[]) visit(linkIndex, (links[linkIndex] as [number, number])[0]);
        }
        frontier = next;
      }
    }
    keptLinks = links.filter(([from, to], linkIndex) => keep![from] && keep![to] && (local.interlinks || treeLinks.has(linkIndex)));
  }

  for (const [from, to] of keptLinks) {
    (nodes[from] as GraphNode).weight += 1;
    (nodes[to] as GraphNode).weight += 1;
  }
  const remap = new Map<number, number>();
  const outNodes: GraphNode[] = [];
  nodes.forEach((node, index) => {
    if (keep && !keep[index]) return;
    if (!filters.showOrphans && node.weight === 0 && !node.focused) return;
    remap.set(index, outNodes.length);
    outNodes.push(node);
  });
  const outLinks: Array<[number, number]> = [];
  for (const [from, to] of keptLinks) {
    const a = remap.get(from);
    const b = remap.get(to);
    if (a !== undefined && b !== undefined) outLinks.push([a, b]);
  }
  return { nodes: outNodes, links: outLinks };
}
