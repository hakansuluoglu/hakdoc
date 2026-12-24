# Obsidian-flavoured Markdown: syntax, reading-view DOM, metadata cache

Scope: what `web/src/markdown/`, the reading view in `web/src/editor/`, and `MetadataCache` in
`web/src/obsidian/` must reproduce so that vaults, themes and community plugins behave as they do in
Obsidian 1.15.1.

## What implementers must do

1. Build one parser whose unit is the **top-level block**: the reading view emits one wrapper `div.el-<tag>` per block and `CachedMetadata.sections` has one entry per block.
2. Count every position as 0-based `line` / `col` / `offset` in **UTF-16 code units**; `end` is exclusive.
3. Emit exactly the element, class and attribute structure of section 4; themes and plugins select on it.
4. Render in this fixed order: block HTML -> sanitise -> wrapper -> collapse indicators and bullets -> post-processors by `sortOrder` -> embeds -> `is-unresolved`.
5. Post-process every section soon after the note opens, on **detached** wrappers, and keep only sections near the viewport attached.
6. Make `MarkdownRenderer.render()` the same pipeline without wrappers: blocks appended to the caller's element, each post-processor called once with that element.
7. Make `getFileCache()` match the vectors in section 7 field for field (absent keys included) and fire `changed` -> `resolve` -> `resolved` asynchronously after the vault event.
8. Resolve links by file name first (case-insensitive), treat a Markdown link as internal when its URL has no `:`, and never resolve through aliases.

## 1. Evidence and notation

All observations are from Obsidian **1.15.1** (window title read back from the instance; the installer
shell is 1.12.7 / Electron 39). Three kinds of evidence are used and marked on each non-obvious claim:

- **[L]** observed on a live, isolated 1.15.1 instance over the DevTools protocol (scratch vault, own
  profile). Captures are in `.research/markdown/fixtures/` (git-ignored).
- **[S]** read from the 1.15.1 renderer bundle (`app.js`, `worker.js`, `app.css`) and restated here.
- **[I]** inferred; not directly confirmed.

Defaults in force during capture: a new vault with an empty `.obsidian/app.json`, so
`strictLineBreaks=false`, `useMarkdownLinks=false`, `readableLineLength=true`, `foldHeading=true`,
`foldIndent=true`, `showIndentGuide=true`, `propertiesInDocument="visible"`, `showInlineTitle=true`. [L]

## 2. Syntax

The dialect is CommonMark + GFM tables/strikethrough/task lists/autolinks + the extensions below.
It does **not** include: `~sub~`, `^sup^`, `++ins++`, emoji shortcodes, smart punctuation, definition
lists, or heading attribute syntax. [L]

### 2.1 Wikilinks

Forms: `[[target]]`, `[[target|display]]`, `[[target#Heading]]`, `[[target#Heading#Subheading]]`,
`[[target#^blockid]]`, `[[#Heading]]`, `[[#^blockid]]` (same file).

| Rule | Evidence |
|---|---|
| The inner text ends at the first `]]`, must be on one line and must not contain `[[`. `[[]]` is not a link. | [L][S] |
| Split at the **first** pipe whose index is greater than 0. Left = link, right = display text; both are trimmed. Later pipes stay in the display text (a link written with display part `a`, pipe, `b` displays `a\|b`). | [L][S] |
| An empty display part (link, pipe, nothing) yields `displayText: ""` and an empty anchor. | [L] |
| A backslash immediately before the pipe (the form needed inside a table cell) is dropped from the link. | [L][S] |
| Link text normalisation: NBSP -> space, trim, Unicode NFC. | [S] |
| Default display text (no alias): split the link on `#`, drop empty parts, join with `" > "`. `Target Note#Second Section` -> `Target Note > Second Section`; `#Local Heading` -> `Local Heading`; `#^here` -> `^here`. | [L][S] |
| The display text is literal: no Markdown or HTML is interpreted in it. | [L] |
| `[[Note^id]]` (no `#`) is a link to a file literally named `Note^id`, not a block link. | [L] |
| Recognised in paragraphs, headings, list items, table cells, callout titles, footnotes, inline HTML (`<span>[[A]]</span>`) and inside `%% %%` comments (indexed, not rendered). Not recognised in inline code, code blocks, math, or block-level HTML. | [L] |
| `\[\[A]]` is literal text. | [L] |

The link string is split into file part and subpath at the first `#` (`parseLinktext` returns
`{path, subpath}` where `subpath` keeps its leading `#`; `getLinkpath` returns just the path). [L]

### 2.2 Markdown links

- `[text](url "title")`, `[text](<url with spaces>)`. A URL containing a raw space without angle
  brackets is **not** a link. [L]
- **Internal vs external:** the URL is internal when it starts with `./` or `../`, or when it contains
  no `:` at all. Everything else is external. [S][L]
- Internal URLs are percent-decoded (`Target%20Note.md#Second%20Section` -> `Target Note.md#Second Section`)
  and normalised like wikilinks. If decoding throws, the link is treated as external. [S]
- Autolinks: bare `http://` / `https://` URLs, `www.` hosts (href gets `http://` prepended), bare
  e-mail addresses (href `mailto:`), and `<https://...>`. Bare `ftp://`, `obsidian://`, `mailto:x` are
  **not** auto-linked. [L]
- Reference links `[text][id]`, `[id][]`, `[id]` with `[id]: url "title"` are rendered as **external**
  anchors with the raw, still-encoded URL even when the target is a vault file, and they are not
  recorded in `links`. Only the definition is recorded (`referenceLinks`). [L]
- Raw `<a href="Note">` in HTML is left alone: no `internal-link` class, no resolution. [L]

### 2.3 Embeds

- `![[file]]`, `![[file#Heading]]`, `![[file#^block]]`, `![[#Heading]]`, `![[file|display-or-size]]`,
  and the Markdown form `![alt](internal-url)`.
- **Size** [S][L]: a size is `W` or `WxH` where both are decimal integers; optional spaces around the
  numbers and the `x`. `x200`, `100x`, `1e2` are not sizes. Height is emitted only when non-zero.
  - Wikilink embed: take the text after the **last** `|` of the display part; if it is a size, it
    becomes `width`/`height` and the remainder becomes `alt`. If nothing remains, `alt` is the link
    text. `![[p.png|cap|100x50]]` -> alt `cap`, 100x50. `![[p.png|100|cap]]` -> alt `100|cap`, no size.
  - Markdown image: same rule applied to the alt text. `![alt|64](p.png)` -> alt `alt`, width 64.
- **PDF subpath**: `#page=N`, `#height=N` (pixels), combinable with `&`. [L] (`#page=3` and
  `#page=2&height=400` were observed; other keys were not tested.)
- **External images** `![alt|size](https://...)` are plain `<img>` elements, not embeds, and are not in
  the cache. A YouTube or tweet URL in image position is replaced by an `<iframe class="external-embed">`. [L]
