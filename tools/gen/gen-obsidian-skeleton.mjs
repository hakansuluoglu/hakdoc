#!/usr/bin/env node
// Generates the compile-clean skeleton of our `obsidian` module (web/src/obsidian) from the
// official, MIT-licensed typings (node_modules/obsidian/obsidian.d.ts).
//
//   npm run gen:skeleton
//
// Rules:
// - Every runtime export of the typings (class, function, const/let, enum) gets a stub in the
//   file named by PLACEMENT below. An export without a placement is a hard error, so a typings
//   upgrade cannot silently add API that nobody owns.
// - A file is (re)written only if it does not exist yet or its first line still starts with
//   `// @skeleton`. Implementers delete that line when they take a file over; from then on the
//   generator never touches it again.
// - Types and interfaces are never re-declared: signatures reference them through
//   `import type * as O from 'obsidian'`. Only `extends` points at our own classes.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const obsidianPkgPath = require.resolve('obsidian/package.json');
const obsidianPkg = JSON.parse(fs.readFileSync(obsidianPkgPath, 'utf8'));
const dtsPath = path.join(path.dirname(obsidianPkgPath), obsidianPkg.types);
const outDir = path.join(repoRoot, 'web/src/obsidian');

const MARKER = '// @skeleton';
const HEADER = `${MARKER} — generated from the public obsidian typings; replace this file's body when implementing and delete this line.`;

