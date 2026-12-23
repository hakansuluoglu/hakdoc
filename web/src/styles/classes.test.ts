// @vitest-environment node
// Every class name the components put on an element has a rule in the stylesheet, or stands in the
// list below with the reason it needs none. A new class that reaches the page unstyled fails here,
// before anybody has to notice it in a screenshot.
//
// What counts as "emitted": string literals handed to `cls:`, `addClass`, `toggleClass`,
// `createDiv('…')`, `createSpan('…')`, `classList.add`, `className =` under web/src/obsidian,
// web/src/settings and web/src/core (tests and test doubles excluded). The scan reads source text, so
// it does not see names built at run time (`${prefix}-open`, `condition ? 'a' : 'b'` inside `cls:`).
// What counts as "styled": a class selector in web/src/styles/*.css or web/src/styles/core/*.css.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT, STYLES_DIR, stripComments } from './css-test-utils';

const SOURCE_ROOT = path.join(REPO_ROOT, 'web/src');

/** Deliberately without a rule of their own. */
const UNSTYLED: Record<string, string> = {
  // Markers and hooks: read by scripts, by community themes, or by a parent's rule.
  tappable: 'touch hook; behaviour only',
  'has-longpress-menu': 'behaviour marker on the navigation button',
  'mod-receives-events': 'behaviour marker on an embedded frame',
  'node-insert-event': 'its animation lives in obsidian/base/globals/node-inserted.css',
  'cm-s-obsidian': 'hook for community themes; our editor rules key on .markdown-source-view.mod-cm6',
  'obsidian-app': 'body marker for community CSS',
  'is-focused': 'body flag for themes that dim an inactive window; we do not dim',
  'mod-ui': 'marks the header and footer sections of a note for themes',
  'markdown-preview-section': 'second name of the sizer, kept for themes',
  'mod-visible': 'the workspace hides the other groups inline (seams decision 26)',
  'mod-primary': 'new spelling of mod-left; rules use the side classes',
  'is-primary-sidedock-open': 'new spelling of the open flag; nothing is keyed on it',
  'is-secondary-sidedock-open': 'new spelling of the open flag; nothing is keyed on it',
  'mod-top-left-space': 'reserves room for native window buttons; a browser has none',
  'mod-top-right-space': 'reserves room for native window buttons; a browser has none',
  // Structural wrappers that draw nothing.
  'menu-group': 'groups menu items; the separators carry the look',
  'vertical-tab-header-group-container': 'wraps the groups of the settings list',
  'workspace-floating': 'container of floating splits; no box of its own',
  // Kinds whose look is the base rule of the element they sit on.
  'has-submenu': 'the chevron element .menu-item-icon.mod-submenu is what shows',
  'mod-confirmation': 'a confirmation is laid out as any dialog',
  'inline-embed': 'kind of an embed; .markdown-embed carries the look',
  'mod-generic': 'kind of a file embed; .file-embed carries the look',
  'mod-pinned': 'kind of a tab status icon; .workspace-tab-header-status-icon carries the look',
  'mod-list': 'variant of a settings group that looks like the default',
  'edit-block-button': 'styled as .embed-action',
  'metadata-input-checkbox': 'styled as input[type=checkbox]',
  'metadata-input-number': 'styled as .metadata-input',
  'metadata-properties-title': 'text of .metadata-properties-heading, which is styled',
  'setting-delete-hotkey': 'styled as .setting-hotkey-icon',
  // Icon ids that double as classes on the svg.
  'sidebar-toggle-button-icon': 'icon id',
  'tab-frame': 'icon id',
  // Core features: wrappers and markers whose children (or the shared rule of the element) carry the look.
  'command-palette-pinned-item': 'row of the pinned-commands list in settings; laid out as .setting-item',
  'document-search-button': 'styled through .document-search-buttons and the clickable-icon rule',
  'document-search-close-button': 'styled as a clickable icon',
  'hakdoc-agent-answer': 'wrapper of a rendered reply; the Markdown inside carries the look',
  'hakdoc-agent-button-label': 'text of .hakdoc-agent-button, which is styled',
  'hakdoc-agent-change-all': 'wrapper of the accept-all row; its buttons carry the look',
  'hakdoc-agent-change-file': 'wrapper of one changed file; its head and diff carry the look',
  'hakdoc-agent-connect': 'section wrapper; its rows carry the look',
  'hakdoc-agent-connect-row': 'row wrapper inside .hakdoc-agent-connect-rows, which lays the rows out',
  'hakdoc-agent-external': 'section wrapper; head and list carry the look',
  'hakdoc-agent-external-client': 'text inside .hakdoc-agent-external-meta',
  'hakdoc-agent-external-item': 'item wrapper inside .hakdoc-agent-external-list',
  'hakdoc-agent-list': 'screen wrapper; groups and rows carry the look',
  'hakdoc-agent-quick-body': 'wrapper inside the quick-action dialog',
  'hakdoc-agent-quick-form': 'form wrapper inside the quick-action dialog',
  'hakdoc-agent-setup': 'screen wrapper; routes carry the look',
  'hakdoc-agent-setup-steps': 'plain ordered list inside a route',
  'hakdoc-agent-step': 'wrapper of one step; icon and label carry the look',
  'hakdoc-agent-thinking': 'details element styled as .hakdoc-agent-details',
  'hakdoc-agent-try': 'wrapper of the example prompts; the chips carry the look',
  'hakdoc-agent-turn-end': 'wrapper of the end-of-turn notes and actions',
  'hakdoc-agent-turn-who': 'text inside the turn header',
  'is-streaming': 'state marker read by tests and scripts; the spinner element shows the state',
  'mod-undone': 'kind of .hakdoc-agent-end-note, which is styled',
  'mod-diff': 'kind of the file-recovery dialog; the diff lines carry the look',
  'mod-global-search': 'marker on the search view for themes and plugins',
  'mod-selection': 'marker on the word count while a selection is counted',
  'nav-folder-children': 'second name of .tree-item-children, kept for themes',
  'search-result': 'second name of a result group, kept for themes; .tree-item carries the look',
  'search-results-children': 'second name of .tree-item-children in result lists, kept for themes',
  'search-suggest-clear': 'styled as a clickable icon inside the recent-searches panel',
  // Output of a library that brings its own style element.
  MathJax: 'MathJax styles its own output',
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'testing') sourceFiles(full, out);
    } else if (/\.ts$/.test(entry.name) && !/\.(test|type-test)\.ts$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Class names in string literals of the DOM helpers, with one file that emits each. */
function emittedClasses(): Map<string, string> {
  const found = new Map<string, string>();
  const add = (text: string | undefined, file: string): void => {
    for (const name of (text ?? '').split(/\s+/)) {
      // Short bare words are almost always something else caught by the patterns (a tag, a side).
      if (!/^[A-Za-z][\w-]*$/.test(name) || (name.length < 5 && !name.includes('-'))) continue;
      if (!found.has(name)) found.set(name, path.relative(SOURCE_ROOT, file));
    }
  };
  const literals = (text: string): string[] => [...text.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map((m) => m[1] ?? m[2] ?? '');
  for (const dir of ['obsidian', 'settings', 'core']) {
    for (const file of sourceFiles(path.join(SOURCE_ROOT, dir))) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/\bcls:\s*(?:'([^'\n]*)'|"([^"\n]*)"|`([^`$\n]*)`)/g)) add(m[1] ?? m[2] ?? m[3], file);
      for (const m of text.matchAll(/\bcls:\s*\[([^\]\n]*)\]/g)) for (const name of literals(m[1] ?? '')) add(name, file);
      for (const m of text.matchAll(/\.(?:addClass|addClasses|toggleClass|setClass)\(\s*\[?\s*((?:(?:'[^'\n]*'|"[^"\n]*")\s*,?\s*)+)/g)) for (const name of literals(m[1] ?? '')) add(name, file);
      for (const m of text.matchAll(/\.(?:createDiv|createSpan)\(\s*'([^'\n]*)'/g)) add(m[1], file);
      for (const m of text.matchAll(/classList\.(?:add|toggle)\(\s*((?:'[^'\n]*'\s*,?\s*)+)/g)) for (const name of literals(m[1] ?? '')) add(name, file);
      for (const m of text.matchAll(/\bclassName\s*=\s*'([^'\n]*)'/g)) add(m[1], file);
    }
  }
  return found;
}

function styledClasses(): Set<string> {
  const files = [STYLES_DIR, path.join(STYLES_DIR, 'core')].flatMap((dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.css')).map((name) => path.join(dir, name)) : []));
  const css = files.map((file) => stripComments(fs.readFileSync(file, 'utf8'))).join('\n');
  return new Set([...css.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1] as string));
}

describe('classes the components emit', () => {
  const emitted = emittedClasses();
  const styled = styledClasses();

  it('finds the components', () => {
    expect(emitted.size).toBeGreaterThan(300);
    for (const name of ['workspace-tab-header', 'setting-item', 'markdown-preview-view', 'community-item']) expect(emitted.has(name), name).toBe(true);
  });

  it('each have a rule, or a stated reason to have none', () => {
    const missing = [...emitted]
      .filter(([name]) => !styled.has(name) && !(name in UNSTYLED))
      .map(([name, file]) => `.${name}  (${file})`)
      .sort();
    expect(missing).toEqual([]);
  });

  it('keeps the list of exceptions honest', () => {
    // An exception that has since got a rule, or is no longer emitted, is removed from the list.
    const stale = Object.keys(UNSTYLED).filter((name) => styled.has(name) || !emitted.has(name));
    expect(stale).toEqual([]);
  });
});
