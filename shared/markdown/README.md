# shared/markdown

The one Markdown core, used by the browser client and by the server: the
Obsidian-flavoured parser, note metadata (`CachedMetadata`), YAML and
frontmatter helpers, link resolution, link generation and link rewriting.
DOM-free and free of Node built-ins. Specs: `design/compat/markdown.md`
(sections 2, 3, 6, 7, 9) and `design/compat/vault-format.md` (sections 2, 3).

```ts
import { parseMarkdown, extractMetadata, LinkResolver } from '@shared/markdown/index.ts';
```

| Module | What it holds |
|---|---|
| `parse.ts` | `parseMarkdown(text): MarkdownTree` |
| `metadata.ts` | `extractMetadata(text)`, `metadataFromTree(tree, text)`, `listFootnotes(tree)` |
| `yaml.ts` | `parseYaml`, `stringifyYaml` |
| `frontmatter.ts` | `getFrontMatterInfo`, `parseFrontMatterEntry / StringArray / Aliases / Tags / CssClasses` |
| `links.ts` | `getLinkpath`, `parseLinktext`, `stripHeading`, `stripHeadingForLink`, wikilink / embed-size / URL helpers, `defaultCalloutTitle` |
| `resolver.ts` | `LinkResolver`, `fileToLinktext`, `generateMarkdownLink`, `resolveNoteLinks` |
| `rename.ts` | `rewriteLinksForRename`, `planLinkRewrites`, `applyLinkEdits` |
| `cache-helpers.ts` | `resolveSubpath`, `getAllTags`, `iterateCacheRefs`, `iterateRefs` |
| `syntax.ts` | the micromark constructs for Obsidian syntax (internal to the parser) |
| `types.ts` | node types of the tree |

## The tree

