// Spec-conformance gate for the seam types (web/src/obsidian/**/internal.ts) and design/seams.md.
//
// The seam interfaces promise "names and arities exactly as observed". This test reads the
// observations straight out of the compat specs (design/compat/*.md) at test time and checks them
// against the interfaces with the TypeScript checker, so a member that is renamed, dropped or given
// another arity fails here, and so does a spec edit the types did not follow. It also checks that
// design/seams.md and the types say the same thing.
//
// Arity rule: the specs give `name/arity` as read from the live object (`Function.length`, which
// stops at the first defaulted parameter). A declared signature fits when
// `required parameters <= observed arity <= declared parameters`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const read = (rel: string): string => fs.readFileSync(path.join(repo, rel), 'utf8');

const PL = read('design/compat/plugin-loader.md');
const ED = read('design/compat/editor.md');
const PS = read('design/compat/plugin-surface.md');
const MD = read('design/compat/markdown.md');
const SEAMS = read('design/seams.md');

// ---------------------------------------------------------------------------------------------
// The types, through the checker
// ---------------------------------------------------------------------------------------------

const internalPath = path.join(here, 'internal.ts');
const OWNER_FILES = ['vault', 'metadata', 'ui', 'workspace', 'markdown', 'editor', 'plugin'].map((owner) =>
  path.join(here, owner, 'internal.ts'),
);

const program = (() => {
  const configPath = path.join(repo, 'web/tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath));
  return ts.createProgram({ rootNames: [internalPath], options: parsed.options });
})();
const checker = program.getTypeChecker();
const rootFile = program.getSourceFile(internalPath)!;
const moduleExports = new Map(
  checker.getExportsOfModule(checker.getSymbolAtLocation(rootFile)!).map((symbol) => [symbol.name, symbol]),
);

function typeByName(name: string): ts.Type {
  let symbol = moduleExports.get(name);
  if (!symbol) throw new Error(`internal.ts exports no type named ${name}`);
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return checker.getDeclaredTypeOfSymbol(symbol);
}

interface Arity {
  min: number;
  max: number;
}

function signatureArity(signature: ts.Signature): Arity {
  let min = 0;
  let max = 0;
  for (const parameter of signature.getParameters()) {
    const declaration = parameter.valueDeclaration;
    const isParameter = declaration !== undefined && ts.isParameter(declaration);
    if (isParameter && declaration.dotDotDotToken) {
      max = Infinity;
      break;
    }
    max += 1;
    const optional = isParameter ? Boolean(declaration.questionToken ?? declaration.initializer) : true;
    if (!optional) min = max;
  }
  return { min, max };
}

interface Member {
  /** `null` when the member is not callable. */
  arities: Arity[] | null;
  type: ts.Type;
}

function memberOfType(type: ts.Type, name: string): Member | undefined {
  const property = checker.getPropertyOfType(type, name);
  if (!property) return undefined;
  const memberType = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(property, rootFile));
  const signatures = memberType.getCallSignatures();
  return { arities: signatures.length > 0 ? signatures.map(signatureArity) : null, type: memberType };
}

/** Looks the member up on each named type in turn (a class implements all of them). */
function member(typeNames: string[], name: string): Member | undefined {
  for (const typeName of typeNames) {
    const found = memberOfType(typeByName(typeName), name);
    if (found) return found;
  }
  return undefined;
}

/** Literal members of a union of string literals. */
function unionMembers(typeName: string): string[] {
  const type = typeByName(typeName);
  const parts = type.isUnion() ? type.types : [type];
  return parts.map((part) => (part.isStringLiteral() ? part.value : `<${checker.typeToString(part)}>`)).sort();
}

/** Declared (not index-signature) property names of a type. */
function propertyNames(typeName: string): string[] {
  return checker.getPropertiesOfType(typeByName(typeName)).map((property) => property.name);
}

// ---------------------------------------------------------------------------------------------
// The specs, as text
// ---------------------------------------------------------------------------------------------

/** Body of the section whose heading line starts with `heading`, up to the next heading of that level or above. */
function section(markdown: string, heading: string): string {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start < 0) throw new Error(`spec has no heading starting with "${heading}"`);
  const level = /^#+/.exec(heading)![0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const match = /^(#+) /.exec(lines[i]!);
    if (match && match[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}

/** Paragraphs, tables and single bullets of a section. */
function blocks(text: string): string[] {
  return text
    .split(/\n[ \t]*\n|\n(?=- )/)
    .map((block) => block.trim())
    .filter(Boolean);
}

/** The one block that matches `pattern`. */
function block(text: string, pattern: RegExp): string {
  const found = blocks(text).filter((candidate) => pattern.test(candidate));
  if (found.length !== 1) throw new Error(`expected exactly one block matching ${pattern}, found ${found.length}`);
  return found[0]!;
}

/** The part of `text` between two markers (either may be omitted). */
function between(text: string, from: RegExp | null, to: RegExp | null): string {
  let out = text;
  if (from) {
    const match = from.exec(out);
    if (!match) throw new Error(`marker ${from} not found`);
    out = out.slice(match.index + match[0].length);
  }
  if (to) {
    const match = to.exec(out);
    if (!match) throw new Error(`marker ${to} not found`);
    out = out.slice(0, match.index);
  }
  return out;
}

/** Code spans that are not inside a prose parenthesis: `a` (see `b`) yields only `a`. */
function codeSpans(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close < 0) break;
      if (depth === 0) out.push(text.slice(i + 1, close));
      i = close + 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    i += 1;
  }
  return out;
}

/** First-column cells of a markdown table (header and rule rows dropped). */
function firstColumn(table: string): string[] {
  return table
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) => line.split('|')[1]!.trim());
}

type Observation =
  | { kind: 'property'; name: string }
  | { kind: 'method'; name: string }
  | { kind: 'arity'; name: string; arity: number }
  | { kind: 'call'; name: string; required: number; total: number | null };

/** Reads one code span as an observation: `name`, `name/2`, or `name(a, b?)` (a leading `x.` is dropped). */
function observation(code: string): Observation | null {
  const text = code.replace(/^(?:static|get|getter)\s+/, '').trim();
  let match = /^([A-Za-z_$][\w$]*)\/(\d+)$/.exec(text);
  if (match) return { kind: 'arity', name: match[1]!, arity: Number(match[2]) };
  match = /^(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)\((.*)\)$/.exec(text);
  if (match) {
    const list = match[2]!.trim();
    if (list === '...' || list === '…') return { kind: 'method', name: match[1]! };
    const parameters = list === '' ? [] : list.split(',').map((parameter) => parameter.trim());
    const required = parameters.filter((parameter) => !/[?=]|^\.\.\./.test(parameter)).length;
    const total = parameters.some((parameter) => parameter.startsWith('...')) ? null : parameters.length;
    return { kind: 'call', name: match[1]!, required, total };
  }
  if (/^[A-Za-z_$][\w$]*$/.test(text)) return { kind: 'property', name: text };
  return null;
}

function observations(text: string, skip: readonly string[] = []): Observation[] {
  const out: Observation[] = [];
  for (const code of codeSpans(text)) {
    const found = observation(code);
    if (found && !skip.includes(found.name)) out.push(found);
  }
  return out;
}

/** Problems of `typeNames` against the observations; empty when the contract fits. */
function problems(typeNames: string[], observed: Observation[]): string[] {
  const out: string[] = [];
  const where = typeNames.join(' & ');
  for (const item of observed) {
    const found = member(typeNames, item.name);
    if (!found) {
      out.push(`${where}: missing \`${item.name}\``);
      continue;
    }
    if (item.kind === 'property') continue;
    if (!found.arities) {
      out.push(`${where}: \`${item.name}\` is observed as a method but declared as a non-callable member`);
      continue;
    }
    if (item.kind === 'method') continue;
    const fits =
      item.kind === 'arity'
        ? found.arities.some((arity) => arity.min <= item.arity && item.arity <= arity.max)
        : found.arities.some((arity) => arity.min <= item.required && (item.total === null || item.total <= arity.max));
    if (!fits) {
      const declared = found.arities.map((arity) => `${arity.min}..${arity.max}`).join(' | ');
      const wanted = item.kind === 'arity' ? `/${item.arity}` : `(${item.required} required, ${item.total ?? 'n'} listed)`;
      out.push(`${where}: \`${item.name}\` observed ${wanted}, declared with ${declared} parameters`);
    }
  }
  return out;
}