- **File types** (the embed registry's extensions) [L]: `md`; images `bmp png jpg jpeg gif svg webp avif`;
  audio `mp3 wav m4a 3gp flac ogg oga opus`; video `mp4 webm ogv mov mkv`; `pdf`; `canvas`; `base`.
  Any other existing file renders as a generic file card.
- Note embeds nest at most **5** levels; the 6th is rendered as a generic file card. [L][S]

### 2.4 Block identifiers

- Syntax: `^` followed by one or more of `A-Z a-z 0-9 -`. Underscore is not allowed. [S][L]
- **Inline form**: at the very end of a block's text, preceded by whitespace: `Some text. ^para-a`.
  `text^id` and `text ^id.` are literal text. [L]
- **Standalone form**: a paragraph consisting only of `^id`, separated by a blank line, attaches the id
  to the block **before** it. This is how block quotes, callouts, tables and code get ids. If that
  block already had an id, the standalone one replaces it. [L]
- In a list, an id at the end of an item's first paragraph belongs to that **list item**. [L]
- An id at the end of a table cell or of a paragraph inside a block quote becomes the id of the whole
  top-level table / block quote. [L]
- The `^id` text is removed from rendered output; the whitespace before it remains. [L]
- Lookup is case-insensitive: `blocks` is keyed by the lower-cased id, the entry keeps the original. [S][L]

### 2.5 Callouts

A block quote is a callout when its **first line** is `[!type]`, optionally followed immediately by `+`
or `-`, then either end of line or whitespace and a title. [L]

| Input (after `> `) | Result |
|---|---|
| `[!note]` | type `note`, title `Note` |
| `[!NOTE]`, `[! note ]` | type `note` (trimmed, lower-cased) |
| `[!my type]` | type `my-type` (spaces become hyphens), default title `My type` |
| `[!tip] Custom **title**` | title is inline Markdown |
| `[!faq]- Title` | foldable, collapsed |
| `[!warning]+ Title` | foldable, expanded |
| `[!INFO\|wide extra] T` | type `info`, metadata `wide extra` |
| `[!note]no space` / `[!note]-title` | **not** a callout (plain block quote) |
| second line of a quote | not a callout |

- Default title = the type with its first letter upper-cased and hyphens turned into spaces
  (`unknown-x` -> `Unknown x`, `tldr` -> `Tldr`). [L]
- The body is optional. Callouts nest with `> >`. [L]
- `>[!note]` without the space after `>` works. [L]

Built-in types. An unlisted type uses the default row. Icon ids are the values of `--callout-icon`;
colours are the variables that `--callout-color` points to. [S][L]

| `data-callout` values | `--callout-icon` | `--callout-color` |
|---|---|---|
| (default), `note` | `lucide-pencil` | `--callout-default` -> `--color-blue` |
| `abstract`, `summary`, `tldr` | `lucide-clipboard-list` | `--callout-summary` -> `--color-cyan` |
| `info` | `lucide-info` | `--callout-info` -> `--color-blue` |
| `todo` | `lucide-check-circle-2` | `--callout-todo` -> `--color-blue` |
| `important` | `lucide-flame` | `--callout-important` -> `--color-cyan` |
| `tip`, `hint` | `lucide-flame` | `--callout-tip` -> `--color-cyan` |
| `success`, `check`, `done` | `lucide-check` | `--callout-success` -> `--color-green` |
| `question`, `help`, `faq` | `help-circle` | `--callout-question` -> `--color-orange` |
| `warning`, `caution`, `attention` | `lucide-alert-triangle` | `--callout-warning` -> `--color-orange` |
| `failure`, `fail`, `missing` | `lucide-x` | `--callout-fail` -> `--color-red` |
| `danger`, `error` | `lucide-zap` | `--callout-error` -> `--color-red` |
| `bug` | `lucide-bug` | `--callout-bug` -> `--color-red` |
| `example` | `lucide-list` | `--callout-example` -> `--color-purple` |
| `quote`, `cite` | `quote-glyph` | `--callout-quote` (a fixed grey) |

Other callout variables themes set: `--callout-border-width`, `--callout-border-opacity`,
`--callout-padding`, `--callout-radius`, `--callout-blend-mode`, `--callout-title-color`,
`--callout-title-padding`, `--callout-title-size`, `--callout-title-weight`,
`--callout-content-padding`, `--callout-content-background`. [S]

In 1.15.1 `--callout-color` resolves to a **colour value** (computed `#rrggbb`; the stylesheet feeds
it to `color-mix`). [S][L] Older releases are believed to have used an `R, G, B` triplet here, and
themes may still assign one. [I] See open points.

The icon is chosen at post-processing time: attribute `data-callout-icon` on the callout if present,
else the computed `--callout-icon`, which may be an icon id or a quoted inline SVG string. [S]

### 2.6 Tags

- `#` followed by one or more characters, none of which is: whitespace, any of
  ``' ! " # $ % & ( ) * + , . : ; < = > ? @ ^ ` { | } ~ [ ] \``, or a character in U+2000-U+206F or
  U+2E00-U+2E7F. Letters, digits, `_`, `-`, `/`, emoji and all other scripts are allowed. [S][L]
- A tag made only of digits (`#2026`) is rejected; `#y2026`, `#1a` are tags. [S][L]
- Nested tags use `/`. `#a//b` and a trailing slash `#trail/` are stored verbatim in the file cache;
  the vault-wide tag list strips a trailing slash and also counts every ancestor (`#beta/gamma/delta`
  adds `#beta/gamma` and `#beta`). [L]
- **Position rule** [L]: the `#` must be at the start of an inline run or preceded by whitespace.
  `word#x`, `"#x"`, `(#x)`, `-#x`, `text,#x` are not tags. A tag is recognised directly after another
  inline token: `#a#b` is two tags, and `[#x]`, `*#x*`, `==#x==` contain a tag.
- `#Heading` at line start without a space is a tag, not a heading. `##x` is neither. [L]
- Recognised in: paragraphs, headings, lists, block quotes/callouts, table cells, inline HTML, and
  inside `%% %%` comments (indexed in the cache even though not rendered). [L]
- Not recognised in: inline code, code blocks, math, block-level HTML, URLs, link targets, escaped
  `\#x`, frontmatter text (frontmatter tags live in `frontmatter.tags`, section 2.7). [L]
- Tag comparison is case-insensitive; the first-seen / most frequent spelling is displayed. [S]

### 2.7 Properties (frontmatter)

- The file must start (offset 0) with a line `---`; the block ends at the next line `---`. A `---` that
  is not on the first line is a thematic break (and can turn the line above it into a setext heading). [L]
- The YAML must parse to a mapping. Then `cache.frontmatter` is that mapping as plain JSON values:
  strings, numbers (`007` -> `7`), booleans, `null` for empty values, arrays, nested objects. Dates and
  date-times stay **strings**. [L]
- If the YAML is invalid, empty, or not a mapping (e.g. a top-level list): the `yaml` section still
  exists, but `frontmatter`, `frontmatterPosition` and `frontmatterLinks` are all absent. [L]
- Reserved keys (key matching is case-insensitive) [L]:
  - `tags`: list of strings, or a single string. Each entry may carry a leading `#`; entries that
    contain a space or comma are dropped; a single string is one tag, never split
    (`tags: a, b` yields no tags). Purely numeric entries are accepted here.
  - `aliases`: list of strings or a single string (never split on commas). Non-strings and empty
    strings are dropped.
  - `cssclasses`: list of strings or a single string (`cssclasses: single-class` works). Entries
    containing a space are ignored. Each class is added to the reading view's root element (section 4.1).
  - The singular legacy keys `tag`, `alias`, `cssclass` are **not** honoured in 1.15.1.
- Links inside property values: a string value that is exactly `[[...]]`, or exactly a Markdown link
  `[text](internal-url)`, is recorded in `frontmatterLinks` with `key` set to the property path
  (array indices joined with `.`, e.g. `links.0`). They count towards resolved/unresolved links. [L][S]
- Property *types* as exposed in the DOM (`data-property-type`), observed in a vault without
  `types.json` [L]: string -> `text`; list -> `multitext`; number -> `number`; boolean -> `checkbox`;
  `YYYY-MM-DD` -> `date`; `aliases` -> `aliases`; `tags` -> `tags`; nested object -> `unknown`.
  A `YYYY-MM-DDTHH:mm:ss` value showed as `text`, so a `datetime` type was **not** observed by
  inference. Type assignment is covered by the vault-format document.

### 2.8 Comments

- Inline: `%%text%%` on one line is removed from output. An unmatched `%%` is literal. [L]
- Block: a `%%` ... `%%` span that starts a block is one top-level block of type `comment`, may contain
  blank lines, and renders as an empty wrapper div. If the closing `%%` is missing, everything to the
  end of the file is the comment. A `%%text%%` alone on a line is an (empty) paragraph, not a comment block. [L]
- Links and tags inside comments are still indexed by the metadata cache. [L]
- HTML comments `<!-- -->` are removed by the sanitiser. [L]

### 2.9 Inline formatting

- `==text==` -> `<mark>`. The opening `==` must not be followed by whitespace and must not be `====`;
  the closing `==` must not be preceded by whitespace. Content is inline Markdown. [S][L]
- A highlight whose first character is one of the coloured circle/square emoji sets
  `data-highlight` to `red`, `orange`, `yellow`, `green`, `blue` or `purple` and drops the emoji;
  otherwise `data-highlight=""`. [S][L]
- `~~text~~` -> `<del>`. A single `~` is literal. [L]
- `**bold**`, `__bold__`, `*em*`, `_em_`, `` `code` `` per CommonMark. [L]
- Backslash escapes work for `\[`, `\#`, `\==`, `\%%`, `\$`, `\^[`. [L]

### 2.10 Footnotes

- Reference `[^id]`, definition `[^id]: text` (continuation lines indented four spaces; several
  paragraphs allowed), inline footnote `^[text]`. [L]
- Footnotes are numbered in order of first reference. A reference without a definition renders as
  the bare id text. A definition without a reference is not rendered. A duplicate definition: the
  last one wins. [L]
- A second reference to the same footnote is labelled `[1-1]`, a third `[1-2]`; the definition gets one back-reference anchor per reference. [L]

### 2.11 Lists and tasks

- Bullets `-`, `*`, `+`; ordered `1.` and `1)`. Changing the marker character or the delimiter starts a
  new list (a new top-level block). [L]
- Task: a list item (bulleted or ordered) whose text starts with `[c] ` where `c` is exactly one
  character, followed by a space and some text. `- []`, `- [xx] t`, `- [ ]` with no text, and
  `-[ ] t` are not tasks. [L]
- `c` is kept verbatim (`data-task`, `ListItemCache.task`). A space means unchecked; **any** other
  character means checked. Clicking a checkbox rewrites the source: space -> `x`, anything else -> space. [L][S]
- Nesting follows CommonMark indentation; tabs work. [L]

### 2.12 Tables

GFM tables; the leading and trailing pipes are optional. Alignment row `:--`, `:-:`, `--:` becomes an
`align` attribute on each cell. Short rows are padded with empty cells, long rows are truncated. `\|`
is needed for a pipe inside a cell, including inside wikilinks. [L]

### 2.13 Math

- Inline `$...$`: the opening `$` must not be followed by a space or tab; the closing `$` must not be
  preceded by a space or tab and must not be followed by a digit (so `$5 and $10` is text). `\$` is a
  literal dollar. [S][L]
- Block: `$$` ... `$$` as its own block. `$$...$$` inside a paragraph is rendered inline in the
  paragraph but with the block class. [L]
- Rendered with MathJax (CommonHTML output). [L]

### 2.14 Code blocks

- Fenced with three or more backticks or tildes, or indented four spaces. The language is the first
  word of the info string, **lower-cased**; the rest of the info string is ignored. [L]
- Built-in special languages [L][S]:
  - `mermaid`: diagram; the `<pre>` is replaced.
  - `query`: embedded search results. Only in the reading view and Live Preview; **not** rendered by
    `MarkdownRenderer.render()`.
  - `base`: Bases view (registered through the same code-block-processor registry plugins use; out of
    scope for v2).
  - `math` is not special.
- `dataview`, `tasks`, `kanban` etc. are registered by plugins (section 5.3).
- Everything with a language class is passed through Prism for highlighting. [S][L]

### 2.15 HTML and sanitisation

- Block HTML and inline HTML pass through. Markdown is parsed inside inline HTML and inside block HTML
  only where a blank line separates it from the tag (CommonMark rule). [L]
- All output is sanitised with DOMPurify before insertion. Configuration [S], effects [L]:
  - unknown URL protocols are allowed (so `obsidian://` and `file://` links survive);
  - `<style>` is forbidden; `<iframe>` is allowed; additionally allowed attributes:
    `frameborder`, `allowfullscreen`, `allow`, `sandbox`, `data-tooltip-position`;
  - library defaults remove `<script>`, `on*` attributes, `javascript:` URLs, `<object>`, `<embed>`,
    `<link>`, `<base>`, `<meta>`. `class`, `id`, `style`, `data-*`, `<form>`, `<input>`, `<svg>`,
    `<details>`, `<video>`, `<audio>` survive.
  - every `<a>` gets `target="_blank"` (overriding any existing value) and, unless it already has
    one, `rel="noopener nofollow"`;
  - every `<iframe>` without `sandbox` gets
    `sandbox="allow-forms allow-presentation allow-same-origin allow-scripts allow-modals"`; a given
    `sandbox` is filtered to the tokens `allow-forms allow-modals allow-popups allow-presentation
    allow-same-origin allow-scripts`, and a given `allow` to `encrypted-media fullscreen gamepad hid
    idle-detection oversized-images picture-in-picture sync-xhr`.
- Relative `src` on raw `<img>`, `<audio>`, `<video>`, `<source>` is resolved against the vault like a
  link and replaced with a resource URL. [S][L]

### 2.16 Line breaks

- Default (`strictLineBreaks: false`): a single newline inside a paragraph becomes `<br>` followed by
  a newline text node. [L]
- `strictLineBreaks: true`: a single newline stays a newline text node (renders as a space); two
  trailing spaces or a trailing backslash still give `<br>`. [L]
- Changing the option re-renders open reading views. [S]

### 2.17 Headings and folding

- ATX `#`..`######` followed by a space (closing hashes stripped), and setext (`===` / `---`).
  Seven hashes are a paragraph. An empty `# ` is a heading with empty text. [L]
- Folding a heading hides every following top-level block until the next heading of the same or a
  higher level. Folding a list item hides its nested lists. Details in section 4.14. [L][S]
- Heading matching for links (`resolveSubpath`) is case-insensitive and ignores punctuation that
  cannot appear in a link: both sides are compared after stripping. `[[Note#Deeper]]` matches a
  heading at any depth; `[[Note#A#B]]` matches `B` only when it lies under `A` (otherwise no match). [L]

## 3. Rendering pipeline

Reading view, per note [S], confirmed step by step [L]:

1. **Parse** the whole text into an mdast-style tree. For texts of 32 KiB or more this happens in a
   web worker; smaller texts are parsed synchronously. Input: text plus the line-break option.
2. **Sections.** Each top-level node becomes a section `{html, start, end, level}`:
   `html` is that node alone serialised to an HTML string (link-reference definitions and footnotes
   from the whole document are in scope), `start`/`end` are `Loc`s, `level` is the heading depth for
   headings and `7` for everything else.
   - While serialising, every list item, task checkbox and code block gets
     `data-line = (its line) - (section start line)`.
   - If the document has at least one rendered footnote, two synthetic sections are appended: a
     newline text node and the `section.footnotes` element.
   - Sections whose HTML string is unchanged from the previous parse are reused as-is (no
     re-render, no second post-processor call).
3. A header section (`div.mod-header.mod-ui`) is prepended and a footer section
   (`div.mod-footer.mod-ui`) appended. They have level 0 and no source lines.
4. **Render loop** (animation frame; re-queued while work remains). For each section not yet rendered:
   1. sanitise the HTML string and append the result to a fresh `div`;
   2. if the first child is an element, add class `el-<tagname>` to the div;
   3. "recyclers" swap in already-rendered mermaid / highlighted code / math / embed / image nodes
      from the previous render of the same content (an optimisation; optional);
   4. add heading and list collapse indicators, and list bullets (section 4);
   5. replace `query` code blocks with search results (this is outside the chain), then run the
      **post-processor chain** (section 5) on the div;
   6. load embeds found in the div (`.internal-embed:not(.is-loaded)`);
   7. mark unresolved internal links (`is-unresolved`).
   The loop yields after at least 10 sections once 5 ms have passed. Sections whose post-processors
   returned promises are re-measured when the promises settle.
5. **Virtual display.** Section heights are measured (up to 100 new sections per pass); only sections
   intersecting `[scrollTop - extra, scrollBottom + extra]` stay attached, where
   `extra = max(viewport height, 500px)`. (HakDoc keeps more on purpose: three viewports, at least
   2000px, because with one viewport a hard fling on a phone outruns the attaching and shows an empty
   screen.) The pusher element's `margin-bottom` stands in for detached
   sections above, the sizer's `min-height` for the total. Sections containing the current text
   selection stay attached.

Observed on a 400-paragraph note [L]: 411 sections, all rendered and post-processed within about
210 ms of opening; 37 attached at the top, 55 around the middle after scrolling; scrolling triggered
no further post-processor calls.

Rendering is driven by animation frames and is skipped while the preview element has no layout box
(zero width or not displayed). While the window is hidden nothing is rendered and no post-processor
runs; work resumes when the element is inserted, resized or shown again. [L][S]

Consequences implementers must preserve:

- A post-processor sees each top-level block exactly once per content version, on a **detached** div.
- A plugin that queries `document` for its own output will miss detached sections; plugins use the
  `el` they are given.
- Text search / "find in page" cannot rely on DOM presence.

## 4. Reading-view DOM contract

Notation: `tag.class[attr=value]`, indentation = child. `{svg:name}` stands for an inline SVG icon
with class `svg-icon` plus the icon's class name (icons themselves are not reproduced here).
Attributes written in this section are present exactly as shown unless marked optional with `?`.
All structures are [L] unless noted.

### 4.1 View skeleton

```
div.workspace-leaf-content[data-type="markdown"][data-mode="preview"]
  div.view-content
    div.markdown-source-view ...                      (the editor; hidden in reading mode)
    div.markdown-reading-view
      div.markdown-preview-view.markdown-rendered.node-insert-event[tabindex="-1"]
        div.markdown-preview-sizer.markdown-preview-section     (style: padding-bottom, min-height)
          div.markdown-preview-pusher                 (1px x 0.1px; margin-bottom = hidden height above)
          div.mod-header.mod-ui
            div.inline-title[contenteditable]         (the file name)
            div.metadata-container[data-property-count=N]
          div.el-...                                  (one per section, in document order)
          div.mod-footer.mod-ui
            div.embedded-backlinks
```

Classes toggled on `div.markdown-preview-view` [S][L]:

| Class | Condition (`app.json` key) |
|---|---|
| `is-readable-line-width` | `readableLineLength` |
| `allow-fold-headings` | `foldHeading` |
| `allow-fold-lists` | `foldIndent` |
| `show-indentation-guide` | `showIndentGuide` |
| `show-properties` | `propertiesInDocument` is not `"hidden"` |
| `rtl` | `rightToLeft` |
| each `cssclasses` entry | from frontmatter; removed/re-added on every parse |

### 4.2 Section wrappers

One `div` per top-level block; class `el-` + lower-cased tag name of its first child element:

| Block | Wrapper | First child |
|---|---|---|
| paragraph | `div.el-p` | `p` |
| heading | `div.el-h1` ... `div.el-h6` | `h1`..`h6` |
| bullet list / ordered list | `div.el-ul` / `div.el-ol` | `ul` / `ol` |
| block quote | `div.el-blockquote` | `blockquote` |
| callout, math block, raw `<div>` | `div.el-div` | `div` |
| code block (also after a processor replaced the `pre`) | `div.el-pre` | `pre` or the replacement |
| table | `div.el-table` | `table` |
| thematic break | `div.el-hr` | `hr` |
| frontmatter | `div.el-pre.mod-frontmatter.mod-ui` | `pre.frontmatter` |
| footnotes | `div.el-section` | `section.footnotes` |
| other raw HTML | `div.el-<tag>` (`el-iframe`, `el-details`, `el-img`, `el-br`, `el-center`, ...) | that tag |
| comment, link definition, footnote definition, HTML that sanitises to nothing | `div` with **no class**, empty | - |

The wrapper has no attributes other than `class` (plus `dir`/`style` on tables, 4.10).
No source-position attribute is emitted anywhere: there is no `data-sourcepos` and no line number on
the wrapper. The only line information in the DOM is `data-line` on `li`, task checkboxes and `code`
(relative to the section's first line). Use `ctx.getSectionInfo(el)` (section 5.2) for absolute lines.

`dir="auto"` is added by a built-in post-processor to `p`, headings, `li`, `blockquote`,
`.callout-title` and table cells (those block-level text containers); nested `p` inside a `blockquote`
or footnote `li` does not get its own. [L]

### 4.3 Headings

```
div.el-h2
  h2[data-heading="<raw source text of the heading>"][dir="auto"]
    span.heading-collapse-indicator.collapse-indicator.collapse-icon   {svg:right-triangle}
    ...inline content
```

- `data-heading` is the heading's source text with Markdown intact (e.g.
  ``Second *styled* `code` [[Target Note|link]] heading``).
- No `id` attribute is emitted.
- The collapse indicator is the heading's first child and is added before post-processors run. It is
  absent in `MarkdownRenderer.render()` output.

### 4.4 Internal links

```
a.internal-link[data-href="<link>"][href="<link>"][target="_blank"][rel="noopener nofollow"]
```

- `href` and `data-href` are identical: the link text including subpath, **not** URL-encoded
  (`Target Note#Second Section`, `#^here`, `folder/Deep Note`).
- With an explicit alias the anchor additionally has `aria-label="<link>"` and
  `data-tooltip-position="top"`.
- From a Markdown link, attribute order is `href, data-href, class` and a link title becomes `title`.
- `is-unresolved` is added when the file part does not resolve (subpath is not checked:
  `[[Target Note#Nope]]` is *not* unresolved). It is applied after post-processing and re-evaluated
  (debounced 500 ms) whenever the vault or metadata cache changes. Not applied by
  `MarkdownRenderer.render()`.
- Click/aux-click, drag, context menu and mouse-over on `a.internal-link` are handled by delegation
  on the sizer and lead to opening `href` relative to the note's path, or the hover preview. [S]

### 4.5 External links, tags

```
a.external-link[href="<url>"][rel="noopener nofollow"][target="_blank"]
a.tag[href="#tag"][target="_blank"][rel="noopener nofollow"]        text: "#tag"
```

- When the link text differs from the URL, the anchor also has `aria-label="<url>"` and
  `data-tooltip-position="top"`.
- Clicking `a.tag` opens search for the tag. [S]

### 4.6 Embeds

The parser emits `span.internal-embed[src="<link>"][alt="<alt>"][width?][height?]` containing the
display text. The embed loader then empties it, adds `is-loaded` plus type classes, and fills it:

```
note            span.internal-embed.markdown-embed.inline-embed.is-loaded[src][alt]
                  div.embed-title.markdown-embed-title        (file name; empty for heading/block embeds)
                  div.markdown-embed-content.node-insert-event
                    div.markdown-preview-view.markdown-rendered...   (a nested reading view, 4.1 minus leaf chrome)
                  div.markdown-embed-content[style="display:none"]   (inline editor slot)
                  div.markdown-embed-link[aria-label="Open link"]    {svg:lucide-maximize-2}
heading embed   same, plus [data-type="heading"] on the span
block embed     same, plus [data-type="block"] on the span
image           span.internal-embed.media-embed.image-embed.is-loaded[src][alt][width?][height?]
                  img[alt][width?][height?][src="<resource url>"]
audio           span.internal-embed.media-embed.audio-embed.is-loaded
                  audio[controls][controlslist="nodownload"][src]
video           span.internal-embed.media-embed.video-embed.is-loaded
                  video[controls][preload="metadata"][src]
pdf             span.internal-embed.pdf-embed.is-loaded[style="height:..."]
                  div.pdf-toolbar , div.pdf-container
canvas          span.internal-embed.canvas-embed.inline-embed.is-loaded
other file      span.internal-embed.file-embed.mod-generic.is-loaded
                  div.file-embed-title > span.file-embed-icon + file name
missing note    span.internal-embed.file-embed.mod-empty.is-loaded          text: "... is not created yet. Click to create."
missing file    span.internal-embed.file-embed.mod-empty-attachment.is-loaded   text: "... could not be found."
```

- The span stays inside its `<p>` (so block content sits inside a paragraph).
- Inside a note embed, the nested view contains its own sizer, header (inline title showing the
  heading text for heading embeds, with `data-level`) and per-section wrappers. When the embed is
  produced through `MarkdownRenderer.render()` instead, the nested `div.markdown-preview-view` holds
  the rendered blocks directly, without sizer or wrappers.
- External image: `img[src][alt][width?][height?][referrerpolicy="no-referrer"]` with no wrapper span.
- Embeds are loaded **after** all post-processors ran for the section.

### 4.7 Callouts

```
div.el-div
  div.callout[data-callout="<type>"][data-callout-fold="" | "+" | "-"][data-callout-metadata="<text>"]
    div.callout-title[dir="auto"]
      div.callout-icon            {svg:<icon>}
      div.callout-title-inner     ...inline content
      div.callout-fold            {svg:lucide-chevron-down}      (only when foldable)
    div.callout-content           ...block content                (absent when the callout has no body)
```

- Foldable callouts get class `is-collapsible`; collapsed ones also `is-collapsed` on the callout
  **and** on `.callout-fold`, and `style="display:none"` on `.callout-content`. Clicking the title
  toggles (animated). [L][S]
- A nested callout is a `div.callout` directly inside the parent's `.callout-content` (no wrapper).
- Before post-processing `.callout-icon` is empty; the icon SVG is inserted by a built-in
  post-processor. [L]

### 4.8 Code blocks

```
div.el-pre
  pre.language-<lang>                     (class added by the highlighter; absent without a language)
    code.language-<lang>.is-loaded[data-line="0"]      (token spans: span.token.<type>...)
    button.copy-code-button               {svg:lucide-copy}
```

- No language: `pre > code[data-line="0"]` without classes.
- The code text ends with a newline. `data-line` is the fence line relative to the section start.
- An unknown language still gets `language-x` and `is-loaded`, with no token spans.
- `mermaid`: the `pre` is replaced by `div.mermaid` containing the diagram SVG; wrapper stays `el-pre`.
- `query`: the `pre` is replaced by `div.internal-query` (header + `div.search-result-container`).
- Plugin processor for `lang`: the `pre` is replaced by `div.block-language-<lang>` (section 5.3).

### 4.9 Lists and tasks

```
div.el-ul
  ul.has-list-bullet                      (ul.contains-task-list.has-list-bullet when it has tasks)
    li[data-line="<n>"][dir="auto"]
      span.list-bullet
      span.list-collapse-indicator.collapse-indicator.collapse-icon  {svg:right-triangle}   (only if it has a nested list)
      ...text
      ul.has-list-bullet ...
    li.task-list-item[data-task="<c>"][data-line="<n>"][dir="auto"]         (+ .is-checked when c is not a space)
      span.list-bullet
      input.task-list-item-checkbox[type="checkbox"][data-line="<n>"]       (+ [checked])
      ...text
```

- `data-task` is the status character; for an unchecked task it is the empty string.
- `data-line` is relative to the section's first line (first item of a list is `0`).
- Ordered lists: `ol[start?]` (also `contains-task-list` if applicable); items have no `span.list-bullet`
  and `ol` has no `has-list-bullet`.
- `span.list-bullet` is the `li`'s first child, added to every `ul > li` before post-processors run.
- A "loose" list wraps item text in `<p>`; the checkbox is then inside the `p`.
- Collapsed item: `li.is-collapsed` and the indicator gets `is-collapsed`.

### 4.10 Tables

```
div.el-table[dir="ltr"][style="overflow-x: auto;"]
  table
    thead > tr > th[align?][dir]
    tbody > tr > td[align?][dir]
```

`dir` on each cell is detected from its text (`ltr` for Latin text, `auto` when undetermined, e.g. a
cell holding only an embed or math); the wrapper takes the first cell's direction. [L]

### 4.11 Footnotes

```
reference    sup.footnote-ref[data-footnote-id="fnref-<n>-<docId>"][id="fnref-<n>-<docId>"]
               a.footnote-link[href="#fn-<n>-<docId>"][data-footref="<id>"]        text: "[<n>]"
repeat ref   ids "fnref-<n>-<k>-<docId>", text "[<n>-<k>]"   (k = 1, 2, ...)
section      div.el-section
               section.footnotes
                 hr
                 ol
                   li[data-footnote-id="fn-<n>-<docId>"][id="fn-<n>-<docId>"][dir="auto"]
                     p ... a.footnote-backref.footnote-link[href="#fnref-<n>-<docId>"]    text: "↩︎"
```

- `<n>` is the 1-based footnote number, `<docId>` the 16-hex-digit id of this rendering (section 5.2).
  The parser emits the ids without the suffix; a built-in post-processor appends `-<docId>` to
  `data-footnote-id`, `id` and footnote hrefs.
- `data-footref` is the source id; for inline footnotes it is `[inline<i>` (i = 0-based footnote index).
- One back-reference anchor per reference. Inline-footnote content sits directly in the `li` (no `p`).
- The `li` also carries a meaningless negative `data-line`; do not rely on it.

### 4.12 Math

```
inline   span.math.math-inline.is-loaded > mjx-container.MathJax[jax="CHTML"]
block    div.el-div > div.math.math-block.is-loaded > mjx-container.MathJax[jax="CHTML"][display="true"]
```

Before typesetting, the element contains the TeX source as text and lacks `is-loaded`.

### 4.13 Frontmatter and properties

```
div.el-pre.mod-frontmatter.mod-ui
  pre.frontmatter.language-yaml[style="display: none;"]
    code.language-yaml.is-loaded          (highlighted YAML without the --- fences)
    button.copy-code-button
```

The visible properties editor is in the header section:

```
div.mod-header.mod-ui
  div.inline-title
  div.metadata-container[tabindex="-1"][data-property-count="<n>"]      (+ .mod-error for invalid YAML, .is-collapsed)
    div.metadata-error-container
    div.metadata-properties-heading > div.collapse-indicator + div.metadata-properties-title
    div.metadata-content
      div.metadata-properties
        div.metadata-property[data-property-key="<key>"]
          div.metadata-property-key > span.metadata-property-icon + input.metadata-property-key-input
          div.metadata-property-value[data-property-type="<type>"]
      div.metadata-add-button
```

### 4.14 Inline elements, breaks, folding

- Highlight: `mark[data-highlight="<colour or empty>"]`. Strikethrough: `del`. Bold/italic:
  `strong`/`em`. Inline code: `code`.
- Line break: `<br>` followed by a newline text node.
- Thematic break: `div.el-hr > hr`. Block quote: `div.el-blockquote > blockquote[dir="auto"] > p`.
- Folded heading: the **wrapper** gets `is-collapsed` (`div.el-h1.is-collapsed`) and so does the
  indicator span; following sections with a greater level are detached until the next section whose
  level is less than or equal to the folded one. [L][S]
- Fold state is reported as `{folds: [{from, to}], lines}` in 0-based source lines. [L]

## 5. Post-processors

### 5.1 Order

`registerMarkdownPostProcessor(fn, sortOrder?)` stores `sortOrder` on the function and inserts it into
one global list kept stably sorted by `sortOrder || 0`. Among equal values, registration order holds. [S][L]

Built-in processors, in order, all with sort order 0 except the last [S]; their effects were observed [L]:

| # | Effect |
|---|---|
| 1 | hides `.frontmatter`, adds `mod-frontmatter mod-ui` to its parent |
| 2 | appends `-<docId>` to footnote ids and hrefs |
| 3 | renders `code.language-mermaid` |
| 4 | adds `button.copy-code-button` to every `pre > code` |
| 5 | typesets `.math:not(.is-loaded)` |
| 6 | images: turns YouTube/tweet URLs into iframes, sets `referrerpolicy`, waits for load |
| 7 | callouts: fold behaviour and icon |
| 8 | tables: `overflow-x` on the wrapper and `dir` on cells |
| 9 | `dir="auto"` on text blocks |
| 10 | resolves relative `src` of raw media elements to resource URLs |
| 11 | (`base` code block, registered like a plugin processor) |
| 12, sortOrder **100** | syntax highlighting of `code[class*="language-"]:not(.is-loaded)` |

Therefore:

- A plugin processor with a **negative** sort order runs before all built-ins.
- With sort order 0 or undefined it runs after built-ins 1-11 and before highlighting.
- With sort order 100 it runs after highlighting (it was registered later than the built-in 100).
- Highlighting and math typesetting are synchronous once their libraries are loaded (observed: token
  spans present for a processor at sort order 100); on first use they complete asynchronously.

What a processor sees, by sort order, for a section in the reading view [L]:

| State | sortOrder -100 | 0 / undefined | >= 100 |
|---|---|---|---|
| wrapper has its `el-*` class | yes | yes | yes |
| heading collapse indicator, `span.list-bullet` | yes | yes | yes |
| `target`/`rel` on anchors | yes | yes | yes |
| frontmatter hidden, `mod-frontmatter` class | no | yes | yes |
| `copy-code-button`, callout icon, `dir` attributes | no | yes | yes |
| Prism tokens / `is-loaded` on code | no | no | yes |
| `.internal-embed.is-loaded` (embed content) | no | no | no |
| `is-unresolved` on links | no | no | no |
| `el.isConnected` | no | no | no |

### 5.2 MarkdownPostProcessorContext

The object passed as the second argument is a plain object, shared by all processors of that call. [L][S]

| Key | Reading view | `MarkdownRenderer.render` |
|---|---|---|
| `docId` | 16 hex digits, constant for the view instance | 16 random hex digits per call |
| `sourcePath` | path of the note | the `sourcePath` argument |
| `frontmatter` | parsed frontmatter object, or `null`/`undefined` | same |
| `addChild(child)` | adds to the view's render component | adds to the caller's `component` |
| `getSectionInfo(el)` | `{text, lineStart, lineEnd}` or `null` | always `null` |
| `el` | the section wrapper (same as the first argument) | the container element |
| `containerEl` | the sizer element | the container element |
| `promises` | array; returned promises are pushed here | same |
| `replace(text, flag)` | replaces the section's source range and saves | no-op |
| `displayMode` | absent | `true` |
| `replaceCode(text)` | added during a code-block processor call (5.3) | same |

- `getSectionInfo(el)`: `el` may be the wrapper or any descendant. `text` is the full note text,
  `lineStart`/`lineEnd` are the 0-based first and last source line of the section, inclusive. For a
  fenced block both fence lines are included (fence at line 12, closing at 15 -> `12, 15`).
  Returns `null` when `el` is not inside a section of that view. [L][S]
- A processor may return a promise; the section is re-measured when it settles and "render complete"
  waits for it. [S]
- Only `docId`, `sourcePath`, `frontmatter`, `addChild`, `getSectionInfo` are public API; plugins in the
  wild also read `el` and `containerEl`.
- In the reading view all processors of one view share `docId` (it equals the view's own id); Live
  Preview widgets use a different id and also set `displayMode`. [L]

Lifecycle of `ctx.addChild(child)` (a `MarkdownRenderChild` with a `containerEl`) [L], mechanism [S]:

- The child is added to the view's component and **loaded immediately** (`onload` runs inside
  `addChild`), including for sections that are never attached to the DOM.
- Scrolling a section out of the virtual window does **not** unload its children.
- When a render pass completes, every child whose `containerEl` is no longer inside one of the
  view's current sections is removed and unloaded. So after an edit, the changed section's new child
  loads first and the old one unloads afterwards; unchanged sections keep their children.
- Opening another file in the same view, or closing it, unloads all children.
- "Inside one of the view's sections" is decided by walking up from `containerEl`: reaching the
  view's root, or a detached ancestor that is one of its section wrappers, counts; hitting a nested
  `.markdown-preview-view` (an embed) first does not, because that embed owns its own children.
- Class chain of the reading view object: `MarkdownPreviewView` > `MarkdownRenderer` >
  `MarkdownRenderChild` > `Component`. [L]

### 5.3 Code block processors

`registerMarkdownCodeBlockProcessor(lang, handler, sortOrder?)` [S][L]:

- Registering the same language twice **throws** (`Code block postprocessor for language <lang> is
  already registered`). Unloading the plugin unregisters.
- It installs an ordinary post-processor (default sort order 0, i.e. after built-in 1-11) that, for
  every `code.language-<lang>` in the element:
  1. reads the code text and strips the single trailing newline (`"line one\nline two"`);
  2. creates `div.block-language-<lang>`;
  3. **replaces the code's parent `pre`** with that div (the copy button added by built-in 4 goes
     with the `pre`);
  4. calls `handler(source, div, ctx)`; a returned promise is pushed to `ctx.promises`.