// ---------------------------------------------------------------------------------------------
// Placement: owner folder / file (without .ts) -> runtime export names.
// ---------------------------------------------------------------------------------------------
const PLACEMENT = {
  // base/ — event bus, lifecycle, platform, keymap and free-standing utilities
  'base/events': ['Events'],
  'base/component': ['Component'],
  'base/platform': ['Platform', 'getLanguage'],
  'base/api-version': ['apiVersion', 'requireApiVersion'],
  'base/keymap': ['Keymap', 'Scope'],
  'base/tasks': ['Tasks'],
  'base/moment': ['moment'],
  'base/util': [
    'normalizePath', 'debounce', 'arrayBufferToBase64', 'base64ToArrayBuffer', 'arrayBufferToHex',
    'hexToArrayBuffer', 'getBlobArrayBuffer',
  ],
  'base/yaml': ['parseYaml', 'stringifyYaml'],
  'base/frontmatter': [
    'getFrontMatterInfo', 'parseFrontMatterAliases', 'parseFrontMatterEntry',
    'parseFrontMatterStringArray', 'parseFrontMatterTags',
  ],
  'base/links': ['getLinkpath', 'parseLinktext', 'stripHeading', 'stripHeadingForLink'],
  'base/cache-helpers': ['getAllTags', 'iterateCacheRefs', 'iterateRefs', 'resolveSubpath'],
  'base/properties': ['parsePropertyId'],
  'base/search': [
    'prepareFuzzySearch', 'prepareSimpleSearch', 'sortSearchResults', 'renderMatches', 'renderResults',
  ],
  'base/html': ['htmlToMarkdown', 'sanitizeHTMLToDom'],
  'base/request': ['request', 'requestUrl'],
  'base/loaders': [
    'loadMathJax', 'loadMermaid', 'loadPdfJs', 'loadPixi', 'loadPrism', 'finishRenderMath', 'renderMath',
  ],

  // icons/
  'icons/icons': ['addIcon', 'getIcon', 'getIconIds', 'removeIcon', 'setIcon'],

  // ui/ — modals, menus, notices, settings widgets, popovers
  'ui/modal': ['Modal', 'SuggestModal', 'FuzzySuggestModal', 'ConfirmationModal'],
  'ui/suggest': ['PopoverSuggest', 'AbstractInputSuggest'],
  'ui/notice': ['Notice'],
  'ui/menu': ['Menu', 'MenuItem', 'MenuSeparator'],
  'ui/setting': ['Setting', 'SettingGroup'],
  'ui/components/base': ['BaseComponent', 'ValueComponent'],
  'ui/components/buttons': ['ButtonComponent', 'ExtraButtonComponent', 'ConfirmationButton'],
  'ui/components/text': [
    'AbstractTextComponent', 'TextComponent', 'TextAreaComponent', 'SearchComponent',
    'MomentFormatComponent', 'SecretComponent',
  ],
  'ui/components/controls': [
    'ToggleComponent', 'DropdownComponent', 'SliderComponent', 'ColorComponent',
    'ProgressBarComponent', 'DisplayValueComponent',
  ],
  'ui/popover': ['HoverPopover', 'PopoverState'],
  'ui/tooltip': ['setTooltip', 'displayTooltip'],

  // vault/
  'vault/files': ['TAbstractFile', 'TFile', 'TFolder', 'TExternalFile'],
  'vault/vault': ['Vault'],
  'vault/adapters': ['FileSystemAdapter', 'CapacitorAdapter'],
  'vault/file-manager': ['FileManager'],

  // metadata/
  'metadata/metadata-cache': ['MetadataCache'],

  // workspace/
  'workspace/workspace': ['Workspace'],
  'workspace/items': [
    'WorkspaceItem', 'WorkspaceParent', 'WorkspaceSplit', 'WorkspaceTabs', 'WorkspaceContainer',
    'WorkspaceRoot', 'WorkspaceFloating', 'WorkspaceWindow', 'WorkspaceSidedock', 'WorkspaceMobileDrawer',
  ],
  'workspace/leaf': ['WorkspaceLeaf'],
  'workspace/ribbon': ['WorkspaceRibbon'],
  'workspace/views': ['View', 'ItemView', 'FileView', 'EditableFileView', 'TextFileView'],

  // markdown/
  'markdown/render-child': ['MarkdownRenderChild'],
  'markdown/renderer': ['MarkdownRenderer', 'MarkdownPreviewRenderer'],
  'markdown/preview-view': ['MarkdownPreviewView'],

  // editor/
  'editor/editor': ['Editor'],
  'editor/markdown-view': ['MarkdownView', 'MarkdownEditView'],
  'editor/editor-suggest': ['EditorSuggest'],
  'editor/state-fields': [
    'editorInfoField', 'editorEditorField', 'editorLivePreviewField', 'editorViewField', 'livePreviewState',
  ],

  // plugin/
  'plugin/app': ['App'],
  'plugin/plugin': ['Plugin'],
  'plugin/setting-tab': ['SettingTab', 'PluginSettingTab', 'SettingPage'],
  'plugin/secret-storage': ['SecretStorage'],

  // bases/ — stubs only (Bases is out of scope for this release)
  'bases/bases': [
    'BasesEntry', 'BasesEntryGroup', 'BasesQueryResult', 'BasesView', 'BasesViewConfig',
    'QueryController', 'RenderContext',
  ],
  'bases/values': [
    'Value', 'NotNullValue', 'NullValue', 'PrimitiveValue', 'BooleanValue', 'NumberValue', 'StringValue',
    'DateValue', 'RelativeDateValue', 'DurationValue', 'FileValue', 'HTMLValue', 'IconValue', 'ImageValue',
    'LinkValue', 'ListValue', 'ObjectValue', 'RegExpValue', 'TagValue', 'UrlValue',
  ],
};

// ---------------------------------------------------------------------------------------------
// Parse the typings (with a checker, so identifiers resolve by scope and not by spelling).
// ---------------------------------------------------------------------------------------------
const program = ts.createProgram([dtsPath], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  types: [],
  skipLibCheck: true,
  noEmit: true,
});
const checker = program.getTypeChecker();
const sf = program.getSourceFile(dtsPath);
if (!sf) throw new Error(`cannot load ${dtsPath}`);