function expectFits(typeNames: string[], text: string, skip: readonly string[] = []): void {
  const observed = observations(text, skip);
  if (process.env.SEAMS_SPEC_DEBUG) console.log(`${typeNames.join(' & ')} <- ${observed.map((item) => (item.kind === 'arity' ? `${item.name}/${item.arity}` : item.kind === 'call' ? `${item.name}(${item.required},${item.total})` : item.name)).join(' ')}`);
  // A rule that extracts nothing would pass vacuously after a spec rewrite.
  expect(observed.length, `no observation extracted for ${typeNames.join(' & ')}`).toBeGreaterThan(0);
  expect(problems(typeNames, observed)).toEqual([]);
}

/** Keys of an object-literal shape quoted in a spec, e.g. `{id, icon, title}` or `{scope, key: null}`. */
function shapeKeys(literal: string): string[] {
  return literal
    .replace(/^\{|\}$/g, '')
    .split(',')
    .map((entry) => /^\s*(?:get\s+)?([A-Za-z_$][\w$]*)/.exec(entry)?.[1])
    .filter((key): key is string => Boolean(key));
}

// ---------------------------------------------------------------------------------------------
// plugin-loader.md
// ---------------------------------------------------------------------------------------------

describe('seam types against plugin-loader.md', () => {
  it('§4.2 / §6.1 app.plugins', () => {
    const s61 = section(PL, '### 6.1 ');
    expectFits(['PluginManager', 'PluginManagerBoot'], firstColumn(block(s61, /^\| Property/)).join(', '));
    expectFits(['PluginManager', 'PluginManagerBoot'], between(block(s61, /^Methods:/), null, /It is an/));
    expectFits(['PluginManager', 'PluginManagerBoot'], firstColumn(block(section(PL, '### 4.2 '), /^\| Method/)).join(', '));
    expect(shapeKeys('{repo, version, manifest}').filter((key) => !member(['PluginUpdate'], key))).toEqual([]);
  });

  it('§6.2 app.commands and §5.4 command fields', () => {
    const s62 = section(PL, '### 6.2 ');
    expectFits(['CommandManager'], between(block(s62, /^Own:/), null, /Event:/));
    expectFits(['CommandManager'], firstColumn(block(s62, /^\| Method/)).join(', '));
    expectFits(['CommandInternal'], block(section(PL, '### 5.4 '), /^Fields the host reads/));
  });

  it('§6.3 app.setting and the setting-tab base class', () => {
    const s63 = section(PL, '### 6.3 ');
    expectFits(['SettingModal'], block(s63, /^Relevant own properties/));
    expectFits(['SettingModal'], firstColumn(block(s63, /^\| Method/)).join(', '));
    expectFits(['PluginSettingTabInternal'], between(block(s63, /^A plugin's tab:/), null, /; in 1\.15\.1/), [
      'PluginSettingTab',
      'addSettingTab',
    ]);
    expectFits(['SettingTabInternal'], block(s63, /^- The base constructor also sets/), ['null', 'addSettingTab']);
    expectFits(['SettingTabInternal'], block(s63, /^- Other base members:/));
    expectFits(['SettingModal'], '`refreshSearch()`, `refreshCurrentPage(tab)`');
    expect(block(s63, /^- Base `update\(\)` does:/)).toContain('`setting.refreshSearch()`, `setting.refreshCurrentPage(this)`');
  });

  it('§6.4 app.internalPlugins, the wrapper, the instance and the core ids', () => {
    const s64 = section(PL, '### 6.4 ');
    expectFits(['InternalPluginManager', 'InternalPluginManagerBoot'], between(block(s64, /^Own:/), null, /Event:/));
    expectFits(['InternalPluginWrapper'], between(block(s64, /^Wrapper \(a/), null, /Core plugin\s+data/));
    expectFits(['InternalPluginInstance'], block(s64, /^Instance:/));

    // "`global-search` has `openGlobalSearch/1`, `getGlobalSearchQuery/0`; `daily-notes` has …"
    const selected = between(block(s64, /Selected instance methods/), /Selected instance methods\s+seen live:/, /The full list/);
    const perPlugin = [...selected.matchAll(/`([a-z-]+)` has\s+((?:`[\w$]+\/\d+`(?:,\s*)?)+)/g)];
    expect(perPlugin.length).toBeGreaterThanOrEqual(7);
    const instanceMembers = typeByName('CorePluginInstanceMembers');
    const out: string[] = [];
    for (const [, id, list] of perPlugin) {
      const entry = memberOfType(instanceMembers, id!);
      if (!entry) {
        out.push(`CorePluginInstanceMembers: missing '${id}'`);
        continue;
      }
      for (const item of observations(list!)) {
        const found = memberOfType(entry.type, item.name);
        if (!found?.arities) out.push(`CorePluginInstanceMembers['${id}']: missing method \`${item.name}\``);
        else if (item.kind === 'arity' && !found.arities.some((arity) => arity.min <= item.arity && item.arity <= arity.max)) {
          out.push(`CorePluginInstanceMembers['${id}'].${item.name}: observed /${item.arity}`);
        }
      }
    }
    expect(out).toEqual([]);

    // Core ids, the default-on ones marked with `*`.
    const ids = [...between(block(s64, /^Core ids present/), /marked `\*`:/, null).matchAll(/`([a-z-]+)`(\*)?/g)];
    expect(ids).toHaveLength(30);
    expect(unionMembers('CorePluginId')).toEqual(ids.map((match) => match[1]!).sort());
    expect(unionMembers('CorePluginDefaultOnId')).toEqual(ids.filter((match) => match[2]).map((match) => match[1]!).sort());
  });

  it('§6.5 app.customCss', () => {
    expectFits(['CustomCss'], between(section(PL, '### 6.5 '), /Own:/, /Related event/));
  });

  it('§6.6 app.hotkeyManager', () => {
    expectFits(['HotkeyManager', 'HotkeyManagerBoot'], between(section(PL, '### 6.6 '), /Own:/, /File:/));
  });

  it('§6.7 app.viewRegistry and app.embedRegistry', () => {
    const s67 = section(PL, '### 6.7 ');
    expectFits(['ViewRegistry'], between(block(s67, /^`viewRegistry`:/), /^`viewRegistry`:/, /Events:/));
    expectFits(['EmbedRegistry'], between(block(s67, /^`embedRegistry`:/), /^`embedRegistry`:/, /Duplicate/));
  });

  it('§6.8 app.metadataTypeManager', () => {
    const s68 = section(PL, '### 6.8 ');
    expectFits(['MetadataTypeManager', 'MetadataTypeManagerBoot'], between(s68, /Own \(live\):/, /Event:/));
    expect(shapeKeys('{name, widget}').filter((key) => !member(['PropertyInfo'], key))).toEqual([]);
    expect(s68).toContain('`{type, icon, name(), validate/1, render/3}`');
    expectFits(['PropertyTypeWidget'], '`type`, `icon`, `name/0`, `validate/1`, `render/3`, `reservedKeys`');
    expect(s68).toContain('`{expected, inferred}`');
  });

  it('§6.9 members of app itself', () => {
    const s69 = section(PL, '### 6.9 ');
    expectFits(['AppDom'], between(block(s69, /^- `app\.dom`:/), /`app\.dom`:/, null));
    expectFits(['StatusBar'], between(block(s69, /^- `app\.statusBar`:/), /`app\.statusBar`:/, null));
    expectFits(['AppCli'], between(block(s69, /^- `app\.cli`/), /`app\.cli`/, /HakDoc needs/), ['Map']);
    expect(shapeKeys('{handler, description, flags}').filter((key) => !member(['CliHandlerEntry'], key))).toEqual([]);
    // `appMenuBarManager` exists on desktop only (the spec says so in the same sentence).
    expectFits(['AppInternal'], between(block(s69, /^- Other own properties present/), /\(live\):/, /\. Kanban and Calendar/), [
      'appMenuBarManager',
    ]);
    expectFits(['AppInternal'], between(block(s69, /^- Notable `App` methods/), /\(live\):/, null));
    expectFits(['AppInternal'], '`appId`, `isMobile`, `lastEvent`, `statusBar`, `cli`, `dom`');
    expectFits(['AppInternal'], block(s69, /^- `app\.loadLocalStorage\(key\)`/).split(':')[0]! + ', `saveLocalStorage(key, value)`');
    expectFits(['FoldManager'], '`load(file)`, `save(file, foldInfo)`');
    expect(block(s69, /^- Other own properties present/)).toContain('`load(file)` returning the');
  });

  it('§6.10 app.vault', () => {
    const s610 = section(PL, '### 6.10 ');
    const others = block(s610, /^- Other undocumented vault members/);
    expectFits(['VaultInternal', 'VaultBoot'], between(others, /\(live\):/, /Vault event names/));
    expectFits(['VaultInternal'], '`configDir`, `config`, `getConfig(key)`, `setConfig(key, value)`');

    const events = observationsNames(between(others, /Vault event names registered at runtime:/, null));
    expect(events).toHaveLength(9);
    expect(events.filter((name) => !propertyNames('VaultEventMap').includes(name))).toEqual([]);

    const appearance = observationsNames(between(block(s610, /^- `vault\.setConfig/), /The appearance keys are exactly \(static\):/, null));
    expect(appearance).toHaveLength(15);
    expect(unionMembers('AppearanceConfigKey')).toEqual([...appearance].sort());

    // Every key with a built-in default is a declared key of VaultConfig, except the two that live in
    // their own files (vault-format.md §1.2: `hotkeys`, `types`).
    const defaults = observationsNames(between(block(s610, /^- Defaults \(static\):/), /\(static\):/, null)).filter(
      (name) => name !== 'hotkeys' && name !== 'types',
    );
    expect(defaults.length).toBeGreaterThan(50);
    expect(defaults.filter((name) => !propertyNames('VaultConfig').includes(name))).toEqual([]);
  });

  it('§6.11 app.workspace, the ribbon and the protocol handler', () => {
    const s611 = section(PL, '### 6.11 ');
    expectFits(['WorkspaceInternal'], between(block(s611, /^Own properties \(live\):/), /\(live\):/, null));
    expectFits(['WorkspaceRibbonInternal'], between(block(s611, /^- `leftRibbon`:/), /`leftRibbon`:/, null));
    expectFits(['ProtocolHandler'], between(block(s611, /^- \*\*`protocolHandler`\*\*/), /\(singular\):/, /In 1\.15\.1/), ['Events', 'Map']);
    expectFits(['WorkspaceInternal'], between(block(s611, /^- Undocumented members plugins use/), /\(plugins\):/, /and their/), [
      'unregister',
    ]);
    // "…and their `unregister…` twins."
    expectFits(
      ['WorkspaceInternal'],
      '`unregisterHoverLinkSource/1`, `unregisterEditorExtension/1`, `unregisterObsidianProtocolHandler/2`, `unsetActiveEditor(owner)`',
    );
    expect(block(s611, /^- `activeEditor`:/)).toContain('`unsetActiveEditor(owner)`');

    const events = [...between(block(s611, /^- Event names registered at runtime/), /\(live\):/, null).matchAll(/`([^`]+)`/g)].map(
      (match) => match[1]!,
    );
    expect(events).toHaveLength(23);
    expect(events.filter((name) => !propertyNames('WorkspaceEventMap').includes(name))).toEqual([]);

    // Shapes quoted in §4.4 and §5.3.
    expect(PL).toContain('`{pluginId: app.plugins.loadingPluginId, callback}`');
    expect(shapeKeys('{pluginId, callback}').filter((key) => !member(['LayoutReadyCallback'], key))).toEqual([]);
    expect(PL).toContain('`{id, icon, title, callback, hidden, buttonEl}`');
    expect(shapeKeys('{id, icon, title, callback, hidden, buttonEl}').filter((key) => !member(['RibbonItem'], key))).toEqual([]);
    expect(PL).toContain('`{suggests, currentSuggest}`');
    expect(shapeKeys('{suggests, currentSuggest}').filter((key) => !member(['EditorSuggestManager'], key))).toEqual([]);
  });

  it('§6.12 app.keymap, app.scope and the Keymap statics', () => {
    const s612 = section(PL, '### 6.12 ');
    const keymap = block(s612, /^`app\.keymap`:/);
    expectFits(['KeymapInternal'], between(keymap, /`app\.keymap`:/, /Static helpers/));
    expectFits(['KeymapStatics'], between(keymap, /\(live\):/, null));
    const scope = block(s612, /^`app\.scope` is the root/);
    expectFits(['ScopeInternal'], between(scope, /`Scope`:/, /A handler returned/));
    expect(scope).toContain('`{scope, modifiers, key, func}`');
    expect(shapeKeys('{scope, modifiers, key, func}').filter((key) => !member(['KeymapEventHandlerInternal'], key))).toEqual([]);
  });

  it('§5.1-§5.3 Component, Events, Plugin', () => {
    const s51 = section(PL, '### 5.1 ');
    expectFits(['ComponentInternal'], between(block(s51, /^Own state:/), null, /All static/));
    expectFits(['ComponentInternal'], firstColumn(block(s51, /^\| Member/)).join(', '));
    const events = block(s51, /^`Events` \(base of most managers\)/);
    expectFits(['EventsInternal'], '`on(name, fn, ctx)`, `off(name, fn)`, `offref(ref)`, `trigger(name, ...args)`, `tryTrigger(ref, args)`, `_`');
    for (const quoted of ['`on(name, fn, ctx)`', '`off(name, fn)`', '`offref(ref)`', '`trigger(name, ...args)`', '`tryTrigger(ref, args)`']) {
      expect(events).toContain(quoted);
    }
    expect(s51).toContain('`{e, name, fn, ctx}`');
    expect(shapeKeys('{e, name, fn, ctx}').filter((key) => !member(['EventRefInternal'], key))).toEqual([]);

    expectFits(['PluginInternal'], between(block(section(PL, '### 5.2 '), /^- Own properties after/), /\(live\):/, null));
    const s53 = section(PL, '### 5.3 ');
    expectFits(['PluginInternal'], firstColumn(block(s53, /^\| Method/)).join(', '));
    expectFits(['PluginInternal'], '`loadCSS()`, `onUserEnable()`, `loadData()`, `saveData(data)`');
  });

  it('§5.3 post-processor context and Appendix A registry statics', () => {
    const details = block(section(PL, '### 5.3 '), /^- \*\*Post processors\.\*\*/);
    expectFits(['MarkdownPostProcessorContextInternal'], between(details, /has the keys/, /\(live; the last five/));
    const statics = block(section(PL, '## Appendix A'), /^`MarkdownPreviewRenderer` additionally exposes/);
    expectFits(['MarkdownPostProcessorRegistry'], between(statics, /static members/, null));
  });
});

/** Names of the plain-identifier (or dashed) code spans of a text. */
function observationsNames(text: string): string[] {
  return codeSpans(text).filter((code) => /^[A-Za-z_$][\w$:-]*$/.test(code));
}

// ---------------------------------------------------------------------------------------------
// editor.md, markdown.md
// ---------------------------------------------------------------------------------------------

describe('seam types against editor.md and markdown.md', () => {
  it('ED §2.7 undocumented Editor members', () => {
    const bullets = blocks(section(ED, '### 2.7 ')).filter((candidate) => candidate.startsWith('- '));
    expect(bullets.length).toBeGreaterThanOrEqual(9);
    const instance = bullets.filter((bullet) => !bullet.startsWith('- static:'));
    // "Implement the ones in bold first": those are required of EditorInternal itself.
    const bold = instance.flatMap((bullet) => [...bullet.matchAll(/\*\*(`[^`]+`)\*\*/g)].map((match) => match[1]!));
    expect(bold.length).toBeGreaterThanOrEqual(9);
    expectFits(['EditorInternal'], bold.join(', '));
    // Label words such as "own/instance:" are not code, so every remaining span is a member.
    for (const bullet of instance) expectFits(['EditorInternal', 'EditorInternalOnDemand'], bullet, ['EditorPosition']);
    expectFits(['EditorStatics'], between(block(section(ED, '### 2.7 '), /^- static:/), /static:/, null));
  });

  it('ED §3.1 MarkdownView', () => {
    const s31 = section(ED, '### 3.1 ');
    expectFits(['MarkdownViewInternal'], between(block(s31, /^Own properties after construction/), /\):/, null));
    const rows = firstColumn(block(s31, /^\| member/));
    expectFits(['MarkdownViewInternal'], rows.filter((row) => !row.includes('static')).join(', '));
    expectFits(['MarkdownViewStatics'], rows.filter((row) => row.includes('static')).join(', '));
  });

  it('ED §3.2 the edit component', () => {
    const s32 = section(ED, '### 3.2 ');
    expectFits(['MarkdownEditorComponent'], between(block(s32, /^A `Component`\. Own properties/), /\(verified: live\):/, null));
    expectFits(['MarkdownEditorComponent'], between(block(s32, /^Methods plugins call/), /\):/, null));
    expectFits(['MarkdownEditorComponent'], between(block(s32, /^- `buildLocalExtensions\(\)`/), null, null));
    expectFits(['MarkdownEditorComponent'], '`highlightSearchMatches(ranges, scroll = true, moveCursor = true, replaceSameClass = true)`');
  });

  it('ED §3.3-§3.4 active editor and workspace events', () => {
    const s33 = section(ED, '### 3.3 ');
    expect(s33).toContain('`_activeEditor`');
    expect(s33).toContain('`workspace.unsetActiveEditor(info?)`');
    expectFits(['WorkspaceInternal'], '`_activeEditor`, `activeEditor`, `unsetActiveEditor(info?)`');
    const events = firstColumn(block(section(ED, '### 3.4 '), /^\| event/))
      .map((cell) => /`([^`]+)`/.exec(cell)![1]!)
      .filter((name) => name !== 'codemirror'); // "no longer exists"
    expect(events).toHaveLength(6);
    expect(events.filter((name) => !propertyNames('WorkspaceEventMap').includes(name))).toEqual([]);
    expectFits(['WorkspaceInternal'], '`iterateCodeMirrors(cb)`');
    expectFits(['PluginInternal'], '`registerCodeMirror(cb)`');
  });

  it('ED §3.6 the markdown embed and the owner object Kanban passes', () => {
    const s36 = section(ED, '### 3.6 ');
    expectFits(['MarkdownEmbed'], between(block(s36, /^Host embed object members relevant here/), /\(verified: static\):/, /; on `load` it/), [
      'null',
    ]);
    const owner = /`(\{app, showSearch, toggleMode,[^`]+\})`/.exec(s36);
    expect(owner).not.toBeNull();
    expect(shapeKeys(owner![1]!).filter((key) => !member(['MarkdownEditorOwner'], key))).toEqual([]);
    expect(shapeKeys(owner![1]!)).toHaveLength(10);
  });

  it('ED §4.3 suggests and §4.5 fold manager', () => {
    const s43 = section(ED, '### 4.3 ');
    const base = block(s43, /^Class hierarchy:/);
    expectFits(['PopoverSuggestInternal'], between(base, /Base members \(verified: static\):/, /`EditorSuggest` adds/));
    expectFits(['EditorSuggestInternal'], between(base, /`EditorSuggest` adds/, /and prevents default/), ['EditorSuggestContext', 'null']);
    expect(base).toContain('`context: EditorSuggestContext | null`, `limit = 100`');
    expectFits(['EditorSuggestInternal'], '`context`, `limit`, `trigger(editor, file, typed)`, `showSuggestions(list)`, `onTrigger(cursor, editor, file)`');
    expectFits(['EditorSuggestManager'], '`trigger(editor, file, typed)`, `suggests`, `currentSuggest`, `addSuggest/1`, `removeSuggest/1`');
    expect(s43).toContain('`workspace.editorSuggest.trigger(editor, file, typed)`');
    const fold = block(section(ED, '### 4.5 '), /^- Fold persistence:/);
    expectFits(['FoldManager'], between(fold, /through `app\.foldManager` \(/, /\); an info with no folds/));
    expectFits(['FoldInfo'], '`folds`, `lines`');
  });

  it('MD §5.2 post-processor context keys', () => {
    expectFits(['MarkdownPostProcessorContextInternal'], firstColumn(block(section(MD, '### 5.2 '), /^\| Key/)).join(', '));
  });
});

// ---------------------------------------------------------------------------------------------
// plugin-surface.md: what the acceptance plugins touch
// ---------------------------------------------------------------------------------------------

/** Resolves a dotted path (with optional `["key"]` indexing) from a type; returns the first missing segment. */
function missingSegment(start: ts.Type, dotted: string): string | null {
  let type = start;
  const segments = dotted.replace(/\[["']?([^\]"']+)["']?\]/g, '.[$1]').split('.');
  for (const segment of segments) {
    type = checker.getNonNullableType(type);
    const indexed = segment.startsWith('[');
    const name = indexed ? segment.slice(1, -1) : segment;
    const property = checker.getPropertyOfType(type, name);
    if (property) {
      type = checker.getTypeOfSymbolAtLocation(property, rootFile);
      continue;
    }
    const index = type.getStringIndexType();
    // `plugins.plugins.dataview.api`: what a community plugin instance carries is that plugin's business.
    if (index) {
      if (index.flags & ts.TypeFlags.Unknown) return null;
      if (checker.typeToString(index) === 'Plugin') return null;
      type = index;
      continue;
    }
    return segment;
  }
  return null;
}

function generated(markdown: string, tag: string): string {
  return between(markdown, new RegExp(`<!--GEN:${tag}-->`), new RegExp(`<!--/GEN:${tag}-->`));
}

describe('seam types against plugin-surface.md', () => {
  const app = typeByName('AppInternal');

  it('§4.5 every app.* member outside the public typings exists on AppInternal', () => {
    const rows = firstColumn(generated(PS, 'app:internal').trim()).map((cell) => cell.replace(/`/g, '').replace(/^app\./, ''));
    expect(rows).toHaveLength(34);
    expect(rows.filter((row) => missingSegment(app, row) !== null)).toEqual([]);
  });

  it('§4.5 the longer chains into internals resolve', () => {
    const chains = [...generated(PS, 'app:chains').matchAll(/`([^`]+)`/g)]
      .map((match) => match[1]!.replace(/^app\./, ''))
      // Style Settings' `app.classList.*` is `document.body` under a local name, not the App.
      .filter((chain) => !chain.startsWith('classList.'))
      // Typed on `FileSystemAdapter` only; both callers guard it with `instanceof FileSystemAdapter`,
      // "so the web adapter does not need it" (same section).
      .filter((chain) => chain !== 'vault.adapter.getBasePath');
    expect(section(PS, '### 4.5 ')).toMatch(/`app\.vault\.adapter\.getBasePath`[^\n]*is typed, but only on `FileSystemAdapter`/);
    expect(chains.length).toBeGreaterThan(40);
    const missing = chains.map((chain) => [chain, missingSegment(app, chain)] as const).filter(([, segment]) => segment !== null);
    expect(missing).toEqual([]);
  });

  it('§4.5 literal arguments are accepted and the core plugin ids exist', () => {
    const ids = [...generated(PS, 'app:pluginids').matchAll(/`([a-z-]+)`/g)].map((match) => match[1]!);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => !unionMembers('CorePluginId').includes(id))).toEqual([]);
    expect(ids.filter((id) => !propertyNames('CorePluginInstanceMembers').includes(id))).toEqual([]);
    const configKeys = [...generated(PS, 'app:args').matchAll(/vault\.getConfig\((\w+)\)/g)].map((match) => match[1]!);
    expect(configKeys.length).toBeGreaterThanOrEqual(8);
    expect(configKeys.filter((key) => !propertyNames('VaultConfig').includes(key))).toEqual([]);
  });

  it('§4.5 well-known untyped names are typed somewhere', () => {
    const everywhere = [
      'AppInternal',
      'VaultInternal',
      'HttpAdapter',
      'MetadataCacheInternal',
      'MetadataTypeManager',
      'WorkspaceInternal',
      'WorkspaceLeafInternal',
      'ViewRegistry',
      'EditorInternal',
      'MarkdownViewInternal',
      'ComponentInternal',
      'CommandManager',
      'InternalPluginManager',
      'SettingModal',
    ];
    // The spec gives these two by name only, with no receiver (they are not `app.*` members).
    const receiverUnknown = ['isAttached', 'setCollapsed'];
    const probes = [...generated(PS, 'app:probes').matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
    expect(probes.length).toBeGreaterThan(25);
    expect(probes.filter((name) => !receiverUnknown.includes(name) && !member(everywhere, name))).toEqual([]);
  });

  it('§4.3 / §5 instance-level internals', () => {
    const untyped = generated(PS, 'this:untyped');
    for (const quoted of ['`_loaded` (Kanban)', '`suggestEl` (Kanban)', '`updatePosition` (Kanban)']) expect(untyped).toContain(quoted);
    expectFits(['ComponentInternal'], '`_loaded`');
    expectFits(['EditorSuggestInternal'], '`suggestEl`, `updatePosition(force)`');
    expectFits(['WorkspaceLeafInternal'], '`id`, `detach()`, `setViewState(viewState, eState)`');
    expectFits(['EditorInternal'], '`cm`');
    expectFits(['PluginSettingTabInternal'], '`containerEl`, `app`, `update()`, `refreshDomState()`');
  });

  it('§4.6 / §5 host events that are not in the typings', () => {
    expect(section(PS, '## 5. ')).toMatch(/`layout-ready` on the workspace/);
    expect(section(PS, '## 5. ')).toMatch(/`hover-link` on the workspace/);
    expect(['layout-ready', 'hover-link'].filter((name) => !propertyNames('WorkspaceEventMap').includes(name))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// design/seams.md against the types
// ---------------------------------------------------------------------------------------------

/** Where the members named with a table-row prefix are declared. Longest prefix wins. */
const ROW_PREFIXES: Array<[prefix: string, types: string[]]> = [
  ['app.vault.adapter.', ['HttpAdapter']],
  ['app.vault.', ['VaultInternal']],
  ['app.fileManager.', ['FileManagerInternal']],
  ['app.metadataCache.', ['MetadataCacheInternal']],
  ['app.metadataTypeManager.', ['MetadataTypeManager']],
  ['Modal#', ['ModalInternal']],
  ['Menu#', ['MenuInternal']],
  ['PopoverSuggest#', ['PopoverSuggestInternal']],
  ['app.workspace.leftRibbon.', ['WorkspaceRibbonInternal']],
  ['WorkspaceLeaf#', ['WorkspaceLeafInternal']],
  ['ItemView#', ['ItemViewHeader']],
  ['app.workspace.protocolHandler.', ['ProtocolHandler']],
  ['app.workspace.editorSuggest.', ['EditorSuggestManager']],
  ['app.workspace.', ['WorkspaceInternal']],
  ['app.viewRegistry.', ['ViewRegistry']],
  ['app.statusBar.', ['StatusBar']],
  ['app.dragManager.', ['DragManager']],
  ['app.mobileNavbar.', ['MobileNavbar']],
  ['app.mobileTabSwitcher.', ['MobileTabSwitcher']],
  ['app.mobileQuickActions.', ['MobileQuickActions']],
  ['app.mobileToolbar.', ['MobileToolbar']],
  ['ctx.', ['MarkdownPostProcessorContextInternal']],
  ['MarkdownPreviewRenderer.', ['MarkdownPostProcessorRegistry']],
  ['app.embedRegistry.', ['EmbedRegistry']],
  ['MarkdownPreviewView#', ['MarkdownPreviewViewInternal']],
  ['app.foldManager.', ['FoldManager']],
  ['Editor#', ['EditorInternal']],
  ['Editor.', ['EditorStatics']],
  ['editMode.', ['MarkdownEditorComponent']],
  ['MarkdownView#', ['MarkdownViewInternal']],
  ['MarkdownView.', ['MarkdownViewStatics']],
  ['embedByExtension.md(…).', ['MarkdownEmbed']],
  ['EditorSuggest#', ['EditorSuggestInternal']],
  ['Command.', ['CommandInternal']],
  ['app.commands.', ['CommandManager']],
  ['app.hotkeyManager.', ['HotkeyManager']],
  ['Plugin#', ['PluginInternal']],
  ['app.plugins.', ['PluginManager']],
  ['app.internalPlugins.plugins[id].instance.', ['InternalPluginInstance']],
  ['app.internalPlugins.plugins[id].', ['InternalPluginWrapper']],
  ['app.internalPlugins.', ['InternalPluginManager']],
  ['SettingTab#', ['SettingTabInternal']],
  ['PluginSettingTab#', ['PluginSettingTabInternal']],
  ['app.setting.', ['SettingModal']],
  ['app.customCss.', ['CustomCss']],
  ['app.cli.', ['AppCli']],
  ['app.dom.', ['AppDom']],
  ['EventRef.', ['EventRefInternal']],
  ['Events#', ['EventsInternal']],
  ['Component#', ['ComponentState', 'ComponentInternal']],
  ['KeymapEventHandler.', ['KeymapEventHandlerInternal']],
  ['Scope#', ['ScopeInternal']],
  ['Keymap.', ['KeymapStatics']],
  ['app.keymap.', ['KeymapInternal']],
  ['app.', ['AppOwnMembers', 'AppInternal']],
];

interface SeamRow {
  /** Prefix as written, e.g. `app.vault.`. */
  prefix: string;
  types: string[];
  names: string[];
  loadPath: boolean;
}

function seamRows(): SeamRow[] {
  const out: SeamRow[] = [];
  for (const line of generated(SEAMS, 'seam-tables').split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    const memberCell = cells[1]!;
    const first = /^`([^`]+)`/.exec(memberCell)![1]!;
    const entry = [...ROW_PREFIXES].sort((a, b) => b[0].length - a[0].length).find(([prefix]) => first.startsWith(prefix));
    if (!entry) throw new Error(`seams.md row with an unknown prefix: ${first}`);
    const [prefix, types] = entry;
    const names = memberCell.includes('name-only:')
      ? [...memberCell.slice(memberCell.indexOf('name-only:')).matchAll(/`([^`]+)`/g)].map((match) => match[1]!)
      : [first.slice(prefix.length)];
    out.push({ prefix, types, names: names.map((name) => name.replace(/\(\)$/, '')), loadPath: cells[5]!.startsWith('yes') });
  }
  return out;
}

interface DeclaredMember {
  typeName: string;
  name: string;
  loadPath: boolean;
}

/** Members written out in the interfaces of the seam files (not inherited ones), with their LOAD PATH mark. */
function declaredMembers(typeNames: Set<string>): DeclaredMember[] {
  const out: DeclaredMember[] = [];
  for (const file of [internalPath, ...OWNER_FILES]) {
    const source = program.getSourceFile(file)!;
    for (const statement of source.statements) {
      if (!ts.isInterfaceDeclaration(statement) || !typeNames.has(statement.name.text)) continue;
      const seen = new Set<string>();
      for (const element of statement.members) {
        if (!element.name || !(ts.isIdentifier(element.name) || ts.isStringLiteral(element.name))) continue;
        const name = element.name.text;
        const comment = source.text.slice(element.getFullStart(), element.getStart(source));
        const loadPath = comment.includes('LOAD PATH');
        if (seen.has(name)) continue; // overloads share one row
        seen.add(name);
        out.push({ typeName: statement.name.text, name, loadPath });
      }
    }
  }
  return out;
}

describe('event maps against the official typings', () => {
  const official = program.getSourceFiles().find((source) => /node_modules\/obsidian\/obsidian\.d\.ts$/.test(source.fileName))!;
  const officialExports = new Map(checker.getExportsOfModule(checker.getSymbolAtLocation(official)!).map((symbol) => [symbol.name, symbol]));

  /** Parameter types of the listener in the official `on(name, callback)` overload for `name`, if there is one. */
  function officialListener(className: string, name: string): Array<{ type: ts.Type; optional: boolean }> | undefined {
    const classType = checker.getDeclaredTypeOfSymbol(officialExports.get(className)!);
    const on = checker.getTypeOfSymbolAtLocation(checker.getPropertyOfType(classType, 'on')!, rootFile);
    for (const signature of on.getCallSignatures()) {
      const [first, second] = signature.getParameters();
      const firstType = checker.getTypeOfSymbolAtLocation(first!, rootFile);
      if (!firstType.isStringLiteral() || firstType.value !== name) continue;
      const callback = checker.getTypeOfSymbolAtLocation(second!, rootFile).getCallSignatures()[0]!;
      return callback.getParameters().map((parameter) => ({
        type: checker.getTypeOfSymbolAtLocation(parameter, rootFile),
        optional: Boolean((parameter.valueDeclaration as ts.ParameterDeclaration | undefined)?.questionToken),
      }));
    }
    return undefined;
  }

  it('gives every public event the official argument list, at least as wide', () => {
    const maps: Array<[map: string, className: string, publicCount: number]> = [
      ['WorkspaceEventMap', 'Workspace', 17],
      ['VaultEventMap', 'Vault', 4],
      ['MetadataCacheEventMap', 'MetadataCache', 4],
    ];
    const out: string[] = [];
    for (const [map, className, publicCount] of maps) {
      let found = 0;
      for (const property of checker.getPropertiesOfType(typeByName(map))) {
        const listener = officialListener(className, property.name);
        if (!listener) continue;
        found += 1;
        const tuple = checker.getTypeOfSymbolAtLocation(property, rootFile) as ts.TupleTypeReference;
        const elements = checker.getTypeArguments(tuple);
        const flags = tuple.target.elementFlags ?? [];
        // Extra trailing arguments are fine when optional (`css-change` carries Style Settings' own object).
        const extra = flags.slice(listener.length);
        if (elements.length < listener.length || !extra.every((flag) => flag & ts.ElementFlags.Optional)) {
          out.push(`${map}['${property.name}']: ${elements.length} arguments, the typings have ${listener.length}`);
          continue;
        }
        listener.forEach((parameter, index) => {
          const ours = elements[index]!;
          // What the host may pass must include everything the typings promise (wider is allowed:
          // plugins trigger `file-menu` with a `null` leaf).
          if (!checker.isTypeAssignableTo(parameter.type, ours)) {
            out.push(`${map}['${property.name}'][${index}]: ${checker.typeToString(ours)} does not accept ${checker.typeToString(parameter.type)}`);
          }
          const optional = Boolean(flags[index]! & ts.ElementFlags.Optional);
          if (parameter.optional !== optional) out.push(`${map}['${property.name}'][${index}]: optional in one, required in the other`);
        });
      }
      expect(found, `${map}: public events found in the typings`).toBe(publicCount);
    }
    expect(out).toEqual([]);
  });

  it('has every event the typings declare', () => {
    const maps: Array<[map: string, className: string]> = [
      ['WorkspaceEventMap', 'Workspace'],
      ['VaultEventMap', 'Vault'],
      ['MetadataCacheEventMap', 'MetadataCache'],
    ];
    const missing: string[] = [];
    for (const [map, className] of maps) {
      const classType = checker.getDeclaredTypeOfSymbol(officialExports.get(className)!);
      const on = checker.getTypeOfSymbolAtLocation(checker.getPropertyOfType(classType, 'on')!, rootFile);
      for (const signature of on.getCallSignatures()) {
        const firstType = checker.getTypeOfSymbolAtLocation(signature.getParameters()[0]!, rootFile);
        if (firstType.isStringLiteral() && !propertyNames(map).includes(firstType.value)) missing.push(`${map}: ${firstType.value}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('design/seams.md against the types', () => {
  const rows = seamRows();

  it('has a substantial generated table', () => {
    expect(rows.length).toBeGreaterThan(400);
  });

  it('names only members that the interfaces declare', () => {
    const unknown: string[] = [];
    for (const row of rows) {
      for (const name of row.names) if (!member(row.types, name)) unknown.push(`${row.prefix}${name}`);
    }
    expect(unknown).toEqual([]);
  });

  it('lists every member the interfaces declare', () => {
    const typeNames = new Set(ROW_PREFIXES.flatMap(([, types]) => types));
    const listed = new Set(rows.flatMap((row) => row.types.flatMap((typeName) => row.names.map((name) => `${typeName}.${name}`))));
    const missing = declaredMembers(typeNames)
      .filter((declared) => !listed.has(`${declared.typeName}.${declared.name}`))
      .map((declared) => `${declared.typeName}.${declared.name}`);
    expect(missing).toEqual([]);
  });

  it('agrees with the LOAD PATH marks in the doc comments', () => {
    const typeNames = new Set(ROW_PREFIXES.flatMap(([, types]) => types));
    const marked = new Map(declaredMembers(typeNames).map((declared) => [`${declared.typeName}.${declared.name}`, declared.loadPath]));
    const disagree: string[] = [];
    for (const row of rows) {
      for (const name of row.names) {
        for (const typeName of row.types) {
          const mark = marked.get(`${typeName}.${name}`);
          if (mark !== undefined && mark !== row.loadPath) {
            disagree.push(`${row.prefix}${name}: seams.md says ${row.loadPath ? 'yes' : 'no'}, doc comment says ${mark ? 'LOAD PATH' : 'nothing'}`);
          }
        }
      }
    }
    expect(disagree).toEqual([]);
  });

  it('marks the six direct load-path members of plugin-surface §4.5 in the types', () => {
    const counts = generated(PS, 'app:counts');
    const six = [...between(counts, /6 on a load path:/, /\)/).matchAll(/`app\.([^`]+)`/g)].map((match) => match[1]!);
    expect(six).toHaveLength(6);
    const sources = [internalPath, ...OWNER_FILES].map((file) => program.getSourceFile(file)!);
    const unmarked = six.filter((dotted) => {
      const name = dotted.split('.').pop()!;
      return !sources.some((source) =>
        new RegExp(`LOAD PATH[^\\n]*\\*/\\s*(?:readonly\\s+)?${name}\\b`).test(source.text),
      );
    });
    expect(unmarked).toEqual([]);
  });

  it('marks the seam behind every Plugin method that is on a load path', () => {
    // plugin-surface §4.3: methods called from `onload`. plugin-loader §5.3 ("What the host does") says
    // which undocumented member each one goes through.
    const behind: Record<string, Array<[typeName: string, member: string]>> = {
      addSettingTab: [['SettingModal', 'addSettingTab']],
      addCommand: [['CommandManager', 'addCommand']],
      registerEvent: [['EventRefInternal', 'e']],
      registerView: [['ViewRegistry', 'registerView']],
      addRibbonIcon: [
        ['WorkspaceInternal', 'leftRibbon'],
        ['WorkspaceRibbonInternal', 'addRibbonItemButton'],
      ],
      registerEditorExtension: [
        ['WorkspaceInternal', 'editorExtensions'],
        ['WorkspaceInternal', 'registerEditorExtension'],
      ],
      registerEditorSuggest: [
        ['WorkspaceInternal', 'editorSuggest'],
        ['EditorSuggestManager', 'addSuggest'],
      ],
      registerMarkdownPostProcessor: [['MarkdownPostProcessorRegistry', 'registerPostProcessor']],
      registerMarkdownCodeBlockProcessor: [
        ['MarkdownPostProcessorRegistry', 'createCodeBlockPostProcessor'],
        ['MarkdownPostProcessorRegistry', 'registerPostProcessor'],
        ['MarkdownPostProcessorRegistry', 'registerCodeBlockPostProcessor'],
      ],
      registerObsidianProtocolHandler: [['ProtocolHandler', 'register']],
      // Not in the static column, but plugin-loader §5.3 found Templater calling it unconditionally in `onload`.
      registerCliHandler: [['AppCli', 'registerHandler']],
    };
    const table = generated(PS, 'plugin:inherited')
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .map((line) => line.split('|').map((cell) => cell.trim()));
    const onLoadPath = table.filter((cells) => cells[2] !== '').map((cells) => cells[1]!.replace(/`/g, ''));
    expect(onLoadPath.length).toBeGreaterThanOrEqual(17);
    expect(section(PL, '### 5.3 ')).toMatch(/Templater 2\.27\.0 calls `this\.registerCliHandler\(\.\.\.\)`\s+unconditionally/);
    const typeNames = new Set(Object.values(behind).flatMap((entries) => entries.map(([typeName]) => typeName)));
    const marked = new Map(declaredMembers(typeNames).map((declared) => [`${declared.typeName}.${declared.name}`, declared.loadPath]));
    const unmarked: string[] = [];
    for (const method of [...onLoadPath, 'registerCliHandler']) {
      for (const [typeName, name] of behind[method] ?? []) {
        if (marked.get(`${typeName}.${name}`) !== true) unmarked.push(`${method} → ${typeName}.${name}`);
      }
    }
    expect(unmarked).toEqual([]);
  });

  it('uses only class names of the compat specs in the mount-point table', () => {
    const table = block(section(SEAMS, '## 3. '), /^\| Element/);
    const specs = Object.values(SPEC_FILES).join('\n');
    const classes = new Set<string>();
    for (const code of table.matchAll(/`([^`]+)`/g)) {
      // Selector-like spans only: `div.app-container`, `body.is-grabbing`, `.cm-sizer`, …
      if (!/^(?:[a-z]+)?\.[a-z]/.test(code[1]!) && !/^(?:div|span|button|body)[.\[]/.test(code[1]!)) continue;
      for (const match of code[1]!.matchAll(/\.([a-z][a-z0-9-]*)/g)) classes.add(match[1]!);
    }
    expect(classes.size).toBeGreaterThan(50);
    // `<lang>` placeholders leave a dangling prefix; those two are spelled with the placeholder in the specs too.
    const unknown = [...classes].filter((name) => !specs.includes(name)).sort();
    expect(unknown).toEqual([]);
  });

  it('event tables list exactly the keys of the event maps', () => {
    const tables: Array<[heading: string, map: string]> = [
      ['### 4.1 ', 'WorkspaceEventMap'],
      ['### 4.2 ', 'VaultEventMap'],
      ['### 4.3 ', 'MetadataCacheEventMap'],
    ];
    for (const [heading, map] of tables) {
      const listed = firstColumn(block(section(SEAMS, heading), /^\| Event/)).flatMap((cell) =>
        [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]!),
      );
      expect([...listed].sort(), map).toEqual(propertyNames(map).sort());
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Boot: one order, written three times (architecture.md, the types, seams.md)
// ---------------------------------------------------------------------------------------------

describe('boot contract', () => {
  const callList = between(section(SEAMS, '### 2.1 '), /```\n/, /\n```/);

  it('constructs in the order of AppConstructors, which follows plugin-loader §4.1', () => {
    const declaration = program
      .getSourceFile(internalPath)!
      .statements.find((statement): statement is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(statement) && statement.name.text === 'AppConstructors')!;
    const declared = declaration.members.map((element) => (element.name as ts.Identifier).text);
    const constructed = [...callList.matchAll(/new ([A-Z]\w+)\(/g)].map((match) => match[1]!).filter((name) => name !== 'App' && name !== 'ServerEvents');
    // The call list builds the adapter inline as the vault's argument, hence after `new Vault(`.
    const normalise = (names: string[]): string[] => names.filter((name) => name !== 'HttpAdapter');
    expect(normalise(constructed)).toEqual(normalise(declared));
    expect(declared.indexOf('HttpAdapter')).toBe(declared.indexOf('Vault') - 1);

    // plugin-loader §4.1 steps 1 and 3, as far as HakDoc constructs the member through a class.
    const property: Record<string, string> = {
      embedRegistry: 'EmbedRegistry',
      viewRegistry: 'ViewRegistry',
      commands: 'CommandManager',
      hotkeyManager: 'HotkeyManager',
      dragManager: 'DragManager',
      customCss: 'CustomCss',
      renderContext: 'RenderContext',
      secretStorage: 'SecretStorage',
      cli: 'AppCli',
      workspace: 'Workspace',
      fileManager: 'FileManager',
      statusBar: 'StatusBar',
      metadataCache: 'MetadataCache',
      metadataTypeManager: 'MetadataTypeManager',
      foldManager: 'FoldManager',
      internalPlugins: 'InternalPluginManager',
      plugins: 'PluginManager',
      setting: 'SettingModal',
    };
    const s41 = section(PL, '### 4.1 ');
    const observed = [
      ...observationsNames(between(s41, /^1\. /m, /^2\. /m)),
      'vault',
      ...observationsNames(between(s41, /^3\. /m, /^4\. /m)),
    ]
      .map((name) => property[name])
      .filter((name): name is string => Boolean(name));
    expect(observed.length).toBe(Object.keys(property).length);
    const positions = observed.map((name) => declared.indexOf(name));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // The vault sits between the two groups (§4.1 step 2).
    expect(declared.indexOf('Vault')).toBeGreaterThan(declared.indexOf('AppCli'));
    expect(declared.indexOf('Vault')).toBeLessThan(declared.indexOf('Workspace'));
  });

  it('calls every XBoot method in the phase its doc comment names, and nothing else', () => {
    // `Phase N` in the doc comment of each method of each `XBoot` interface.
    const declared: Array<{ owner: string; method: string; phase: number }> = [];
    for (const file of [internalPath, ...OWNER_FILES]) {
      const source = program.getSourceFile(file)!;
      for (const statement of source.statements) {
        if (!ts.isInterfaceDeclaration(statement) || !/Boot$/.test(statement.name.text) || statement.name.text === 'AppBoot') continue;
        for (const element of statement.members) {
          const comment = source.text.slice(element.getFullStart(), element.getStart(source));
          const phase = /Phase (\d)/.exec(comment);
          expect(phase, `${statement.name.text}.${(element.name as ts.Identifier).text} names no phase`).not.toBeNull();
          declared.push({ owner: statement.name.text, method: (element.name as ts.Identifier).text, phase: Number(phase![1]) });
        }
      }
    }
    expect(declared.length).toBeGreaterThanOrEqual(13);

    // The call list: "Phase N" headings, then lines with `receiver.method(`.
    const receiver: Record<string, string> = {
      HttpAdapterBoot: 'adapter',
      VaultBoot: 'vault',
      KeymapBoot: 'keymap',
      MetadataTypeManagerBoot: 'metadataTypeManager',
      SecretStorageBoot: 'secretStorage',
      HotkeyManagerBoot: 'hotkeyManager',
      InternalPluginManagerBoot: 'internalPlugins',
      PluginManagerBoot: 'plugins',
      MetadataCacheBoot: 'metadataCache',
      WorkspaceBoot: 'workspace',
    };
    const calls: Array<{ call: string; phase: number }> = [];
    let phase = 0;
    for (const line of callList.split('\n')) {
      const heading = /^Phase (\d)/.exec(line);
      if (heading) phase = Number(heading[1]);
      for (const match of line.matchAll(/\b(\w+)\.(\w+)\(/g)) {
        if (Object.values(receiver).includes(match[1]!)) calls.push({ call: `${match[1]}.${match[2]}`, phase });
      }
    }
    const expected = declared.map((entry) => ({ call: `${receiver[entry.owner]}.${entry.method}`, phase: entry.phase }));
    const key = (entry: { call: string; phase: number }): string => `${entry.phase} ${entry.call}`;
    // In the call list the boot calls appear in phase order already; compare as ordered lists per phase.
    expect(calls.filter((entry) => expected.some((other) => other.call === entry.call)).map(key).sort()).toEqual(expected.map(key).sort());
    // No boot step is hidden in an undeclared method of one of those objects.
    const allowed = new Set([...expected.map((entry) => entry.call), 'workspace.protocolHandler']);
    expect(calls.map((entry) => entry.call).filter((call) => !allowed.has(call))).toEqual([]);
    // Phases never go backwards down the list.
    const phases = calls.map((entry) => entry.phase);
    expect(phases).toEqual([...phases].sort((a, b) => a - b));
  });

  it('covers the eight steps of architecture.md', () => {
    const steps = between(read('design/architecture.md'), /## Start-up sequence/, /A failure in any one plugin/);
    expect([...steps.matchAll(/^\d\. /gm)]).toHaveLength(8);
    expect([...callList.matchAll(/^Phase (\d)/gm)].map((match) => Number(match[1]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('states the cold-start event order of plugin-loader §4.4', () => {
    // §4.4: layoutReady = true; the 0 ms active-leaf notification and the 10 ms layout-change are
    // scheduled; `layout-ready` fires synchronously; then the queue drains, one callback per macrotask.
    const sentence = /Observable event order on a cold start:([^.]+)\./.exec(SEAMS.replace(/\n/g, ' '));
    expect(sentence).not.toBeNull();
    const order = sentence![1]!.split(/→|;/).map((part) => part.trim());
    const at = (needle: string): number => order.findIndex((part) => part.includes(needle));
    for (const needle of ['`create`', '`layout-ready`', '`active-leaf-change`', '`onLayoutReady`', '`layout-change`']) {
      expect(at(needle), needle).toBeGreaterThanOrEqual(0);
    }
    expect(at('`create`')).toBeLessThan(at('`layout-ready`'));
    expect(at('`layout-ready`')).toBeLessThan(at('`active-leaf-change`'));
    expect(at('`active-leaf-change`')).toBeLessThan(at('`onLayoutReady`'));
    expect(at('`onLayoutReady`')).toBeLessThan(at('`layout-change`'));
  });

  it('holds back only the four layout events before readiness', () => {
    // Kanban registers a hover source in `onload` (plugin-surface §4.5) and customCss fires `css-change`
    // before the layout exists, so "no event before layout-ready" would be wrong.
    const held = /Exactly these four are held back while `layoutReady` is `false`[^]*?`workspace\.trigger\(\)` is never gated/.exec(SEAMS);
    expect(held).not.toBeNull();
    for (const name of ['active-leaf-change', 'file-open', 'layout-change', 'resize']) expect(held![0]).toContain(`\`${name}\``);
    expect(SEAMS).not.toMatch(/no workspace event fires/);
  });
});

// ---------------------------------------------------------------------------------------------
// Doc comments: every member cites its source, every citation exists, and the files stay types-only
// ---------------------------------------------------------------------------------------------

const SPEC_FILES: Record<string, string> = {
  PL,
  ED,
  PS,
  MD,
  DC: read('design/compat/dom-and-css.md'),
  VF: read('design/compat/vault-format.md'),
  GD: read('design/compat/globals-and-dom.md'),
};

/** Section numbers that have a heading in a spec: `4`, `4.1`, … */
function headingNumbers(markdown: string): Set<string> {
  const out = new Set<string>();
  for (const match of markdown.matchAll(/^#{2,4} (\d+(?:\.\d+)*)\.? /gm)) out.add(match[1]!);
  return out;
}

/** `PL §4.1, §6.9` / `ED §3.1-3.2` / `DC §2-§3` → [['PL', '4.1'], ['PL', '6.9'], …]. */
function citations(text: string): Array<[doc: string, number: string]> {
  const out: Array<[string, string]> = [];
  for (const match of text.matchAll(/\b(PL|ED|PS|DC|VF|MD|GD) ((?:§\d+(?:\.\d+)*(?:-§?\d+(?:\.\d+)*)?(?:, (?=§))?)+)/g)) {
    for (const part of match[2]!.matchAll(/§(\d+(?:\.\d+)*)(?:-§?(\d+(?:\.\d+)*))?/g)) {
      out.push([match[1]!, part[1]!]);
      if (part[2]) out.push([match[1]!, part[2]]);
    }
  }
  return out;
}

describe('doc comments of the seam files', () => {
  const sources = [internalPath, ...OWNER_FILES].map((file) => program.getSourceFile(file)!);

  it('cite only sections that exist', () => {
    const known = Object.fromEntries(Object.entries(SPEC_FILES).map(([doc, text]) => [doc, headingNumbers(text)]));
    const dangling = new Set<string>();
    let count = 0;
    for (const text of [...sources.map((source) => source.text), SEAMS]) {
      for (const [doc, number] of citations(text)) {
        count += 1;
        if (!known[doc]!.has(number)) dangling.add(`${doc} §${number}`);
      }
    }
    expect(count).toBeGreaterThan(1000);
    expect([...dangling].sort()).toEqual([]);
  });

  it('give every interface member a comment with its source', () => {
    const undocumented: string[] = [];
    let count = 0;
    for (const source of sources) {
      for (const statement of source.statements) {
        if (!ts.isInterfaceDeclaration(statement)) continue;
        const seen = new Set<string>();
        for (const element of statement.members) {
          if (!element.name) continue; // call and index signatures
          const name = element.name.getText(source);
          if (seen.has(name)) continue; // later overloads share the first one's comment
          seen.add(name);
          count += 1;
          const comment = source.text.slice(element.getFullStart(), element.getStart(source));
          const cited = /\[[^\]]*(?:§|ARCH|Appendix|seams\.md|plugins:)[^\]]*\]|Public \(typings\)/.test(comment);
          if (!cited) undocumented.push(`${path.basename(path.dirname(source.fileName))}/${statement.name.text}.${element.name.getText(source)}`);
        }
      }
    }
    expect(count).toBeGreaterThan(700);
    expect(undocumented).toEqual([]);
  });

  it('are in files without runtime code', () => {
    for (const source of sources) {
      const isRoot = source.fileName === internalPath;
      for (const statement of source.statements) {
        const typeOnly =
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly === true) ||
          (ts.isExportDeclaration(statement) && statement.isTypeOnly);
        // The root file carries the two identity helpers and nothing else.
        const helper = isRoot && ts.isFunctionDeclaration(statement) && ['asInternal', 'anyPhase'].includes(statement.name?.text ?? '');
        expect(typeOnly || helper, `${path.relative(repo, source.fileName)}: ${statement.getText(source).slice(0, 60)}`).toBe(true);
      }
    }
    // Never part of the module handed to plugins.
    expect(read('web/src/obsidian/index.ts')).not.toMatch(/['"]\.\/internal['"]/);
  });

  /** Doc comment of `Interface.member`. */
  function commentOf(interfaceName: string, memberName: string): string {
    for (const source of sources) {
      for (const statement of source.statements) {
        if (!ts.isInterfaceDeclaration(statement) || statement.name.text !== interfaceName) continue;
        for (const element of statement.members) {
          if (element.name && (ts.isIdentifier(element.name) || ts.isStringLiteral(element.name)) && element.name.text === memberName) {
            return source.text.slice(element.getFullStart(), element.getStart(source));
          }
        }
      }
    }
    throw new Error(`${interfaceName}.${memberName} not found`);
  }

  it('state the identities the specs state', () => {
    // editor.md §2: "Instances have three own properties: `cm`, `editorComponent`, `containerEl` (= `cm.dom`)".
    expect(section(ED, '## 2. ')).toContain('`containerEl` (= `cm.dom`)');
    expect(commentOf('EditorInternal', 'containerEl')).toContain('`cm.dom`');
    // editor.md §3.2: `containerEl` and `editorEl` (`.markdown-source-view`) are two properties; §3.6: the
    // constructor is `(app, containerEl, owner)`.
    expect(section(ED, '### 3.2 ')).toContain('`containerEl`, `editorEl` (`.markdown-source-view`)');
    expect(commentOf('MarkdownViewMode', 'containerEl')).toMatch(/constructor was given/);
    expect(commentOf('MarkdownEditorComponent', 'editorEl')).toContain('.markdown-source-view');
  });

  it('name one owner for post-processor-change', () => {
    // plugin-loader.md §5.3 lists the event under what the two `Plugin` methods do.
    const rows = block(section(PL, '### 5.3 '), /^\| Method/).split('\n');
    for (const method of ['registerMarkdownPostProcessor', 'registerMarkdownCodeBlockProcessor']) {
      expect(rows.find((row) => row.startsWith(`| \`${method}(`))).toMatch(/Fires (?:workspace event )?`post-processor-change`/);
    }
    expect(commentOf('WorkspaceEventMap', 'post-processor-change')).toMatch(/Fired by plugin\//);
    const eventRow = block(section(SEAMS, '### 4.1 '), /^\| Event/)
      .split('\n')
      .find((row) => row.startsWith('| `post-processor-change`'))!;
    expect(eventRow.split('|')[3]).toMatch(/^ plugin\//);
    expect(eventRow.split('|')[3]).toMatch(/never the static registry/);
  });
});