- At call time the div is empty and attached to the (detached) wrapper: `div.el-pre > div.block-language-<lang>`.
- `ctx.getSectionInfo(div)` works and includes the fence lines.
- `ctx.replaceCode(newSource)` rewrites the block's content in the note.
- Later processors see the div, not the `pre`; the highlighter no longer finds the code.
- The same processors also run in Live Preview for each rendered code block and callout widget; there
  `el`'s parent is `div.cm-preview-code-block.cm-embed-block.markdown-rendered.cm-lang-<lang>` and
  `getSectionInfo` returned the block's lines for code blocks and `null` for the callout widget. [L]

### 5.4 MarkdownRenderer.render(app, markdown, el, sourcePath, component)

Guarantees [S][L]:

1. Returns `Promise<void>`. By the time the call returns (before awaiting), the sanitised DOM has been
   **appended** to `el` (existing children are kept) and every post-processor has been called once.
2. The promise resolves when all processor promises and all embed loads have settled.
3. Output is the bare block elements as direct children of `el`: no `el-*` wrappers, no collapse
   indicators, no `span.list-bullet` / `has-list-bullet`, no `data-line` attributes.
4. Post-processors receive `(el, ctx)` with the **container** as `el`, so a processor must use
   `querySelectorAll` rather than assume one block per call.