const has = (node, kind) => (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);
const isStatic = (n) => has(n, ts.SyntaxKind.StaticKeyword);
const isAbstract = (n) => has(n, ts.SyntaxKind.AbstractKeyword);
const isNonPublic = (n) => has(n, ts.SyntaxKind.ProtectedKeyword) || has(n, ts.SyntaxKind.PrivateKeyword);
const isExported = (n) => has(n, ts.SyntaxKind.ExportKeyword);

/** name -> { kind: 'class' | 'function' | 'variable' | 'enum', decls: Node[] } */
const runtimeExports = new Map();
const addExport = (name, kind, decl) => {
  const entry = runtimeExports.get(name) ?? { kind, decls: [] };
  if (entry.kind !== kind) throw new Error(`${name} is declared both as ${entry.kind} and ${kind}`);
  entry.decls.push(decl);
  runtimeExports.set(name, entry);
};
for (const st of sf.statements) {
  if (!isExported(st)) continue;
  if (ts.isClassDeclaration(st) && st.name) addExport(st.name.text, 'class', st);
  else if (ts.isFunctionDeclaration(st) && st.name) addExport(st.name.text, 'function', st);
  else if (ts.isEnumDeclaration(st)) addExport(st.name.text, 'enum', st);
  else if (ts.isVariableStatement(st)) {
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name)) throw new Error('destructured export is not supported');
      addExport(d.name.text, 'variable', d);
    }
  }
}

// Placement sanity: every runtime export placed exactly once, nothing unknown placed.
const fileOf = new Map();
for (const [file, names] of Object.entries(PLACEMENT)) {
  for (const name of names) {
    if (fileOf.has(name)) throw new Error(`${name} is placed twice (${fileOf.get(name)}, ${file})`);
    fileOf.set(name, file);
  }
}
const unplaced = [...runtimeExports.keys()].filter((n) => !fileOf.has(n));
const unknown = [...fileOf.keys()].filter((n) => !runtimeExports.has(n));
if (unplaced.length || unknown.length) {
  throw new Error(
    [
      unplaced.length ? `Runtime exports without a placement (add them to PLACEMENT): ${unplaced.join(', ')}` : '',
      unknown.length ? `Placed names that the typings do not export at runtime: ${unknown.join(', ')}` : '',
    ].filter(Boolean).join('\n'),
  );
}

// ---------------------------------------------------------------------------------------------
// Class model
// ---------------------------------------------------------------------------------------------
const classDecl = (name) => {
  const e = runtimeExports.get(name);
  return e && e.kind === 'class' ? e.decls[0] : undefined;
};
const baseClause = (decl) =>
  decl.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