`parseMarkdown` returns an mdast-shaped tree: the node type names and fields of
[mdast](https://github.com/syntax-tree/mdast) wherever mdast has the construct,
so `mdast-util-to-hast` style converters work on it with handlers added for the
node types below.

**The root's children are the blocks.** Each top-level node is one reading-view
section and one `CachedMetadata.sections` entry; its `type` is the section type.
The closed set is `yaml`, `heading`, `paragraph`, `list`, `blockquote`,
`callout`, `code`, `table`, `html`, `thematicBreak`, `math`, `comment`,
`footnoteDefinition`, `definition`.

**Positions are Obsidian's, not unist's.** Every node has
`position: { start, end }` with `{ line, col, offset }`: all 0-based, counted in
UTF-16 code units, `end` exclusive. A block's end excludes its trailing
newline. With CRLF every `\r` counts in `offset` and is left out of line-end
columns. A byte-order mark counts as one unit (the first block then starts at
offset 1); frontmatter behind it is still frontmatter, for the parser and for
`getFrontMatterInfo` alike. A lone CR ends a line everywhere, the YAML of the
frontmatter included.

Differences from stock mdast that a renderer must know:

- **Soft line breaks are their own `text` node** with the value `'\n'` (also for
  CRLF sources). Every other text node therefore lies on one line. A hard break
  is a `break` node, as usual.
- `text` values have escapes and character references resolved, as in mdast.
  Line endings inside `code`, `math`, `html` and `inlineCode` values and in an
  image's `alt` are always `\n`; only `yaml.value` is the verbatim source.
- `listItem.checked` is `null` for a non-task; for a task the marker `[c] ` is
  removed from the text and `listItem.task` holds the character as written.
- Inline code in a table cell keeps the backslash of `\|` (observed behaviour).
- `code.lang` is the first word of the info string as written; lower-casing it
  for the `language-` class is the renderer's job.

### Node types that are not in mdast

Blocks:

| Type | Source | Fields |
|---|---|---|
| `yaml` | frontmatter between `---` fences at offset 0 | `value`: the text between the fences |
| `callout` | block quote whose first line is `[!type]`, `[!type]+`, `[!type]-`, optionally with `\|metadata` and a title | `calloutType` (lower-cased, trimmed, spaces to hyphens), `fold` (`''`, `'+'`, `'-'`), `metadata`, `title` (inline nodes; empty means the default title, see `defaultCalloutTitle`), `children` (body blocks) |
| `math` | `$$` line, content lines, `$$` line | `value`, `meta` |
| `comment` | a `%%` that opens a line and is not closed on it, up to the next `%%` or the end of the document | `children` (inline nodes; renders as nothing, but links and tags inside are indexed) |
| `footnoteDefinition` | `[^id]: text` | `identifier` (case-folded), `label`, `children` |

Any block can carry `blockId` (the id without the caret). A list item carries
its own; an id inside a quote, callout, table cell or heading is lifted to the
top-level block. A paragraph that consists only of `^id` is **not** in the
tree: it sets `blockId` on the block before it. As the very first block it
names nothing and is dropped all the same (a standalone id never becomes a
section).

Inlines:

| Type | Source | Fields |
|---|---|---|
| `wikilink` | `[[target#subpath\|alias]]` | `link` (normalised target with subpath), `alias` (`null` without a pipe), `displayText` (alias, or the target with `#` shown as ` > `; literal text), `original` |
| `embed` | `![[target\|alias-or-size]]` | as `wikilink`, plus `alt`, `width?`, `height?` (size taken from the text after the last pipe) |
| `tag` | `#tag` | `tag` (with the `#`) |
| `highlight` | `==text==` | `children` |
| `inlineMath` | `$x$`, or `$$x$$` inside a paragraph | `value`, `display` (`true` for the `$$` form: rendered inline with the block class) |
| `inlineComment` | `%%text%%` on one line | `children` (renders as nothing) |
| `footnoteReference` | `[^id]` | `identifier`, `label`. Emitted with or without a definition; a reference without one renders as the bare id |
| `inlineFootnote` | `^[text]` | `children` |
| `blockId` | the `^id` at the end of a block | `id`. Renders as nothing; the whitespace before it stays in the preceding text node |

Markdown links and images stay `link` / `image` nodes. Whether one is internal
is a property of its URL: `internalLinkFromUrl(node.url)` returns the decoded
link text, or `null` for an external link. An image's `alt` may end in a size;
`parseEmbedDisplay(alt, alt)` splits it. Reference links stay
`linkReference` / `imageReference` and are rendered as external links.

Footnotes are numbered in order of first reference: `listFootnotes(tree)`
returns the footnotes that render, with their index and reference count.

### Syntax decisions where the spec leaves room

- A comment block interrupts a paragraph (a `%%` line directly under text
  starts the comment). Text after the closing `%%` on its line is swallowed.
- Inline math, inline comments and inline footnotes stay on one line.
- For `$x$`, a `$` preceded by a blank or followed by a digit ends the attempt:
  the opening `$` is then literal (`costs $5 and $10, but $x$ is math`).
- A one-line `$$x$$` at the start of a block is a paragraph with display
  `inlineMath`, not a `math` block.
- `\==` is a plain escape: it never opens or closes a highlight (the reference
  lets a later `\==` close a dangling `==`; not reproduced).
- A block id is honoured on headings too; the heading text in the cache keeps
  the `^id`.
- Bare e-mail addresses are linked after tokenising, per text node. A text run
  that contains a backslash escape or a character reference is skipped.
- Reference and footnote ids in the cache are the case-folded identifiers.

## Metadata

`extractMetadata(text)` returns what `metadataCache.getFileCache` returns:
empty collections left out, `v: 1` always present, including the two zero-width
`text` / `element` sections behind the last block when a footnote renders. The
vectors in `__fixtures__/` are observed `getFileCache` outputs (the `.json`
next to each note; `resolvedLinks` / `unresolvedLinks` are checked too, through
`resolveNoteLinks`). `markdown.md` section 7 lists the top-level keys with the
frontmatter ones first; the captures have them last, after `v`, and that is the
order used here.

`benchmark.test.ts` prints the throughput of `parseMarkdown` and
`extractMetadata`. It measures in a fresh Node process, because the test
runner loads the tokeniser's slower development build.

## Links

`LinkResolver` is the file index: `add` / `remove` / `rename` paths,
`candidates(linkpath, sourcePath)` (the ranked list, `getLinkpathDest`) and
`resolve(linkpath, sourcePath)` (`getFirstLinkpathDest`). Feed it every file of
the vault tree, attachments included; dot-folders are not part of the tree.

**Tie-break.** Where the reference's result depends on the order in which files
entered its index (several candidates of equal path length in the same group),
ours is deterministic: lexicographic by full path. So `[[Target]]` from a root
note with `A/Target.md` and `B/Target.md` resolves to `A/Target.md` here, while
the reference instance happened to pick `B/Target.md`.

`fileToLinktext` and `generateMarkdownLink` take the resolver and plain paths;
the link format and the wikilink / Markdown mode are parameters, not settings
lookups. `rewriteLinksForRename(text, cache, context)` returns the note's text
with the links that a rename affected rewritten; `context` carries the index
before and after the rename and the map of renamed paths. A reference changes
only when it now resolves to nothing or its ranked list of candidate *files*
differs: a file that was renamed or moved is still the same candidate under
its new path. So moving a note leaves `[[note]]`, `[[Note.md]]` and
`[x](Note.md)` exactly as written as long as they keep resolving to it,
whatever the link format setting is; only a link that has to change is
regenerated in the current format. Links into the same note (`[[#Heading]]`)
are never rewritten. Frontmatter links are rewritten where they are a quoted
YAML value.

## Robustness and cost

Block nesting is walked without recursion, so a line of thousands of `>` is
parsed like any other. Three shapes that used to rescan their line no longer
do: unclosed `^[`, `==` closers without a partner, and long runs of name
characters around an `@` (`robustness.test.ts` holds budgets for these).

Still quadratic, and only for input far from ordinary notes: a single
paragraph with tens of thousands of inline tokens. Paired highlights behave
like emphasis and strikethrough there (32 000 `==a==` on one line take
seconds, as do 32 000 `*a*` in the stock tokeniser), and so do thousands of
highlights nested in each other. Many block quotes separated by blank lines
and very deep lists are slow inside micromark itself, and the `yaml` package
checks key uniqueness in quadratic time for frontmatter with thousands of
keys.

`resolveSubpath('#A#B')` follows vault-format.md 3.6 literally: `B` is the next
heading after `A` that is deeper than `A` and has that text. A `B` that sits
under a later sibling of `A` therefore still matches, which markdown.md 2.17
words differently ("only when it lies under `A`"); the two documents disagree
and no capture decides it.

## Running in a Web Worker

The code itself never touches the DOM, but one transitive dependency does in
browser bundles: `decode-named-character-reference` ships a `browser` entry
that decodes entities through `document.createElement`. That is fine on the
main thread and fails in a worker. A bundle that runs the parser in a worker
must resolve that package to its plain entry (`index.js`), for example with a
`resolve.alias` in the Vite config or the `worker` export condition.

## Dependencies

micromark with the GFM table, strikethrough, footnote (definitions only),
literal autolink (URL forms only) and frontmatter extensions,
`mdast-util-from-markdown` to build the tree, and `yaml`.
