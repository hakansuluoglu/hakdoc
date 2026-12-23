// Test support for markdown/: a small fake of the parts of `app` this folder consumes, and helpers to
// compare rendered DOM with the captured fixtures. Imported by the unit tests and bundled into the
// browser harness of test/e2e/markdown.spec.ts; never imported by app code.
import type * as O from 'obsidian';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { LinkResolver } from '@shared/markdown/resolver.ts';
import { Events } from '../base/events';
import { EmbedRegistry } from './embed-registry';
import { registerMediaEmbeds } from './embeds';

export interface FakeFile {
  path: string;
  name: string;
  basename: string;
  extension: string;
  stat: { ctime: number; mtime: number; size: number };
  vault: unknown;
  parent: null;
}

export interface OpenLinkCall {
  linktext: string;
  sourcePath: string;
  newLeaf: unknown;
}

export interface FakeApp {
  app: O.App;
  /** Path → text. Mutate through `setFile` so the link index follows. */
  files: Map<string, string>;
  config: Record<string, unknown>;
  opened: OpenLinkCall[];
  searches: string[];
  workspace: Events;
  vault: Events;
  metadataCache: Events;
  file(path: string): O.TFile;
  setFile(path: string, text: string): void;
  removeFile(path: string): void;
}

function makeFile(path: string, text: string, vault: unknown): FakeFile {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return {
    path,
    name,
    basename: dot > 0 ? name.slice(0, dot) : name,
    extension: dot > 0 ? name.slice(dot + 1) : '',
    stat: { ctime: 1, mtime: 1, size: text.length },
    vault,
    parent: null,
  };
}

/** An `app` with a vault held in memory, real link resolution and metadata, and recorded navigation. */
export function createFakeApp(initial: Record<string, string> = {}): FakeApp {
  const files = new Map<string, string>();
  const handles = new Map<string, FakeFile>();
  const resolver = new LinkResolver();
  const config: Record<string, unknown> = {};
  const opened: OpenLinkCall[] = [];
  const searches: string[] = [];

  const vault = Object.assign(new Events(), {
    config,
    getConfig: (key: string): unknown => config[key],
    getName: (): string => 'Test vault',
    getResourcePath: (file: FakeFile): string => `/resource/${encodeURI(file.path)}?${file.stat.mtime}`,
    cachedRead: async (file: FakeFile): Promise<string> => files.get(file.path) ?? '',
    read: async (file: FakeFile): Promise<string> => files.get(file.path) ?? '',
    getAbstractFileByPath: (path: string): FakeFile | null => handles.get(path) ?? null,
    getFileByPath: (path: string): FakeFile | null => handles.get(path) ?? null,
  });
  const metadataCache = Object.assign(new Events(), {
    getFirstLinkpathDest: (linkpath: string, sourcePath: string): FakeFile | null => {
      if (linkpath === '') return handles.get(sourcePath) ?? null;
      const found = resolver.candidates(linkpath, sourcePath)[0];
      return found ? (handles.get(found) ?? null) : null;
    },
    getFileCache: (file: FakeFile): O.CachedMetadata | null => {
      const text = files.get(file.path);
      return text === undefined ? null : extractMetadata(text);
    },
  });
  const workspace = Object.assign(new Events(), {
    layoutReady: true,
    openLinkText: async (linktext: string, sourcePath: string, newLeaf?: unknown): Promise<void> => {
      opened.push({ linktext, sourcePath, newLeaf });
    },
  });
  const embedRegistry = new EmbedRegistry();
  registerMediaEmbeds(embedRegistry);
  const internalPlugins = {
    getEnabledPluginById: (id: string): unknown =>
      id === 'global-search' ? { openGlobalSearch: (query: string): number => searches.push(query) } : null,
  };

  const app = { vault, metadataCache, workspace, embedRegistry, internalPlugins } as unknown as O.App;
  const setFile = (path: string, text: string): void => {
    files.set(path, text);
    if (!handles.has(path)) {
      handles.set(path, makeFile(path, text, vault));
      resolver.add(path);
    }
  };
  for (const [path, text] of Object.entries(initial)) setFile(path, text);

  return {
    app,
    files,
    config,
    opened,
    searches,
    workspace,
    vault,
    metadataCache,
    file: (path) => handles.get(path) as unknown as O.TFile,
    setFile,
    removeFile: (path) => {
      files.delete(path);
      handles.delete(path);
      resolver.remove(path);
    },
  };
}

// Our own stand-ins for the notes and files the captured vault held next to the fixture notes.
export const SUPPORT_FILES: Record<string, string> = {
  'Target Note.md': [
    '---',
    'aliases:',
    '  - TN',
    '---',
    '# Target Note',
    '',
    'Opening paragraph of the target. ^para1',
    '',
    '## Second Section',
    '',
    'Text under the second section.',
    '',
    '### Deeper',
    '',
    'Deep text.',
    '',
    '## Third Section',
    '',
    'Closing text.',
    '',
  ].join('\n'),
  'folder/Deep Note.md': 'Deep note.\n',
  'pixel.png': '',
  'doc.pdf': '',
  'clip.wav': '',
  'movie.mp4': '',
  'data.csv': 'a,b\n',
  'board.canvas': '{}',
};