const baseName = (decl) => {
  const clause = baseClause(decl);
  if (!clause) return undefined;
  if (!ts.isIdentifier(clause.expression)) throw new Error(`unsupported extends in ${decl.name.text}`);
  const name = clause.expression.text;
  if (!classDecl(name)) throw new Error(`${decl.name.text} extends ${name}, which is not an exported class`);
  return name;
};
const ancestors = (decl) => {
  const out = [];
  for (let b = baseName(decl); b; b = baseName(classDecl(b))) out.push(classDecl(b));
  return out;
};
const memberName = (m) => {
  if (!m.name || !(ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) {
    throw new Error(`unsupported member name: ${m.getText().slice(0, 80)}`);
  }
  return m.name.text;
};
const constructorOf = (decl) => decl.members.find(ts.isConstructorDeclaration);

// ---------------------------------------------------------------------------------------------
// Type printing: prefix references to the typings' own top-level names with `O.`
// ---------------------------------------------------------------------------------------------
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

/** Per-file collector for the imports a rendered signature needs. */
function createFileContext(file) {
  return {
    file,
    usesO: false,
    usesNotImplemented: false,
    /** module -> Set of import clauses (`{ X }` handled as names, `* as X` as namespace) */
    typeImports: new Map(),
    /** file -> Set of class names imported as values (for `extends`) */
    valueImports: new Map(),
  };
}

function leftmost(entityName) {
  let n = entityName;
  while (ts.isQualifiedName(n)) n = n.left;
  return n;
}

function classifyIdentifier(id, ctx) {
  const symbol = checker.getSymbolAtLocation(id);
  const decl = symbol?.declarations?.[0];
  if (!symbol || !decl) return 'global';
  if (symbol.flags & ts.SymbolFlags.TypeParameter) return 'local';
  if (decl.getSourceFile() !== sf) return 'global';
  if (ts.isImportSpecifier(decl) || ts.isNamespaceImport(decl) || ts.isImportClause(decl)) {
    let importDecl = decl;
    while (!ts.isImportDeclaration(importDecl)) importDecl = importDecl.parent;
    const from = importDecl.moduleSpecifier.text;
    const clause = ts.isNamespaceImport(decl)
      ? `* as ${decl.name.text}`
      : ts.isImportSpecifier(decl)
        ? `{ ${decl.propertyName ? `${decl.propertyName.text} as ` : ''}${decl.name.text} }`
        : decl.name.text;
    if (!ctx.typeImports.has(from)) ctx.typeImports.set(from, new Set());
    ctx.typeImports.get(from).add(clause);
    return 'imported';
  }
  // Top-level declaration of the obsidian module => O.<name>; anything nested (`declare global`,
  // mapped-type keys, infer) keeps its spelling.
  return decl.parent === sf ? 'official' : 'global';
}

function render(node, ctx) {
  const result = ts.transform(node, [
    (tctx) => {
      const f = tctx.factory;
      const qualify = (entityName) => {
        const head = leftmost(entityName);
        if (classifyIdentifier(head, ctx) !== 'official') return entityName;
        ctx.usesO = true;
        const rebuild = (n) =>
          ts.isQualifiedName(n)
            ? f.createQualifiedName(rebuild(n.left), n.right)
            : f.createQualifiedName(f.createIdentifier('O'), f.createIdentifier(n.text));
        return rebuild(entityName);
      };
      const visit = (n) => {
        if (ts.isTypeReferenceNode(n)) {
          return f.updateTypeReferenceNode(n, qualify(n.typeName), ts.visitNodes(n.typeArguments, visit));
        }
        if (ts.isTypeQueryNode(n)) {
          return f.updateTypeQueryNode(n, qualify(n.exprName), ts.visitNodes(n.typeArguments, visit));
        }
        return ts.visitEachChild(n, visit, tctx);
      };
      return (root) => ts.visitNode(root, visit);
    },
  ]);
  const text = printer.printNode(ts.EmitHint.Unspecified, result.transformed[0], sf);
  result.dispose();
  // The printer breaks type literals and tuples over several lines; signatures stay on one.
  return text.replace(/\s*\n\s*/g, ' ').replace(/\[\s+/g, '[').replace(/\s+\]/g, ']').trim();
}

const renderTypeParams = (decl, ctx) =>
  decl.typeParameters?.length ? `<${decl.typeParameters.map((t) => render(t, ctx)).join(', ')}>` : '';
const renderParams = (decl, ctx) => decl.parameters.map((p) => render(p, ctx)).join(', ');
const renderReturn = (decl, ctx) => (decl.type ? `: ${render(decl.type, ctx)}` : '');
const typeArgNames = (decl) =>
  decl.typeParameters?.length ? `<${decl.typeParameters.map((t) => t.name.text).join(', ')}>` : '';

// ---------------------------------------------------------------------------------------------
// Emitters
// ---------------------------------------------------------------------------------------------
function throwBody(label, indent, ctx) {
  ctx.usesNotImplemented = true;
  return [`${indent}  throw notImplemented('${label}');`, `${indent}}`];
}

/**
 * `implements` strategy. Our classes are not derived from the official ones, so TypeScript can
 * never accept `implements O.X` for a class whose chain declares protected instance members
 * (protected members are nominal). Those classes are checked against the public surface only,
 * minus the members typed in terms of `this` (which would again demand the nominal type).
 */
function implementsClause(decl) {
  const chain = [decl, ...ancestors(decl)];
  const instanceMembers = chain.flatMap((c) => c.members.filter((m) => !ts.isConstructorDeclaration(m) && !isStatic(m)));
  const target = `O.${decl.name.text}${typeArgNames(decl)}`;
  if (!instanceMembers.some(isNonPublic)) return target;
  const mentionsThis = (node) => node.kind === ts.SyntaxKind.ThisType || ts.forEachChild(node, mentionsThis) || false;
  const selfTyped = [...new Set(instanceMembers.filter((m) => !isNonPublic(m) && mentionsThis(m)).map(memberName))].sort();
  return selfTyped.length
    ? `Omit<${target}, ${selfTyped.map((n) => `'${n}'`).join(' | ')}>`
    : `Pick<${target}, keyof ${target}>`;
}

function superArguments(decl, ctor) {
  const baseCtor = ancestors(decl).map(constructorOf).find(Boolean);
  if (!baseCtor) return '';
  const own = new Set(ctor.parameters.map((p) => p.name.getText()));
  const args = [];
  for (const p of baseCtor.parameters) {
    if (p.dotDotDotToken) break;
    const name = p.name.getText();
    const optional = Boolean(p.questionToken || p.initializer);
    args.push(own.has(name) ? name : optional ? undefined : 'undefined as never');
  }
  while (args.length && args[args.length - 1] === undefined) args.pop();
  return args.map((a) => a ?? 'undefined').join(', ');
}

function emitClass(decl, ctx) {
  const name = decl.name.text;
  const lines = [];
  const base = baseClause(decl);
  let header = `export ${isAbstract(decl) ? 'abstract ' : ''}class ${name}${renderTypeParams(decl, ctx)}`;
  if (base) {
    const bName = baseName(decl);
    const args = base.typeArguments?.length ? `<${base.typeArguments.map((t) => render(t, ctx)).join(', ')}>` : '';
    header += ` extends ${bName}${args}`;
    const bFile = fileOf.get(bName);
    if (bFile !== ctx.file) {
      if (!ctx.valueImports.has(bFile)) ctx.valueImports.set(bFile, new Set());
      ctx.valueImports.get(bFile).add(bName);
    }
  }
  ctx.usesO = true;
  header += ` implements ${implementsClause(decl)} {`;
  lines.push(header);

  // Concrete instance properties / accessors declared by ancestors: redeclaring one of those as a
  // plain field would re-initialise it to undefined (useDefineForClassFields), so use `declare`.
  const inheritedConcrete = new Set();
  for (const a of ancestors(decl)) {
    for (const m of a.members) {
      if ((ts.isPropertyDeclaration(m) || ts.isGetAccessor(m) || ts.isSetAccessor(m)) && !isStatic(m) && !isAbstract(m)) {
        inheritedConcrete.add(memberName(m));
      }
    }
  }

  const emittedGroups = new Set();
  for (const m of decl.members) {
    const mods = [
      has(m, ts.SyntaxKind.ProtectedKeyword) ? 'protected ' : '',
      isStatic(m) ? 'static ' : '',
      isAbstract(m) ? 'abstract ' : '',
    ].join('');

    if (ts.isConstructorDeclaration(m)) {
      // A private constructor in the typings means "plugins must not call this"; our own code has
      // to, so it is emitted public. Protected stays protected.
      const vis = has(m, ts.SyntaxKind.ProtectedKeyword) ? 'protected ' : '';
      if (has(m, ts.SyntaxKind.PrivateKeyword)) lines.push('  // private in the official typings');
      const params = renderParams(m, ctx);
      if (base) lines.push(`  ${vis}constructor(${params}) {`, `    super(${superArguments(decl, m)});`, '  }');
      else lines.push(`  ${vis}constructor(${params}) {}`);
      continue;
    }

    if (ts.isPropertyDeclaration(m)) {
      if (!m.type) throw new Error(`${name}.${memberName(m)} has no type annotation`);
      const pName = memberName(m);
      const readonly = has(m, ts.SyntaxKind.ReadonlyKeyword) ? 'readonly ' : '';
      const type = render(m.type, ctx);
      if (isAbstract(m)) lines.push(`  ${mods}${readonly}${pName}${m.questionToken ? '?' : ''}: ${type};`);
      // Static fields get an inert initialiser so they exist at runtime even though the
      // web build does not emit class fields that have no initialiser.
      else if (isStatic(m)) lines.push(`  ${mods}${readonly}${pName}${m.questionToken ? '?' : ''}: ${type} = undefined as never;`);
      else if (inheritedConcrete.has(pName)) lines.push(`  ${mods}declare ${readonly}${pName}${m.questionToken ? '?' : ''}: ${type};`);
      else lines.push(`  ${mods}${readonly}${pName}${m.questionToken ? '?' : '!'}: ${type};`);
      continue;
    }

    if (ts.isGetAccessor(m) || ts.isSetAccessor(m)) {
      const kw = ts.isGetAccessor(m) ? 'get' : 'set';
      const sig = `${mods}${kw} ${memberName(m)}(${renderParams(m, ctx)})${renderReturn(m, ctx)}`;
      if (isAbstract(m)) lines.push(`  ${sig};`);
      else lines.push(`  ${sig} {`, ...throwBody(`${name}.${memberName(m)}`, '  ', ctx));
      continue;
    }

    if (ts.isMethodDeclaration(m)) {
      const mName = memberName(m);
      const key = `${isStatic(m) ? 'static ' : ''}${mName}`;
      if (emittedGroups.has(key)) continue;
      emittedGroups.add(key);
      const group = decl.members.filter(
        (o) => ts.isMethodDeclaration(o) && memberName(o) === mName && isStatic(o) === isStatic(m),
      );
      const sigs = group.map(
        (o) => `${mods}${mName}${o.questionToken ? '?' : ''}${renderTypeParams(o, ctx)}(${renderParams(o, ctx)})${renderReturn(o, ctx)}`,
      );
      if (isAbstract(m) || m.questionToken) {
        // Abstract and optional methods have no runtime presence.
        for (const s of sigs) lines.push(`  ${s};`);
      } else if (group.length === 1) {
        lines.push(`  ${sigs[0]} {`, ...throwBody(`${name}.${mName}`, '  ', ctx));
      } else {
        for (const s of sigs) lines.push(`  ${s};`);
        lines.push(`  ${mods}${mName}(...args: any[]): any {`, ...throwBody(`${name}.${mName}`, '  ', ctx));
      }
      continue;
    }

    throw new Error(`unsupported member kind ${ts.SyntaxKind[m.kind]} in ${name}`);
  }
  if (lines.length === 1) return [`${header}}`];
  lines.push('}');
  return lines;
}

function emitFunction(name, decls, ctx) {
  const sigs = decls.map(
    (d) => `export function ${name}${renderTypeParams(d, ctx)}(${renderParams(d, ctx)})${renderReturn(d, ctx)}`,
  );
  if (decls.length === 1) return [`${sigs[0]} {`, ...throwBody(name, '', ctx)];
  return [...sigs.map((s) => `${s};`), `export function ${name}(...args: any[]): any {`, ...throwBody(name, '', ctx)];
}

function inertLiteral(typeNode) {
  switch (typeNode.kind) {
    case ts.SyntaxKind.BooleanKeyword: return 'false';
    case ts.SyntaxKind.StringKeyword: return "''";
    case ts.SyntaxKind.NumberKeyword: return '0';
    default: return undefined;
  }
}

function emitVariable(name, decl, ctx) {
  ctx.usesO = true;
  const type = `typeof O.${name}`;
  if (name === 'moment') {
    // Not a stub: the real module hands plugins the app's own copy of moment.
    ctx.extraImports = ["import momentPackage from 'moment';"];
    return [`export const moment: ${type} = momentPackage;`];
  }
  if (name === 'apiVersion') {
    // The API level we claim is the version of the typings this skeleton was generated from.
    return [`export const apiVersion: ${type} = '${obsidianPkg.version}';`];
  }
  if (decl.type && ts.isTypeLiteralNode(decl.type)) {
    const fields = decl.type.members.map((m) => {
      const value = ts.isPropertySignature(m) && m.type ? inertLiteral(m.type) : undefined;
      if (value === undefined) throw new Error(`no inert value for ${name}.${m.name?.getText()}`);
      return `  ${m.name.getText()}: ${value},`;
    });
    return [`export const ${name}: ${type} = {`, ...fields, '};'];
  }
  // Opaque runtime object (CodeMirror state fields and the like): an inert placeholder until the
  // owning folder provides the real instance.
  return [`export const ${name} = Object.freeze({}) as unknown as ${type};`];
}

function emitEnum(name, decl, ctx) {
  ctx.usesO = true;
  const lines = [];
  // No `enum` of our own: a const object with the same forward and reverse mapping TypeScript
  // would emit, plus a same-named type alias so `PopoverState` still works in type positions.
  let next = 0;
  const entries = [];
  for (const m of decl.members) {
    const key = m.name.getText();
    let value;
    if (!m.initializer) value = next;
    else if (ts.isNumericLiteral(m.initializer)) value = Number(m.initializer.text);
    else if (ts.isStringLiteral(m.initializer)) value = m.initializer.text;
    else throw new Error(`unsupported enum initializer in ${name}.${key}`);
    if (typeof value === 'number') {
      next = value + 1;
      entries.push(`  ${key}: ${value},`, `  ${value}: '${key}',`);
    } else {
      entries.push(`  ${key}: '${value}',`);
    }
  }
  if (entries.length) lines.push(`export const ${name} = {`, ...entries, `} as unknown as typeof O.${name};`);
  else lines.push(`export const ${name} = {} as typeof O.${name};`);
  lines.push(`export type ${name} = O.${name};`);
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Build file contents
// ---------------------------------------------------------------------------------------------
function orderWithinFile(names) {
  // Bases before derived classes (the typings are alphabetical), otherwise placement order.
  const out = [];
  const visit = (name) => {
    if (out.includes(name)) return;
    const decl = classDecl(name);
    const b = decl && baseName(decl);
    if (b && names.includes(b)) visit(b);
    out.push(name);
  };
  names.forEach(visit);
  return out;
}

const relImport = (fromFile, toFile) => {
  let rel = path.posix.relative(path.posix.dirname(fromFile), toFile);
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
};

const outputs = new Map(); // relative path (with .ts) -> content
const runtimeDeps = new Map(); // file -> Set<file> (value imports, i.e. `extends`)

for (const [file, names] of Object.entries(PLACEMENT)) {
  const ctx = createFileContext(file);
  const blocks = [];
  for (const name of orderWithinFile(names)) {
    const entry = runtimeExports.get(name);
    if (entry.kind === 'class') blocks.push(emitClass(entry.decls[0], ctx));
    else if (entry.kind === 'function') blocks.push(emitFunction(name, entry.decls, ctx));
    else if (entry.kind === 'variable') blocks.push(emitVariable(name, entry.decls[0], ctx));
    else blocks.push(emitEnum(name, entry.decls[0], ctx));
  }

  const imports = [];
  if (ctx.usesO) imports.push("import type * as O from 'obsidian';");
  for (const [from, clauses] of [...ctx.typeImports].sort(([a], [b]) => a.localeCompare(b))) {
    const named = [...clauses].filter((c) => c.startsWith('{')).map((c) => c.slice(2, -2)).sort();
    for (const c of [...clauses].filter((c) => !c.startsWith('{')).sort()) imports.push(`import type ${c} from '${from}';`);
    if (named.length) imports.push(`import type { ${named.join(', ')} } from '${from}';`);
  }
  imports.push(...(ctx.extraImports ?? []));
  for (const [depFile, classes] of [...ctx.valueImports].sort(([a], [b]) => a.localeCompare(b))) {
    imports.push(`import { ${[...classes].sort().join(', ')} } from '${relImport(file, depFile)}';`);
  }
  if (ctx.usesNotImplemented) imports.push(`import { notImplemented } from '${relImport(file, 'not-implemented')}';`);
  runtimeDeps.set(file, new Set(ctx.valueImports.keys()));

  const body = blocks.map((b) => b.join('\n')).join('\n\n');
  outputs.set(`${file}.ts`, `${HEADER}\n${imports.join('\n')}\n\n${body}\n`);
}

// `extends` is the only runtime edge between skeleton files; a cycle there would break module
// evaluation order (class used before it is defined).
{
  const state = new Map();
  const walk = (file, trail) => {
    if (state.get(file) === 'done') return;
    if (state.get(file) === 'active') throw new Error(`runtime import cycle: ${[...trail, file].join(' -> ')}`);
    state.set(file, 'active');
    for (const dep of runtimeDeps.get(file) ?? []) walk(dep, [...trail, file]);
    state.set(file, 'done');
  };
  for (const file of runtimeDeps.keys()) walk(file, []);
}

// index.ts — exactly the official runtime export names, nothing else.
{
  const lines = Object.entries(PLACEMENT)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, names]) => {
      const sorted = [...names].sort((a, b) => a.localeCompare(b));
      const oneLine = `export { ${sorted.join(', ')} } from './${file}';`;
      if (oneLine.length <= 100) return oneLine;
      const rows = [];
      for (const name of sorted) {
        const last = rows[rows.length - 1];
        if (last !== undefined && `${last} ${name},`.length <= 100) rows[rows.length - 1] = `${last} ${name},`;
        else rows.push(`  ${name},`);
      }
      return ['export {', ...rows, `} from './${file}';`].join('\n');
    });
  outputs.set('index.ts', `${HEADER}\n${lines.join('\n')}\n`);
}