5. Frontmatter is parsed and passed as `ctx.frontmatter`; `pre.frontmatter` is emitted hidden and the
   classes `mod-frontmatter mod-ui` end up on the **caller's element**.
6. Embeds are loaded (as children of `component`) when both `app` and `component` are given.
7. Internal links are not marked `is-unresolved`; `query` blocks stay plain code blocks; task
   checkboxes are inert (no click handling, no `data-line`).
8. Omitting `component` logs a one-time console error naming the plugin; rendering still happens.
9. The deprecated `MarkdownRenderer.renderMarkdown(markdown, el, sourcePath, component)` is the same
   call without `app`, hence without embed loading.
10. The caller is expected to give `el` the class `markdown-rendered` for theme styles to apply. [I]

## 6. CachedMetadata

### 6.1 Loc and Pos

`Pos = {start: Loc, end: Loc}`, `Loc = {line, col, offset}` [L][S]:

- `line`: 0-based line index.
- `col`: 0-based column in **UTF-16 code units** from the start of the line. A tab is 1; an astral
  emoji is 2; a combining mark is 1 (vector V12).
- `offset`: 0-based UTF-16 code-unit index into the decoded file text. (`TFile.stat.size` is bytes and
  will differ for non-ASCII text.)
- `end` is exclusive (points just past the last character). A block's `end` excludes its trailing
  newline.
- With CRLF line endings each `\r` counts in `offset`, and line-end columns exclude it (V13).

### 6.2 Shape

`getFileCache(file)` returns `null` for a file that has not been indexed, `{}` for non-Markdown files,
otherwise an object in which **empty collections are omitted**. [S][L]

```ts
interface CachedMetadata {
  links?: LinkCache[];                 // [[..]] and internal [..](..) in the body
  embeds?: EmbedCache[];               // ![[..]] and internal ![..](..)
  tags?: TagCache[];                   // inline #tags only (not frontmatter tags)
  headings?: HeadingCache[];           // top-level headings only
  sections?: SectionCache[];           // one per top-level block
  listItems?: ListItemCache[];
  blocks?: Record<string, BlockCache>; // key = lower-cased id
  footnotes?: FootnoteCache[];
  footnoteRefs?: FootnoteRefCache[];
  referenceLinks?: ReferenceLinkCache[];
  frontmatter?: Record<string, unknown>;
  frontmatterPosition?: Pos;
  frontmatterLinks?: FrontmatterLinkCache[];   // present (possibly []) whenever frontmatter is
  v: 1;                                        // internal version marker, always present
}
```

Per-entry shapes and rules:

