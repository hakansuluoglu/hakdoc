// Conformance gate: our `obsidian` module must expose the same runtime surface as the official
// typings (node_modules/obsidian/obsidian.d.ts, MIT). The typings are parsed at test time, so this
// test follows typings upgrades on its own. The official package ships no runtime code (its
// `main` is empty) — never import it as a value.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
// Through the alias on purpose: this also proves `@obsidian` resolves for tsc and Vite alike.
import * as ours from '@obsidian';

/**
 * Runtime exports we provide on purpose although the typings do not declare them (undocumented
 * exports that real plugins read). Every entry needs a comment saying which plugin needs it.
 */
const ALLOWED_EXTRA_EXPORTS = new Set<string>([]);

type Kind = 'class' | 'function' | 'variable' | 'enum';

interface OfficialExport {
  kind: Kind;
  /** Direct base class, if it is itself an export of the module. */
  base?: string;
  /** Members that exist at runtime on the prototype: methods and accessors, minus abstract and optional ones. */
  instanceMembers: Set<string>;
  /** Static methods and static properties. */
  staticMembers: Set<string>;
  /** Enum member names. */
  enumMembers: Set<string>;
}

function readOfficialExports(): Map<string, OfficialExport> {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('obsidian/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { types: string };
  const dtsPath = path.join(path.dirname(pkgPath), pkg.types);
  const sf = ts.createSourceFile(dtsPath, fs.readFileSync(dtsPath, 'utf8'), ts.ScriptTarget.ES2022, true);

  const has = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
    ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);

  const out = new Map<string, OfficialExport>();
  const entry = (name: string, kind: Kind): OfficialExport => {
    let e = out.get(name);
    if (!e) {
      e = { kind, instanceMembers: new Set(), staticMembers: new Set(), enumMembers: new Set() };
      out.set(name, e);
    }
    return e;
  };

  for (const st of sf.statements) {
    if (!has(st, ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(st) && st.name) {
      entry(st.name.text, 'function');
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) entry(d.name.text, 'variable');
      }
    } else if (ts.isEnumDeclaration(st)) {
      const e = entry(st.name.text, 'enum');
      for (const m of st.members) e.enumMembers.add(m.name.getText(sf));
    } else if (ts.isClassDeclaration(st) && st.name) {
      const e = entry(st.name.text, 'class');
      const ext = st.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      if (ext && ts.isIdentifier(ext.expression)) e.base = ext.expression.text;
      for (const m of st.members) {
        if (ts.isConstructorDeclaration(m) || !m.name) continue;
        const name = m.name.getText(sf);
        if (has(m, ts.SyntaxKind.StaticKeyword)) {
          e.staticMembers.add(name);
          continue;
        }
        // Instance fields, abstract members and optional methods have no presence on the prototype.
        if (has(m, ts.SyntaxKind.AbstractKeyword)) continue;
        if (ts.isMethodDeclaration(m) && !m.questionToken) e.instanceMembers.add(name);
        else if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) e.instanceMembers.add(name);
      }
    }
  }
  return out;
}

const official = readOfficialExports();
const exported = ours as Record<string, unknown>;

/** Fails with one readable line per problem instead of a diff of two huge arrays. */
function expectNoProblems(title: string, problems: string[]): void {
  if (problems.length > 0) {
    expect.fail(`${title} (${problems.length}):\n  - ${problems.sort().join('\n  - ')}`);
  }
}

describe('obsidian module — runtime export parity with the official typings', () => {
  it('finds the official surface', () => {
    // Guards against the parser silently matching nothing after a typings format change.
    expect(official.size).toBeGreaterThan(100);
    for (const name of ['Plugin', 'TFile', 'Vault', 'Workspace', 'MarkdownView', 'Notice', 'requestUrl', 'moment']) {
      expect(official.has(name), name).toBe(true);
    }
    expect(official.get('Component')?.instanceMembers.has('registerEvent')).toBe(true);
    expect(official.get('Vault')?.staticMembers.has('recurseChildren')).toBe(true);
  });

  it('exports every official runtime name', () => {
    const missing = [...official.keys()].filter((name) => !(name in exported));
    expectNoProblems('Official runtime exports missing from web/src/obsidian/index.ts', missing);
  });

  it('exports nothing the official module does not', () => {
    const extra = Object.keys(exported).filter((name) => !official.has(name) && !ALLOWED_EXTRA_EXPORTS.has(name));
    expectNoProblems('Exports that the official module does not have (remove them or add to ALLOWED_EXTRA_EXPORTS)', extra);
  });

  it('exports each name with the right runtime kind', () => {
    const problems: string[] = [];
    for (const [name, { kind }] of official) {
      if (!(name in exported)) continue; // reported by the test above
      const actual = typeof exported[name];
      if ((kind === 'class' || kind === 'function') && actual !== 'function') {
        problems.push(`${name}: official ${kind}, ours is ${actual}`);
      } else if (kind === 'enum' && (actual !== 'object' || exported[name] === null)) {
        problems.push(`${name}: official enum, ours is ${exported[name] === null ? 'null' : actual}`);
      } else if (kind === 'variable' && (exported[name] === undefined || exported[name] === null)) {
        problems.push(`${name}: official const, ours is ${String(exported[name])}`);
      }
    }
    expectNoProblems('Exports with the wrong runtime kind', problems);
  });

  it('has every official enum member', () => {
    const problems: string[] = [];
    for (const [name, { kind, enumMembers }] of official) {
      const value = exported[name];
      if (kind !== 'enum' || typeof value !== 'object' || value === null) continue;
      for (const member of enumMembers) if (!(member in value)) problems.push(`${name}.${member}`);
    }
    expectNoProblems('Enum members missing', problems);
  });

  it('has every official method and accessor on each class', () => {
    const problems: string[] = [];
    for (const [name, { kind, instanceMembers, staticMembers }] of official) {
      const cls = exported[name];
      if (kind !== 'class' || typeof cls !== 'function') continue;
      // `in` walks the prototype chain and never invokes a getter.
      const proto = (cls as { prototype: object }).prototype;
      for (const member of instanceMembers) if (!(member in proto)) problems.push(`${name}.prototype.${member}`);
      for (const member of staticMembers) if (!(member in cls)) problems.push(`${name}.${member} (static)`);
    }
    expectNoProblems('Class members missing', problems);
  });

  it('keeps the official inheritance chain', () => {
    // Plugins rely on `instanceof` across the hierarchy (`file instanceof TFile`, `view instanceof ItemView`).
    // Internal intermediate classes are fine; the official base only has to be somewhere in the chain.
    const problems: string[] = [];
    for (const [name, { kind, base }] of official) {
      const cls = exported[name];
      const baseCls = base === undefined ? undefined : exported[base];
      if (kind !== 'class' || typeof cls !== 'function' || typeof baseCls !== 'function') continue;
      if (!((cls as { prototype: object }).prototype instanceof baseCls)) problems.push(`${name} must extend ${base}`);
    }
    expectNoProblems('Classes with the wrong base class', problems);
  });
});