// ---------------------------------------------------------------------------------------------
// Write — never touch a file whose first line no longer carries the marker.
// ---------------------------------------------------------------------------------------------
const stats = { written: [], unchanged: [], kept: [] };
for (const [rel, content] of [...outputs].sort(([a], [b]) => a.localeCompare(b))) {
  const abs = path.join(outDir, rel);
  if (fs.existsSync(abs)) {
    const current = fs.readFileSync(abs, 'utf8');
    const firstLine = current.split('\n', 1)[0];
    if (!firstLine.startsWith(MARKER)) {
      stats.kept.push(rel);
      continue;
    }
    if (current === content) {
      stats.unchanged.push(rel);
      continue;
    }
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  stats.written.push(rel);
}

const counts = { class: 0, function: 0, variable: 0, enum: 0 };
for (const e of runtimeExports.values()) counts[e.kind] += 1;
console.log(
  `obsidian ${obsidianPkg.version}: ${counts.class} classes, ${counts.function} functions, ` +
    `${counts.variable} consts, ${counts.enum} enums -> ${outputs.size} files`,
);
console.log(`written ${stats.written.length}, unchanged ${stats.unchanged.length}, kept (taken over) ${stats.kept.length}`);
for (const rel of stats.written) console.log(`  wrote ${rel}`);
for (const rel of stats.kept) console.log(`  kept  ${rel}`);