- **LinkCache / EmbedCache** `{position, link, original, displayText}`
  - `position`: the whole construct including brackets (and the `!`).
  - `link`: normalised target with subpath (`Target Note#Second Section`). For Markdown links it is
    the decoded URL (`Target Note.md#Second Section`).
  - `original`: exact source substring.
  - `displayText`: alias if given (untrimmed pipes preserved, size suffix included for embeds:
    `300x200`, `A caption|120`); otherwise the default display text of 2.1. For Markdown links, the
    link text. May be `""`.
  - External links and external images are not recorded. Reference-style links are not recorded.
  - Entries appear in document order.
- **TagCache** `{position, tag}`; `tag` includes the `#` and keeps its case.
- **HeadingCache** `{position, heading, level}`; `heading` is the source text between the markers
  (Markdown intact); `position` covers the whole heading (both lines for setext). Headings nested in
  block quotes, callouts or lists are **not** recorded.
- **SectionCache** `{type, position, id?}`. `type` is the parser's node type verbatim. The closed set
  of block-level types is: `yaml`, `heading`, `paragraph`, `list`, `blockquote`, `callout`, `code`,
  `table`, `html`, `thematicBreak`, `math`, `comment`, `footnoteDefinition`, `definition` (each seen in
  V15 [L]; the set matches the block node types the bundled parser can create [S]); plus the two
  zero-width artefacts `text` and `element` described below. A standalone `^id` line never becomes a
  section. TOML frontmatter (`+++`) is not supported: it parses as paragraphs [L]. `id` is the block id
  when the block has one. Indented and fenced code are both `code`.
- **ListItemCache** `{position, parent, task?, id?}`
  - `position`: starts at the item's marker (after indentation) and ends at the end of the item's own
    content, **excluding nested lists**.
  - `parent`: for a nested item, the 0-based line of its parent item. For a top-level item, the
    **negative** of the 0-based line on which its list starts; a list starting on line 0 uses `-1`.
  - `task`: the status character (`" "`, `"x"`, `"/"`, ...); absent for non-task items.
- **BlockCache** `{position, id}`; `id` keeps the original case. For list items the position is the
  item's; otherwise the section's.
- **FootnoteCache** `{position, id}`: one per definition (`position` = the definition block), and one
  per inline footnote with `id = "[inline" + i` where `i` is the 0-based index of that footnote among
  all rendered footnotes, and `position` = the inline footnote's **inner content**.
- **FootnoteRefCache** `{position, id}`: one per `[^id]` reference that has a definition. References
  without a definition are not recorded.
- **ReferenceLinkCache** `{position, id, link}`: one per `[id]: url` definition; `link` is the raw URL
  (still percent-encoded; angle brackets removed).
- **FrontmatterLinkCache** `{key, link, original, displayText}` (no position).

Quirk to reproduce or knowingly skip: when the note has at least one rendered footnote, `sections`
ends with two zero-width entries, `{type: "text"}` then `{type: "element"}`. Both have `start` = `end`
= `{line: (line of the last non-blank line) + 1, col: 0, offset: (length of the text with trailing
newlines removed)}`; this holds with zero, one or several trailing newlines (V09, V11, V15 and three
extra probes). Plugins iterating `sections` by type ignore them. [L]

`resolvedLinks[sourcePath][destPath] = count` and `unresolvedLinks[sourcePath][linkpath] = count`
count links, embeds and frontmatter links. For unresolved links the key is the link path without
subpath and without a `.md` extension. [L][S]

### 6.3 Link resolution

`getLinkpathDest(linkpath, sourcePath)` returns the ranked candidates; `getFirstLinkpathDest` returns
the first or `null`. Algorithm [S], with every numbered outcome confirmed [L]:

1. Empty linkpath -> the source file itself.
2. Candidates are found by **file name**, case-insensitively: the last path segment as written if it
   contains a dot, otherwise (or if that finds nothing) with `.md` appended. No candidates -> unresolved.
   Hence `[[pixel]]` does not find `pixel.png`, and a frontmatter alias is never a candidate.
3. If the link has no folder part and exactly one file has that name -> that file.
4. `./` and `../` prefixes are resolved against the source file's folder.
5. A candidate whose full vault path equals the link (after step 4, a leading `/` removed) wins
   outright. So `[[Same]]` resolves to a root-level `Same.md` from **any** folder, even when the
   source folder has its own `Same.md`.
6. A link that began with `/` stops here (unresolved if no exact match).
7. Otherwise all candidates whose path ends with the link are ranked in two groups: first those
   whose path starts with the source file's folder path, then the rest; inside each group by
   ascending path length, ties in vault enumeration order.

Observed with `dup/a/Same.md`, `dup/a/deep/Same.md`, `dup/b/Same.md`, `dup/zz/Same.md` [L]:

| Link, source | Ranked result |
|---|---|
| `Same` from a root note | `dup/a/Same.md`, `dup/b/Same.md`, `dup/zz/Same.md`, `dup/a/deep/Same.md` |
| `Same` from `dup/b/src.md` | `dup/b/Same.md` first, then as above |
| `Same` from `dup/a/x.md` | `dup/a/Same.md`, `dup/a/deep/Same.md`, then `dup/b`, `dup/zz` |
| `a/Same` from anywhere | `dup/a/Same.md` (suffix match) |
| `Same` with a root `Same.md` present, any source | `Same.md` |

Also observed [L]: `Target Note`, `target note`, `Target Note.md`, `Deep Note`, `folder/Deep Note`,
`../Target Note` (from `folder/`) and `/Target Note` resolve; `./Target Note` from `folder/` does not.

Generating links (`fileToLinktext`, `generateMarkdownLink`) with default settings uses the shortest
unambiguous form: base name without `.md` for notes, full file name for attachments. [L]

### 6.4 Helper functions exported by the `obsidian` module

Observed results [L]:

- `getAllTags(cache)`: frontmatter tags (each prefixed with `#`) followed by inline tags, duplicates kept.
- `parseFrontMatterTags(fm)`: `null` when there is no `tags` key or its value is not a string/array;
  otherwise `#`-prefixed strings, trimmed, dropping empties and entries with spaces or commas.
- `parseFrontMatterAliases(fm)`: `null` or an array of non-empty strings.
- `parseLinktext("A#B#C")` -> `{path: "A", subpath: "#B#C"}`; `getLinkpath("A#B")` -> `"A"`.
- `stripHeading(s)`: removes Markdown/punctuation and collapses whitespace (for comparison);
  `stripHeadingForLink(s)`: removes only what would break a link (observed: `#`, `^`, `|`, `:` removed,
  backslash turned into a space; `?`, `/`, square brackets and emphasis markers kept), collapses whitespace.
  Example: `A: b? [c] #d ^e | f` -> `A b c d e f` (strip) / `A b? [c] d e f` (for link).
- `resolveSubpath(cache, "#Heading")` -> `{type: "heading", current, next, start, end}` where `end` is
  the start of the next heading of the same or higher level (or `null` at end of file);
  `"#^id"` -> `{type: "block", block, start, end}`; no match -> `null`. Matching is case-insensitive.

### 6.5 Events and timing

Storage model [S]: one record per path `{mtime, size, hash}` and one metadata object per content
hash; identical contents share one `CachedMetadata` object. The cache persists across sessions and a
file is re-parsed only when its `mtime` or `size` changed.

| Event | Arguments | When |
|---|---|---|
| `changed` | `(file: TFile, data: string, cache: CachedMetadata)` | after a Markdown file was created or modified and re-indexed |
| `resolve` | `(file: TFile)` | after that file's entries in `resolvedLinks` / `unresolvedLinks` were recomputed |
| `resolved` | none | when the link-resolution queue has drained |
| `deleted` | `(file: TFile, prevCache: CachedMetadata \| null)` | when a file is deleted |

Observed sequences (times relative to the vault event) [L]:

- **Create**: vault `create` (cache is `null` inside the handler and when `vault.create()` resolves) ->
  about 5 ms later `changed` (inside the handler `getFileCache(file) === cache`) -> `resolve` for the
  file -> `resolved`.
- **Create a file that an existing note links to**: `resolve` fires for the linking note (its entry
  moves from unresolved to resolved); the linking note gets no `changed`.
- **Modify**: vault `modify` (cache still old; `vault.modify()` resolves before re-indexing) ->
  `changed` -> `resolve` -> `resolved`. Fires even when the content is byte-identical.
- **Rename**: vault `rename`; the cache entry moves to the new path immediately (no `changed` for the
  renamed file); `resolve` for every note that linked to the old or new name; `resolved`. If links are
  updated in other notes, those notes then go through the modify sequence.
- **Delete**: `deleted` fires first, with the previous cache still readable through `getFileCache`;
  listeners registered on vault `delete` after start-up run next and already see `null`; then `resolved`.
- `changed` is emitted only for Markdown files. Non-Markdown files get a cache record but no events.
- Start-up was not observed. From the code [S]: every file is queued for link resolution after the
  initial index and `resolved` is emitted whenever that queue drains; an internal `finished` event
  marks the end of initialisation. That plugins wait for `resolved` before reading backlinks is [I].
- Parsing is serialised through one worker; a `changed` storm after a bulk change arrives one file at
  a time.

## 7. Test vectors: metadata cache

Captured from the live 1.15.1 instance; sample text is original to this project. In the expected JSON,
`"position": [a, b, c, d, e, f]` abbreviates
`{"start": {"line": a, "col": b, "offset": c}, "end": {"line": d, "col": e, "offset": f}}`
(also for `frontmatterPosition`). Everything else is verbatim, including key order.

Files the vectors link to: `Target Note.md` (frontmatter `aliases: [TN]`; headings `# Target Note`,
`## Second Section`, `### Deeper`, `## Third Section`; first paragraph ends with ` ^para1`),
`folder/Deep Note.md`, `pixel.png`, `doc.pdf`, `clip.wav`, `movie.mp4`. All vectors live at the vault root.

### V01 — Wikilinks: alias, heading, block, same-file, path, unresolved, padding

Fixture `01-wikilinks` (582 bytes on disk). Input as a JSON string:

```json
"Plain [[Target Note]] and aliased [[Target Note|the target]].\nHeading link [[Target Note#Second Section]] and nested [[Target Note#Second Section#Deeper]].\nBlock link [[Target Note#^para1]] with alias [[Target Note#^para1|that paragraph]].\nSame-file heading [[#Local Heading]] and same-file block [[#^here]].\nPath link [[folder/Deep Note]] and with extension [[Target Note.md]].\nMissing [[No Such Note]] and missing heading [[Target Note#Nope]].\nPadded [[ Target Note ]] and empty alias [[Target Note|]] and two pipes [[Target Note|a|b]].\n\n## Local Heading\n\nAnchor paragraph. ^here\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[0,6,6,0,21,21],"link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"},
    {"position":[0,34,34,0,60,60],"link":"Target Note","original":"[[Target Note|the target]]","displayText":"the target"},
    {"position":[1,13,75,1,43,105],"link":"Target Note#Second Section","original":"[[Target Note#Second Section]]","displayText":"Target Note > Second Section"},
    {"position":[1,55,117,1,92,154],"link":"Target Note#Second Section#Deeper","original":"[[Target Note#Second Section#Deeper]]","displayText":"Target Note > Second Section > Deeper"},
    {"position":[2,11,167,2,33,189],"link":"Target Note#^para1","original":"[[Target Note#^para1]]","displayText":"Target Note > ^para1"},
    {"position":[2,45,201,2,82,238],"link":"Target Note#^para1","original":"[[Target Note#^para1|that paragraph]]","displayText":"that paragraph"},
    {"position":[3,18,258,3,36,276],"link":"#Local Heading","original":"[[#Local Heading]]","displayText":"Local Heading"},
    {"position":[3,57,297,3,67,307],"link":"#^here","original":"[[#^here]]","displayText":"^here"},
    {"position":[4,10,319,4,30,339],"link":"folder/Deep Note","original":"[[folder/Deep Note]]","displayText":"folder/Deep Note"},
    {"position":[4,50,359,4,68,377],"link":"Target Note.md","original":"[[Target Note.md]]","displayText":"Target Note.md"},
    {"position":[5,8,387,5,24,403],"link":"No Such Note","original":"[[No Such Note]]","displayText":"No Such Note"},
    {"position":[5,45,424,5,65,444],"link":"Target Note#Nope","original":"[[Target Note#Nope]]","displayText":"Target Note > Nope"},
    {"position":[6,7,453,6,24,470],"link":"Target Note","original":"[[ Target Note ]]","displayText":"Target Note"},
    {"position":[6,41,487,6,57,503],"link":"Target Note","original":"[[Target Note|]]","displayText":""},
    {"position":[6,72,518,6,91,537],"link":"Target Note","original":"[[Target Note|a|b]]","displayText":"a|b"}
  ],
  "headings": [
    {"position":[8,0,540,8,16,556],"heading":"Local Heading","level":2}
  ],
  "sections": [
    {"type":"paragraph","position":[0,0,0,6,92,538]},
    {"type":"heading","position":[8,0,540,8,16,556]},
    {"type":"paragraph","position":[10,0,558,10,23,581],"id":"here"}
  ],
  "blocks": {
    "here": {"position":[10,0,558,10,23,581],"id":"here"}
  },
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":11,"01-wikilinks.md":2,"folder/Deep Note.md":1}`, `unresolvedLinks[path]` = `{"No Such Note":1}`