// ---------------------------------------------------------------------------------------------
// Comparing with the captured fixtures
// ---------------------------------------------------------------------------------------------

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'source']);

/**
 * Parses a capture (`*.view.html`, `*.render.html`) back into DOM. The captures are pretty-printed:
 * one node per line, indented; a text node on a line of its own is written in double quotes, and a
 * line break inside text is written as backslash-n.
 */
export function parseCapture(pretty: string, doc: Document = document): HTMLElement {
  const decoder = doc.createElement('textarea');
  const decode = (value: string): string => {
    decoder.innerHTML = value;
    return decoder.value;
  };
  const html = pretty
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      const quoted = /^"(.*)"$/.exec(trimmed);
      const content = quoted ? quoted[1]!.replace(/&/g, '&amp;').replace(/</g, '&lt;') : trimmed;
      return content.replace(/\\n/g, '\n');
    })
    .join('');

  // Built node by node rather than with the HTML parser: the captures come from a live DOM and nest
  // what the parser would rearrange (a `div` inside a `span` inside a `p`).
  const root = doc.createElement('div');
  const stack: Element[] = [root];
  const token = /<\/([\w-]+)>|<([\w-]+)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*>|([^<]+)/g;
  for (let match = token.exec(html); match; match = token.exec(html)) {
    const parent = stack[stack.length - 1]!;
    if (match[1]) {
      if (stack.length > 1) stack.pop();
    } else if (match[2]) {
      const el = doc.createElement(match[2]);
      for (const attribute of (match[3] ?? '').matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
        el.setAttribute(attribute[1]!, decode(attribute[2] ?? ''));
      }
      parent.appendChild(el);
      if (!VOID_TAGS.has(match[2])) stack.push(el);
    } else if (match[4]) {
      parent.appendChild(doc.createTextNode(decode(match[4])));
    }
  }
  return root.firstElementChild as HTMLElement;
}

export interface NormalizeOptions {
  /** Elements matching one of these selectors are dropped with their subtree. */
  drop?: string[];
  /** Elements matching one of these selectors keep their tag and attributes but lose their children. */
  hollow?: string[];
  /** Attribute names left out everywhere. */
  ignoreAttributes?: string[];
  /** Attribute names left out on elements matching a selector: `[selector, names]`. */
  ignoreAttributesOn?: Array<[string, string[]]>;
  /** Class names left out everywhere. */
  ignoreClasses?: string[];
  /** The document id of the rendering under test, replaced by `{docId}` as in the captures. */
  docId?: string;
}

/**
 * A canonical text form of a DOM subtree for comparison: attributes sorted, classes sorted,
 * whitespace-only text between elements dropped, icons reduced to their class, typeset math, and
 * resource URLs masked the way the captures mask them.
 */
export function normalizeDom(root: Element, options: NormalizeOptions = {}): string {
  const drop = options.drop ?? [];
  const hollow = options.hollow ?? [];
  const ignored = new Set(options.ignoreAttributes ?? []);
  const ignoredOn = options.ignoreAttributesOn ?? [];
  const ignoredClasses = new Set(options.ignoreClasses ?? []);
  const classes = (value: string): string =>
    value
      .split(/\s+/)
      .filter((name) => name && !ignoredClasses.has(name))
      .sort()
      .join(' ');
  const mask = (value: string): string => {
    let out = value;
    if (options.docId) out = out.split(options.docId).join('{docId}');
    return out.replace(/\/resource\/([^?"]*)\?\d+/g, (_whole, path: string) => `{resource}{vault}/${decodeURI(path)}?{mtime}`);
  };
  const walk = (node: Node, indent: string): string => {
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? '';
      if (value.trim() === '' && node.parentNode && node.parentNode.childNodes.length > 1) return '';
      return `${indent}${JSON.stringify(mask(value))}\n`;
    }
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    if (drop.some((selector) => el.matches(selector))) return '';
    const tag = el.localName;
    if (tag === 'svg' || tag === 'svg-placeholder') {
      return `${indent}<icon ${classes(el.getAttribute('class') ?? '')}>\n`;
    }
    if (tag === 'mjx-container') return `${indent}<mathjax${el.getAttribute('display') === 'true' ? ' display' : ''}>\n`;
    const local = new Set<string>();
    for (const [selector, names] of ignoredOn) {
      if (el.matches(selector)) for (const name of names) local.add(name);
    }
    const attributes = el
      .getAttributeNames()
      .filter((name) => !ignored.has(name) && !local.has(name))
      .sort()
      .map((name) => {
        let value = el.getAttribute(name) ?? '';
        if (name === 'class') value = classes(value);
        if (name === 'style') value = value.replace(/\s+/g, '').replace(/;$/, '');
        // An emptied `class` or `style` is the same as none.
        if ((name === 'class' || name === 'style') && value === '') return '';
        return ` ${name}=${JSON.stringify(mask(value))}`;
      })
      .join('');
    let out = `${indent}<${tag}${attributes}>\n`;
    if (VOID_TAGS.has(tag) || hollow.some((selector) => el.matches(selector))) return out;
    for (const child of Array.from(el.childNodes)) out += walk(child, `${indent}  `);
    return out;
  };
  return walk(root, '');
}