### V02 — Markdown links, external links, autolinks, image embeds

Fixture `02-mdlinks` (637 bytes on disk). Input as a JSON string:

```json
"Internal [the target](Target%20Note.md) and [angle](<Target Note.md>) and [heading](Target%20Note.md#Second%20Section).\nExternal [site](https://example.com/path?q=1) and bare https://example.org/bare and <https://example.net/auto>.\nEmail <someone@example.com> and [mail](mailto:someone@example.com).\nCustom scheme [open](obsidian://open?vault=x) and [file](file:///tmp/x.txt).\nTitle [titled](Target%20Note.md \"Hover title\") and relative [up](../outside.md).\nImage ![alt text](pixel.png) and sized ![alt|64](pixel.png) and external image ![remote|100](https://example.com/remote.png).\nUnencoded space [broken](Target Note.md) stays text.\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[0,9,9,0,39,39],"link":"Target Note.md","original":"[the target](Target%20Note.md)","displayText":"the target"},
    {"position":[0,44,44,0,69,69],"link":"Target Note.md","original":"[angle](<Target Note.md>)","displayText":"angle"},
    {"position":[0,74,74,0,118,118],"link":"Target Note.md#Second Section","original":"[heading](Target%20Note.md#Second%20Section)","displayText":"heading"},
    {"position":[4,6,383,4,46,423],"link":"Target Note.md","original":"[titled](Target%20Note.md \"Hover title\")","displayText":"titled"},
    {"position":[4,60,437,4,79,456],"link":"../outside.md","original":"[up](../outside.md)","displayText":"up"}
  ],
  "embeds": [
    {"position":[5,6,464,5,28,486],"link":"pixel.png","original":"![alt text](pixel.png)","displayText":"alt text"},
    {"position":[5,39,497,5,59,517],"link":"pixel.png","original":"![alt|64](pixel.png)","displayText":"alt|64"}
  ],
  "sections": [
    {"type":"paragraph","position":[0,0,0,6,52,636]}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":4,"pixel.png":2}`, `unresolvedLinks[path]` = `{"../outside":1}`

### V03 — Wikilink embeds: note, heading, block, image sizes, PDF, audio, video, missing

Fixture `03-embeds` (314 bytes on disk). Input as a JSON string:

```json
"![[Target Note]]\n\n![[Target Note#Second Section]]\n\n![[Target Note#^para1]]\n\n![[pixel.png]]\n\n![[pixel.png|300]]\n\n![[pixel.png|300x200]]\n\n![[pixel.png|A caption|120]]\n\n![[doc.pdf#page=3]]\n\n![[doc.pdf#page=2&height=400]]\n\n![[clip.wav]]\n\n![[movie.mp4]]\n\n![[Missing Embed]]\n\nInline embed ![[pixel.png|32]] within text.\n"
```

Expected `getFileCache()`:

```json
{
  "embeds": [
    {"position":[0,0,0,0,16,16],"link":"Target Note","original":"![[Target Note]]","displayText":"Target Note"},
    {"position":[2,0,18,2,31,49],"link":"Target Note#Second Section","original":"![[Target Note#Second Section]]","displayText":"Target Note > Second Section"},
    {"position":[4,0,51,4,23,74],"link":"Target Note#^para1","original":"![[Target Note#^para1]]","displayText":"Target Note > ^para1"},
    {"position":[6,0,76,6,14,90],"link":"pixel.png","original":"![[pixel.png]]","displayText":"pixel.png"},
    {"position":[8,0,92,8,18,110],"link":"pixel.png","original":"![[pixel.png|300]]","displayText":"300"},
    {"position":[10,0,112,10,22,134],"link":"pixel.png","original":"![[pixel.png|300x200]]","displayText":"300x200"},
    {"position":[12,0,136,12,28,164],"link":"pixel.png","original":"![[pixel.png|A caption|120]]","displayText":"A caption|120"},
    {"position":[14,0,166,14,19,185],"link":"doc.pdf#page=3","original":"![[doc.pdf#page=3]]","displayText":"doc.pdf > page=3"},
    {"position":[16,0,187,16,30,217],"link":"doc.pdf#page=2&height=400","original":"![[doc.pdf#page=2&height=400]]","displayText":"doc.pdf > page=2&height=400"},
    {"position":[18,0,219,18,13,232],"link":"clip.wav","original":"![[clip.wav]]","displayText":"clip.wav"},
    {"position":[20,0,234,20,14,248],"link":"movie.mp4","original":"![[movie.mp4]]","displayText":"movie.mp4"},
    {"position":[22,0,250,22,18,268],"link":"Missing Embed","original":"![[Missing Embed]]","displayText":"Missing Embed"},
    {"position":[24,13,283,24,30,300],"link":"pixel.png","original":"![[pixel.png|32]]","displayText":"32"}
  ],
  "sections": [
    {"type":"paragraph","position":[0,0,0,0,16,16]},
    {"type":"paragraph","position":[2,0,18,2,31,49]},
    {"type":"paragraph","position":[4,0,51,4,23,74]},
    {"type":"paragraph","position":[6,0,76,6,14,90]},
    {"type":"paragraph","position":[8,0,92,8,18,110]},
    {"type":"paragraph","position":[10,0,112,10,22,134]},
    {"type":"paragraph","position":[12,0,136,12,28,164]},
    {"type":"paragraph","position":[14,0,166,14,19,185]},
    {"type":"paragraph","position":[16,0,187,16,30,217]},
    {"type":"paragraph","position":[18,0,219,18,13,232]},
    {"type":"paragraph","position":[20,0,234,20,14,248]},
    {"type":"paragraph","position":[22,0,250,22,18,268]},
    {"type":"paragraph","position":[24,0,270,24,43,313]}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":3,"pixel.png":5,"doc.pdf":2,"clip.wav":1,"movie.mp4":1}`, `unresolvedLinks[path]` = `{"Missing Embed":1}`

### V04 — Headings (ATX/setext), block ids on paragraph/list item/quote/table

Fixture `04-headings-blocks` (456 bytes on disk). Input as a JSON string:

```json
"# Top Heading\n\nParagraph with a block id. ^para-a\n\n## Second *styled* `code` [[Target Note|link]] heading\n\n- list item one ^item1\n- list item two\n  - nested child ^child-1\n\n> quoted line\n> second quoted line\n\n^quote-id\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n^table-id\n\nSetext Heading One\n==================\n\nSetext Heading Two\n------------------\n\n#NoSpaceIsATag\n\n###### Level six ######\n\n####### seven hashes is a paragraph\n\nNot an id ^ bad id and mid ^mid text.\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[4,26,77,4,46,97],"link":"Target Note","original":"[[Target Note|link]]","displayText":"link"}
  ],
  "tags": [
    {"position":[27,0,340,27,14,354],"tag":"#NoSpaceIsATag"}
  ],
  "headings": [
    {"position":[0,0,0,0,13,13],"heading":"Top Heading","level":1},
    {"position":[4,0,51,4,54,105],"heading":"Second *styled* `code` [[Target Note|link]] heading","level":2},
    {"position":[21,0,262,22,18,299],"heading":"Setext Heading One","level":1},
    {"position":[24,0,301,25,18,338],"heading":"Setext Heading Two","level":2},
    {"position":[29,0,356,29,23,379],"heading":"Level six","level":6}
  ],
  "sections": [
    {"type":"heading","position":[0,0,0,0,13,13]},
    {"type":"paragraph","position":[2,0,15,2,34,49],"id":"para-a"},
    {"type":"heading","position":[4,0,51,4,54,105]},
    {"type":"list","position":[6,0,107,8,25,171]},
    {"type":"blockquote","position":[10,0,173,11,20,207],"id":"quote-id"},
    {"type":"table","position":[15,0,220,17,9,249],"id":"table-id"},
    {"type":"heading","position":[21,0,262,22,18,299]},
    {"type":"heading","position":[24,0,301,25,18,338]},
    {"type":"paragraph","position":[27,0,340,27,14,354]},
    {"type":"heading","position":[29,0,356,29,23,379]},
    {"type":"paragraph","position":[31,0,381,31,35,416]},
    {"type":"paragraph","position":[33,0,418,33,37,455]}
  ],
  "listItems": [
    {"position":[6,0,107,6,22,129],"parent":-6,"id":"item1"},
    {"position":[7,0,130,7,15,145],"parent":-6},
    {"position":[8,2,148,8,25,171],"parent":7,"id":"child-1"}
  ],
  "blocks": {
    "para-a": {"position":[2,0,15,2,34,49],"id":"para-a"},
    "quote-id": {"position":[10,0,173,11,20,207],"id":"quote-id"},
    "table-id": {"position":[15,0,220,17,9,249],"id":"table-id"},
    "item1": {"position":[6,0,107,6,22,129],"id":"item1"},
    "child-1": {"position":[8,2,148,8,25,171],"id":"child-1"}
  },
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":1}`, `unresolvedLinks[path]` = `{}`

### V05 — Tags: allowed characters, where they are and are not recognised

Fixture `06-tags` (566 bytes on disk). Input as a JSON string:

```json
"Leading #alpha and nested #beta/gamma/delta, #with_underscore, #with-dash, #CamelCase.\nNumbers: #2026 is not a tag, #y2026 is, #1a is.\nUnicode #çalışma and emoji #🎉party.\nPunctuation ends: #end. #comma, #paren) (#inparen) #semi; #bang! #q?\nNo space before: word#notatag here.\n#startofline tag at line start.\nIn link [[Target Note#Second Section]] and URL https://example.com/#fragment are not tags.\nInline code `#notcode` and escaped \\#escaped.\nTrailing slash #trail/ and double #a//b.\n\n```\n#fenced\n```\n\n%% #incomment %%\n\n<span>#inhtml</span>\n\n> #inquote line\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[6,8,317,6,38,347],"link":"Target Note#Second Section","original":"[[Target Note#Second Section]]","displayText":"Target Note > Second Section"}
  ],
  "tags": [
    {"position":[0,8,8,0,14,14],"tag":"#alpha"},
    {"position":[0,26,26,0,43,43],"tag":"#beta/gamma/delta"},
    {"position":[0,45,45,0,61,61],"tag":"#with_underscore"},
    {"position":[0,63,63,0,73,73],"tag":"#with-dash"},
    {"position":[0,75,75,0,85,85],"tag":"#CamelCase"},
    {"position":[1,29,116,1,35,122],"tag":"#y2026"},
    {"position":[1,40,127,1,43,130],"tag":"#1a"},
    {"position":[2,8,143,2,16,151],"tag":"#çalışma"},
    {"position":[2,27,162,2,35,170],"tag":"#🎉party"},
    {"position":[3,18,190,3,22,194],"tag":"#end"},
    {"position":[3,24,196,3,30,202],"tag":"#comma"},
    {"position":[3,32,204,3,38,210],"tag":"#paren"},
    {"position":[3,51,223,3,56,228],"tag":"#semi"},
    {"position":[3,58,230,3,63,235],"tag":"#bang"},
    {"position":[3,65,237,3,67,239],"tag":"#q"},
    {"position":[5,0,277,5,12,289],"tag":"#startofline"},
    {"position":[8,15,461,8,22,468],"tag":"#trail/"},
    {"position":[8,34,480,8,39,485],"tag":"#a//b"},
    {"position":[14,3,508,14,13,518],"tag":"#incomment"},
    {"position":[16,6,529,16,13,536],"tag":"#inhtml"},
    {"position":[18,2,547,18,10,555],"tag":"#inquote"}
  ],
  "sections": [
    {"type":"paragraph","position":[0,0,0,8,40,486]},
    {"type":"code","position":[10,0,488,12,3,503]},
    {"type":"paragraph","position":[14,0,505,14,16,521]},
    {"type":"paragraph","position":[16,0,523,16,20,543]},
    {"type":"blockquote","position":[18,0,545,18,15,560]}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":1}`, `unresolvedLinks[path]` = `{}`

### V06 — Properties: typed values, aliases/tags/cssclasses, links inside frontmatter

Fixture `07-frontmatter` (430 bytes on disk). Input as a JSON string:

```json
"---\ntitle: Sample Properties\naliases:\n  - First Alias\n  - Second Alias\ntags:\n  - project\n  - area/home\ncssclasses:\n  - wide-page\n  - no-inline-title\ncount: 42\nratio: 3.5\ndone: true\ndue: 2026-12-24\nwhen: 2026-12-24T09:30:00\nrelated: \"[[Target Note]]\"\nlinks:\n  - \"[[Target Note#Second Section|sec]]\"\n  - \"[[No Such Note]]\"\n  - plain text\nurl: https://example.com\nempty:\nnested:\n  key: value\n---\n\n# Body Heading\n\nBody with #bodytag.\n"
```

Expected `getFileCache()`:

```json
{
  "frontmatter": {"title":"Sample Properties","aliases":["First Alias","Second Alias"],"tags":["project","area/home"],"cssclasses":["wide-page","no-inline-title"],"count":42,"ratio":3.5,"done":true,"due":"2026-12-24","when":"2026-12-24T09:30:00","related":"[[Target Note]]","links":["[[Target Note#Second Section|sec]]","[[No Such Note]]","plain text"],"url":"https://example.com","empty":null,"nested":{"key":"value"}},
  "frontmatterPosition": [
    0,
    0,
    0,
    25,
    3,
    392
  ],
  "frontmatterLinks": [
    {"key":"related","link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"},
    {"key":"links.0","link":"Target Note#Second Section","original":"[[Target Note#Second Section|sec]]","displayText":"sec"},
    {"key":"links.1","link":"No Such Note","original":"[[No Such Note]]","displayText":"No Such Note"}
  ],
  "tags": [
    {"position":[29,10,420,29,18,428],"tag":"#bodytag"}
  ],
  "headings": [
    {"position":[27,0,394,27,14,408],"heading":"Body Heading","level":1}
  ],
  "sections": [
    {"type":"yaml","position":[0,0,0,25,3,392]},
    {"type":"heading","position":[27,0,394,27,14,408]},
    {"type":"paragraph","position":[29,0,410,29,19,429]}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":2}`, `unresolvedLinks[path]` = `{"No Such Note":1}`

### V07 — Properties: flow list, legacy singular keys

Fixture `07b-frontmatter-variants` (127 bytes on disk). Input as a JSON string:

```json
"---\ntags: [inline-one, \"#hashed\", nested/tag]\nalias: Single Alias\ncssclass: legacy-class\ntag: single-tag\n---\nText right after.\n"
```

Expected `getFileCache()`:

```json
{
  "frontmatter": {"tags":["inline-one","#hashed","nested/tag"],"alias":"Single Alias","cssclass":"legacy-class","tag":"single-tag"},
  "frontmatterPosition": [
    0,
    0,
    0,
    5,
    3,
    108
  ],
  "frontmatterLinks": [],
  "sections": [
    {"type":"yaml","position":[0,0,0,5,3,108]},
    {"type":"paragraph","position":[6,0,109,6,17,126]}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{}`, `unresolvedLinks[path]` = `{}`

### V08 — Invalid YAML: yaml section but no frontmatter key

Fixture `07d-frontmatter-invalid` (74 bytes on disk). Input as a JSON string:

```json
"---\ntitle: [unclosed\ntags: x\n---\n\nBody after invalid YAML with #stilltag.\n"
```

Expected `getFileCache()`:

```json
{
  "tags": [
    {"position":[5,29,63,5,38,72],"tag":"#stilltag"}
  ],
  "sections": [
    {"type":"yaml","position":[0,0,0,3,3,32]},
    {"type":"paragraph","position":[5,0,34,5,39,73]}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{}`, `unresolvedLinks[path]` = `{}`

### V09 — Footnotes: references, definitions, inline footnote, phantom trailing sections

Fixture `09-footnotes` (289 bytes on disk). Input as a JSON string:

```json
"First claim.[^1] Second claim.[^note] Inline one.^[An inline footnote with [[Target Note]].]\n\nReuse of the first.[^1] Undefined ref.[^missing]\n\n[^1]: Definition one.\n[^note]: Definition two\n    continues on an indented line.\n\n    Second paragraph of the note.\n[^unused]: Never referenced.\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[0,75,75,0,90,90],"link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"}
  ],
  "sections": [
    {"type":"paragraph","position":[0,0,0,0,92,92]},
    {"type":"paragraph","position":[2,0,94,2,48,142]},
    {"type":"footnoteDefinition","position":[4,0,144,4,21,165]},
    {"type":"footnoteDefinition","position":[5,0,166,8,33,259]},
    {"type":"footnoteDefinition","position":[9,0,260,9,28,288]},
    {"type":"text","position":[10,0,288,10,0,288]},
    {"type":"element","position":[10,0,288,10,0,288]}
  ],
  "footnotes": [
    {"position":[0,51,51,0,91,91],"id":"[inline2"},
    {"position":[4,0,144,4,21,165],"id":"1"},
    {"position":[5,0,166,8,33,259],"id":"note"},
    {"position":[9,0,260,9,28,288],"id":"unused"}
  ],
  "footnoteRefs": [
    {"position":[0,12,12,0,16,16],"id":"1"},
    {"position":[0,30,30,0,37,37],"id":"note"},
    {"position":[2,19,113,2,23,117],"id":"1"}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":1}`, `unresolvedLinks[path]` = `{}`

### V10 — Lists: task status characters, nesting (tabs), marker changes, parent encoding

Fixture `10-tasks-lists` (318 bytes on disk). Input as a JSON string:

```json
"- [ ] open task\n- [x] done task\n- [X] capital done\n- [/] in progress\n- [-] cancelled\n- [>] deferred\n- [?] question\n- [ ] parent task\n\t- [ ] tab child\n\t- plain child\n\t\t- grandchild\n- plain item\n* star item\n+ plus item\n\n1. first\n2. second\n   - mixed child\n3) paren third\n\n- [] not a task\n- [xx] not a task\n-[ ] no space\n"
```

Expected `getFileCache()`:

```json
{
  "sections": [
    {"type":"list","position":[0,0,0,11,12,192]},
    {"type":"list","position":[12,0,193,12,11,204]},
    {"type":"list","position":[13,0,205,13,11,216]},
    {"type":"list","position":[15,0,218,17,16,253]},
    {"type":"list","position":[18,0,254,18,14,268]},
    {"type":"list","position":[20,0,270,22,13,317]}
  ],
  "listItems": [
    {"position":[0,0,0,0,15,15],"parent":-1,"task":" "},
    {"position":[1,0,16,1,15,31],"parent":-1,"task":"x"},
    {"position":[2,0,32,2,18,50],"parent":-1,"task":"X"},
    {"position":[3,0,51,3,17,68],"parent":-1,"task":"/"},
    {"position":[4,0,69,4,15,84],"parent":-1,"task":"-"},
    {"position":[5,0,85,5,14,99],"parent":-1,"task":">"},
    {"position":[6,0,100,6,14,114],"parent":-1,"task":"?"},
    {"position":[7,0,115,7,17,132],"parent":-1,"task":" "},
    {"position":[8,1,134,8,16,149],"parent":7,"task":" "},
    {"position":[9,1,151,9,14,164],"parent":7},
    {"position":[10,2,167,10,14,179],"parent":9},
    {"position":[11,0,180,11,12,192],"parent":-1},
    {"position":[12,0,193,12,11,204],"parent":-12},
    {"position":[13,0,205,13,11,216],"parent":-13},
    {"position":[15,0,218,15,8,226],"parent":-15},
    {"position":[16,0,227,16,9,236],"parent":-15},
    {"position":[17,3,240,17,16,253],"parent":16},
    {"position":[18,0,254,18,14,268],"parent":-18},
    {"position":[20,0,270,20,15,285],"parent":-20},
    {"position":[21,0,286,22,13,317],"parent":-20}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{}`, `unresolvedLinks[path]` = `{}`

### V11 — Tables: escaped pipes in wikilinks/embeds, tags and footnotes in cells

Fixture `11-tables` (263 bytes on disk). Input as a JSON string:

```json
"| Left | Center | Right | Plain |\n|:-----|:------:|------:|-------|\n| a | b | c | d |\n| [[Target Note\\|alias]] | `code \\| pipe` | ==mark== | #tabletag |\n| ![[pixel.png\\|20]] | $x$ | **b** | [^1] |\n\nNo leading pipes | second\n--- | ---\nx | y\n\n[^1]: Table footnote.\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[3,2,88,3,24,110],"link":"Target Note","original":"[[Target Note\\|alias]]","displayText":"alias"}
  ],
  "embeds": [
    {"position":[4,2,155,4,20,173],"link":"pixel.png","original":"![[pixel.png\\|20]]","displayText":"20"}
  ],
  "tags": [
    {"position":[3,55,141,3,64,150],"tag":"#tabletag"}
  ],
  "sections": [
    {"type":"table","position":[0,0,0,4,43,196]},
    {"type":"table","position":[6,0,198,8,5,239]},
    {"type":"footnoteDefinition","position":[10,0,241,10,21,262]},
    {"type":"text","position":[11,0,262,11,0,262]},
    {"type":"element","position":[11,0,262,11,0,262]}
  ],
  "footnotes": [
    {"position":[10,0,241,10,21,262],"id":"1"}
  ],
  "footnoteRefs": [
    {"position":[4,37,190,4,41,194],"id":"1"}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":1,"pixel.png":1}`, `unresolvedLinks[path]` = `{}`

### V12 — Positions with non-ASCII text (UTF-16 code units)

Fixture `14-unicode-pos` (209 bytes on disk). Input as a JSON string:

```json
"ğüş [[Target Note]] after BMP letters.\n🎉 [[Target Note]] after an astral emoji.\né [[Target Note]] after a combining mark.\n\t[[Target Note]] after a tab.\n\n## Başlık 🎉 heading\n\nTag #etiket🎉 here.\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[0,4,4,0,19,19],"link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"},
    {"position":[1,3,42,1,18,57],"link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"},
    {"position":[2,3,84,2,18,99],"link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"},
    {"position":[3,1,125,3,16,140],"link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"}
  ],
  "tags": [
    {"position":[7,4,181,7,13,190],"tag":"#etiket🎉"}
  ],
  "headings": [
    {"position":[5,0,155,5,20,175],"heading":"Başlık 🎉 heading","level":2}
  ],
  "sections": [
    {"type":"paragraph","position":[0,0,0,3,29,153]},
    {"type":"heading","position":[5,0,155,5,20,175]},
    {"type":"paragraph","position":[7,0,177,7,19,196]}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":4}`, `unresolvedLinks[path]` = `{}`

### V13 — CRLF line endings

Fixture `15-crlf` (89 bytes on disk). Input as a JSON string:

```json
"# CRLF Heading\r\n\r\nFirst [[Target Note]] line.\r\nSecond line #crlftag.\r\n\r\n- item ^crlf-id\r\n"
```

Expected `getFileCache()`:

```json
{
  "links": [
    {"position":[2,6,24,2,21,39],"link":"Target Note","original":"[[Target Note]]","displayText":"Target Note"}
  ],
  "tags": [
    {"position":[3,12,59,3,20,67],"tag":"#crlftag"}
  ],
  "headings": [
    {"position":[0,0,0,0,14,14],"heading":"CRLF Heading","level":1}
  ],
  "sections": [
    {"type":"heading","position":[0,0,0,0,14,14]},
    {"type":"paragraph","position":[2,0,18,3,21,68]},
    {"type":"list","position":[5,0,72,5,15,87]}
  ],
  "listItems": [
    {"position":[5,0,72,5,15,87],"parent":-5,"id":"crlf-id"}
  ],
  "blocks": {
    "crlf-id": {"position":[5,0,72,5,15,87],"id":"crlf-id"}
  },
  "v": 1
}
```

`resolvedLinks[path]` = `{"Target Note.md":1}`, `unresolvedLinks[path]` = `{}`

### V14 — Reference-style links: only definitions are indexed

Fixture `16-reference-links` (244 bytes on disk). Input as a JSON string:

```json
"Reference [full ref][target] and [collapsed][] and [shortcut] and ![img ref][pic].\n\n[target]: Target%20Note.md \"Ref title\"\n[collapsed]: https://example.com/collapsed\n[shortcut]: <Target Note.md>\n[pic]: pixel.png\n[unused]: folder/Deep%20Note.md\n"
```

Expected `getFileCache()`:

```json
{
  "sections": [
    {"type":"paragraph","position":[0,0,0,0,82,82]},
    {"type":"definition","position":[2,0,84,2,38,122]},
    {"type":"definition","position":[3,0,123,3,42,165]},
    {"type":"definition","position":[4,0,166,4,28,194]},
    {"type":"definition","position":[5,0,195,5,16,211]},
    {"type":"definition","position":[6,0,212,6,31,243]}
  ],
  "referenceLinks": [
    {"position":[2,0,84,2,38,122],"id":"target","link":"Target%20Note.md"},
    {"position":[3,0,123,3,42,165],"id":"collapsed","link":"https://example.com/collapsed"},
    {"position":[4,0,166,4,28,194],"id":"shortcut","link":"Target Note.md"},
    {"position":[5,0,195,5,16,211],"id":"pic","link":"pixel.png"},
    {"position":[6,0,212,6,31,243],"id":"unused","link":"folder/Deep%20Note.md"}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{}`, `unresolvedLinks[path]` = `{}`

### V15 — Every top-level section type

Fixture `18-sections-all` (411 bytes on disk). Input as a JSON string:

```json
"---\nkind: all-sections\n---\n\n# Heading section\n\nParagraph section.\n\n- list section\n\n> blockquote section\n\n> [!note]\n> callout section\n\n```\ncode section\n```\n\n| t | h |\n|---|---|\n| table | section |\n\n<div>html section</div>\n\n---\n\n$$\nmath = section\n$$\n\n%%\ncomment section\n%%\n\n[^fn]: footnote definition section\n\n[ref]: https://example.com \"definition section\"\n\n    indented code section\n\nTail paragraph.[^fn] ^tail\n"
```

Expected `getFileCache()`:

```json
{
  "frontmatter": {"kind":"all-sections"},
  "frontmatterPosition": [
    0,
    0,
    0,
    2,
    3,
    26
  ],
  "frontmatterLinks": [],
  "headings": [
    {"position":[4,0,28,4,17,45],"heading":"Heading section","level":1}
  ],
  "sections": [
    {"type":"yaml","position":[0,0,0,2,3,26]},
    {"type":"heading","position":[4,0,28,4,17,45]},
    {"type":"paragraph","position":[6,0,47,6,18,65]},
    {"type":"list","position":[8,0,67,8,14,81]},
    {"type":"blockquote","position":[10,0,83,10,20,103]},
    {"type":"callout","position":[12,0,105,13,17,132]},
    {"type":"code","position":[15,0,134,17,3,154]},
    {"type":"table","position":[19,0,156,21,19,195]},
    {"type":"html","position":[23,0,197,23,23,220]},
    {"type":"thematicBreak","position":[25,0,222,25,3,225]},
    {"type":"math","position":[27,0,227,29,2,247]},
    {"type":"comment","position":[31,0,249,33,2,270]},
    {"type":"footnoteDefinition","position":[35,0,272,35,34,306]},
    {"type":"definition","position":[37,0,308,37,47,355]},
    {"type":"code","position":[39,0,357,39,25,382]},
    {"type":"paragraph","position":[41,0,384,41,26,410],"id":"tail"},
    {"type":"text","position":[42,0,410,42,0,410]},
    {"type":"element","position":[42,0,410,42,0,410]}
  ],
  "listItems": [
    {"position":[8,0,67,8,14,81],"parent":-8}
  ],
  "blocks": {
    "tail": {"position":[41,0,384,41,26,410],"id":"tail"}
  },
  "footnotes": [
    {"position":[35,0,272,35,34,306],"id":"fn"}
  ],
  "footnoteRefs": [
    {"position":[41,15,399,41,20,404],"id":"fn"}
  ],
  "referenceLinks": [
    {"position":[37,0,308,37,47,355],"id":"ref","link":"https://example.com"}
  ],
  "v": 1
}
```

`resolvedLinks[path]` = `{}`, `unresolvedLinks[path]` = `{}`

### Additional cache observations (not full vectors)

| Input | Result |
|---|---|
| empty file | `{"v": 1}` |
| `Ref without def.[^a]` | no `footnoteRefs`, no trailing artefact sections |
| `No refs.` + `[^a]: def only` | `footnotes` has the definition; no artefact sections |
| `Only inline.^[note text] here.` | `footnotes: [{id: "[inline0", position: inner text}]` + artefact sections |
| `text ^ID4` then standalone `^alone` | the paragraph's id is `alone`; `ID4` is not in `blocks` |
| heading inside `> ` | not in `headings`; a tag inside it is in `tags` |
| `<span>[[A]]</span>` | link recorded |
| `<div>[[A]] #t</div>` | nothing recorded (section type `html`) |
| `` `[[A]]` ``, `$[[A]]$`, `\[\[A]]` | nothing recorded |
| `[[A#]]` | `link: "A#"`, `displayText: "A"` |
| `---` + `---` (empty frontmatter) | `yaml` section, no `frontmatter` key |
| 400-paragraph note | 400 links, 9 headings, 409 sections; no difference in shape |

## 8. Test vectors: rendering

Normalised captures (icons, MathJax output and the PDF viewer replaced by placeholders; resource URLs
and per-render ids masked) are in `.research/markdown/fixtures/html/`, three files per fixture:

- `<name>.view.html`: the reading view's `div.markdown-preview-view` subtree.
- `<name>.render.html`: `MarkdownRenderer.render()` output for the same text.
- `<name>.sections.json`: per section, its source lines, level and the HTML string **before**
  sanitising and post-processing. This is the direct target for the block serialiser.

Summary of what each fixture pins down (all reproduced in section 4):

| Fixture | Pins down |
|---|---|
| `01-wikilinks` | anchor attributes with and without alias; `is-unresolved` only for a missing file; `<br>` + newline between lines |
| `02-mdlinks` | internal vs external anchors, attribute order, autolinks, `title`, image embeds from Markdown syntax, external `img` |
| `03-embeds` | every embed type's wrapper classes and children; width/height; PDF height style; missing-file text |
| `04-headings-blocks` | `data-heading`, collapse indicator, block-id text removed, table wrapper, setext headings, tag paragraph |
| `05-callouts` | callout attributes, fold classes, nesting, icon per type, body-less callout, plain quote |
| `06-tags` | `a.tag` output for every accepted form; untouched text for rejected forms; empty `p` for a comment-only paragraph |
| `07-frontmatter` (+ `07b`, `07c`, `07d`) | hidden `pre.frontmatter`, `cssclasses` on the root, property rows and `data-property-type`, error state |
| `08-inline-formatting` | `mark[data-highlight]`, `del`, removed inline comment, class-less div for a block comment |
| `09-footnotes` | reference/back-reference ids, repeat reference label, footnote list, class-less divs for definitions |
| `10-tasks-lists` | `data-task` per status character, `is-checked`, `data-line`, bullets, collapse indicators, `ol[start]` |
| `11-tables` | `align`, `dir`, escaped pipes, embed/math/footnote inside cells |
| `12-math-code` | math inline/block, `pre`/`code` classes, copy button, Prism tokens, mermaid and query replacement |
| `13-html` | sanitiser results, iframe `sandbox`, wrapper class from the first element, removed script/style/comment |
| `14-unicode-pos`, `15-crlf` | no special output; guard against position drift |
| `16-reference-links` | reference links as external anchors; five class-less divs for definitions |
| `17-blocks-misc` | soft/hard breaks, `hr`, quote with list, raw `<br>` block |
| `18-sections-all` | wrapper class for every section type, in order |
| `30-postprocess` | the note used for the post-processor order experiment (5.1) |
| `31-embeds-fold` | generic/missing/canvas embeds, self-embedding depth limit, folding |

Section HTML strings before post-processing, for the serialiser (from `*.sections.json`, [L]):

| Source | HTML string |
|---|---|
| `# Top Heading` | `<h1 data-heading="Top Heading">Top Heading</h1>` |
| `Plain [[Target Note]].` | `<p>Plain <a class="internal-link" href="Target Note" data-href="Target Note">Target Note</a>.</p>` |
| `![[pixel.png\|300x200]]` | `<p><span class="internal-embed" src="pixel.png" alt="pixel.png" width="300" height="200">300x200</span></p>` |
| `#NoSpaceIsATag` | `<p><a class="tag" href="#NoSpaceIsATag">#NoSpaceIsATag</a></p>` |
| list of three items, third nested | `<ul>`, `<li data-line="0">`, `<li data-line="1">` containing `<ul><li data-line="2">` |
| `> [!faq]- Folded` + body | `<div class="callout" data-callout="faq" data-callout-fold="-" data-callout-metadata=""><div class="callout-title"><div class="callout-icon"></div><div class="callout-title-inner">Folded</div></div><div class="callout-content">` + body + `</div></div>` |
| `- [x] done task` | `<li class="task-list-item is-checked" data-task="x" data-line="0"><input class="task-list-item-checkbox" type="checkbox" checked data-line="0">done task</li>` inside `<ul class="contains-task-list">` |

`target`, `rel`, `dir`, collapse indicators, bullets, copy buttons, icons, `is-loaded` and
`is-unresolved` are all added after this stage.

## 9. Quirks, limits and open points

Reproduce only if cheap; none is known to be required by the acceptance-set plugins. [L]

- `== spaced ==` is not a highlight, but its closing `==` can pair with a later `==` on a following
  line of the same paragraph, even one written as `\==`.
- A backslash inside inline code in a table cell is kept (`` `a \| b` `` shows the backslash).
- `1. one` / `1. two` / blank / `5. five` is one loose list.
- A footnote `li` carries a negative `data-line`.
- A list item id on a second paragraph of the item is ignored.
- `[[|alias]]` and `[[#]]` produce odd link entries (`link: "|alias"`, `link: "#"`).
- The mermaid diagram's inner SVG markup and class names come from the bundled mermaid build and
  were not studied; let the mermaid library decide. Only the `div.mermaid` replacement is contract.

Not verified in this study:

- Whether themes in the acceptance set (Minimal) still assign `--callout-color` as an `R, G, B`
  triplet for use in their own `rgb()` rules. If so, HakDoc's base stylesheet must not assume either
  format; never parse the variable in script.
- help.obsidian.md was not consulted; section 2 is derived from observation and the bundle only.
- Media-fragment subpaths on audio/video embeds, and PDF keys other than `page` and `height`.
- The exact stripping rules of `stripHeading` beyond the examples in 6.4.
- Behaviour of `rightToLeft`, and of `propertiesInDocument: "source"` (frontmatter shown as code).
- Right-to-left detection rules for table cells beyond "Latin text is `ltr`".
- Whether a UTF-8 BOM shifts offsets (expected not to, as the text is decoded before parsing). [I]
- Mobile-specific differences (the capture was made on the desktop build).
