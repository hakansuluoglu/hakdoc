import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../shared/agent/protocol.ts';
import { AGENT_TOOLS } from '../agent/tools/registry.ts';
import { startAgentServer, toolResults, type AgentTestServer } from './agent-helpers.ts';

let t: AgentTestServer;
let sessionId: string;
let outsideDir: string;

/** Text that must never reach the model: every tool result of this file is checked for it. */
const SECRETS = ['config-secret-text', 'hidden-note-text', 'diary-secret-text', 'outside-secret-text', 'plugin-key-text'];
const everyResult: string[] = [];

interface CallResult {
  content: string;
  isError: boolean;
  json: any;
  events: AgentEvent[];
}

/** Have the scripted model issue these tool calls in one response and return what each got back. */
async function calls(...list: Array<[name: string, input: unknown]>): Promise<CallResult[]> {
  const before = t.backend.requests.length;
  t.backend.script({ tools: list.map(([name, input], i) => ({ id: `toolu_${before}_${i}`, name, input })) }, { text: 'ok' });
  const { turnId, seq } = await t.turn(sessionId, 'run the tools');
  const events = await t.finished(sessionId, turnId, seq - 1);
  return toolResults(t.backend.requests[before + 1]!).map((result) => {
    everyResult.push(result.content);
    let json: unknown;
    try {
      json = JSON.parse(result.content);
    } catch {
      json = undefined;
    }
    return { content: result.content, isError: result.is_error, json, events };
  });
}

async function call(name: string, input: unknown): Promise<CallResult> {
  return (await calls([name, input]))[0]!;
}

beforeAll(async () => {
  t = await startAgentServer();
  outsideDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-outside-')));
  await fs.writeFile(path.join(outsideDir, 'secret.md'), 'outside-secret-text\n');

  await t.write('Notes/Alpha.md', '# Alpha\n\nSee [[Beta]], [[Secret]] and [[Diary]].\nTagged #project here.\n\n## Details\nneedle in alpha\n');
  await t.write('Notes/Beta.md', '---\naliases: [Second]\ntags: [topic/sub]\n---\n# Beta\n\n## Part\nBack to [[Alpha]] and ![[Alpha#Details]].\n');
  await t.write('Notes/Gamma.txt', 'plain text needle\n');
  await t.write('Notes/script.js', 'console.log("needle")\n');
  await t.write('Notes/image.png', 'not really a png');
  await t.write('Notes/.hidden/Secret.md', 'hidden-note-text needle [[Alpha]]\n');
  await t.write('Private/Diary.md', 'diary-secret-text needle, mentions [[Alpha]]\n#project\n');
  await t.write('.obsidian/app.json', '{"note":"config-secret-text needle"}');
  await t.write('.obsidian/plugins/x/data.json', '{"apiKey":"plugin-key-text"}');
  await t.write('.trash/Old.md', 'hidden-note-text in trash\n');
  await t.write('Big.md', ('line of text number\n'.repeat(10) + '\n').repeat(3000));
  await t.write('Huge.md', 'x'.repeat(1024 * 1024 + 10));
  await t.write('binary.md', Buffer.from([0xff, 0xfe, 0x00, 0x41]).toString('latin1'));
  await fs.writeFile(path.join(t.vaultDir, 'binary.md'), Buffer.from([0xff, 0xfe, 0x00, 0x41]));

  // Links that try to get around the rules.
  await fs.symlink(path.join(outsideDir, 'secret.md'), path.join(t.vaultDir, 'Notes', 'link-out.md'));
  await fs.symlink(outsideDir, path.join(t.vaultDir, 'Notes', 'out-dir'));
  await fs.symlink(path.join(t.vaultDir, '.obsidian'), path.join(t.vaultDir, 'Notes', 'cfg'));
  await fs.symlink(path.join(t.vaultDir, 'Private'), path.join(t.vaultDir, 'Notes', 'priv'));
  await fs.symlink(path.join(t.vaultDir, 'Notes', '.hidden', 'Secret.md'), path.join(t.vaultDir, 'Notes', 'link-hidden.md'));

  await t.agent('PUT', '/settings', { writeMode: 'auto', excludedFolders: ['Private'], limits: { maxIterations: 5 } });
  sessionId = await t.session();
});

afterAll(async () => {
  await t.stop();
  await fs.rm(outsideDir, { recursive: true, force: true });
});

const HOSTILE = [
  '../outside.md',
  'Notes/../../outside.md',
  '/etc/passwd',
  '/Notes/Alpha.md',
  'Notes\\Alpha.md',
  'C:/Windows/x.md',
  '~/x.md',
  'Notes/./Alpha.md',
  'Notes/\u0000.md',
  '.obsidian/app.json',
  '.obsidian/plugins/x/data.json',
  '.trash/Old.md',
  '.git/config',
  'Notes/.hidden/Secret.md',
  'Private/Diary.md',
  'Notes/link-out.md',
  'Notes/out-dir/secret.md',
  'Notes/cfg/app.json',
  'Notes/priv/Diary.md',
  'Notes/link-hidden.md',
];

describe('path confinement', () => {
  it('sends the tool list of the design, each with eager input streaming', () => {
    expect(AGENT_TOOLS.map((tool) => tool.name)).toEqual([
      'list_files',
      'read_note',
      'search_vault',
      'get_note_info',
      'write_note',
      'edit_note',
      'append_to_note',
      'append_to_daily_note',
      'move_path',
    ]);
    expect(AGENT_TOOLS.every((tool) => tool.eager_input_streaming === true && tool.input_schema.additionalProperties === false)).toBe(true);
    // No delete, no shell, no network.
    expect(AGENT_TOOLS.some((tool) => /delete|remove|trash|shell|bash|exec|fetch|http|web/i.test(tool.name))).toBe(false);
  });

  it('read_note refuses every hostile path', async () => {
    const results = await calls(...HOSTILE.map((hostile): [string, unknown] => ['read_note', { path: hostile }]));
    for (const [i, result] of results.entries()) {
      expect(result.isError, HOSTILE[i]).toBe(true);
      expect(result.json, HOSTILE[i]).toBeUndefined();
    }
    expect(results[0]!.content).toContain('not a valid vault path');
    expect(results[2]!.content).toContain('not an absolute path');
    expect(results[4]!.content).toContain('"\\" and ":" are not allowed');
    expect(results[9]!.content).toContain('hidden from the agent');
    expect(results[14]!.content).toContain('excluded');
    expect(results[15]!.content).toContain('outside the vault');
    expect(results[17]!.content).toContain('link into a hidden folder');
    expect(results[18]!.content).toContain('excluded');
  });

  it('get_note_info, list_files and search_vault refuse hostile paths and folders', async () => {
    const results = await calls(
      ...HOSTILE.map((hostile): [string, unknown] => ['get_note_info', { path: hostile }]),
      ...['.obsidian', 'Private', '../', '/', 'Notes/cfg', 'Notes/priv', 'Notes/out-dir', 'Notes/.hidden'].flatMap((folder): Array<[string, unknown]> => [
        ['list_files', { folder }],
        ['search_vault', { query: 'needle', folder }],
      ]),
    );
    for (const result of results) expect(result.isError, result.content).toBe(true);
  });

  it('the write tools refuse hostile paths and leave the disk alone', async () => {
    const list: Array<[string, unknown]> = [];
    for (const hostile of HOSTILE) {
      list.push(['write_note', { path: hostile, content: 'pwned', if_exists: 'overwrite' }]);
      list.push(['edit_note', { path: hostile, edits: [{ old_text: 'e', new_text: 'pwned' }] }]);
      list.push(['append_to_note', { path: hostile, content: 'pwned' }]);
      list.push(['move_path', { from: hostile, to: 'Notes/Stolen.md' }]);
      list.push(['move_path', { from: 'Notes/Gamma.txt', to: hostile }]);
    }
    await t.agent('PUT', '/settings', { limits: { maxIterations: 5 } });
    const results = await calls(...list);
    for (const [i, result] of results.entries()) expect(result.isError, JSON.stringify(list[i])).toBe(true);
    expect(results[0]!.events.some((event) => event.type === 'change.proposed')).toBe(false);

    expect(await fs.readFile(path.join(outsideDir, 'secret.md'), 'utf8')).toBe('outside-secret-text\n');
    expect(await fs.readdir(outsideDir)).toEqual(['secret.md']);
    expect(await t.read('.obsidian/app.json')).toBe('{"note":"config-secret-text needle"}');
    expect(await t.read('Private/Diary.md')).toContain('diary-secret-text');
    expect(await t.read('Notes/.hidden/Secret.md')).toContain('hidden-note-text');
    expect(await t.exists('Notes/Stolen.md')).toBe(false);
    expect(await t.exists('Notes/Gamma.txt')).toBe(true);
    expect(await t.exists(path.join('..', 'outside.md'))).toBe(false);
  });

  it('writes only the allowed file types and names', async () => {
    const results = await calls(
      ['write_note', { path: 'Notes/evil.js', content: 'alert(1)' }],
      ['write_note', { path: 'Notes/page.html', content: '<script>' }],
      ['write_note', { path: 'Notes/noextension', content: 'x' }],
      ['write_note', { path: 'Notes/what?.md', content: 'x' }],
      ['write_note', { path: 'Notes/a|b.md', content: 'x' }],
      ['write_note', { path: `Notes/${'n'.repeat(260)}.md`, content: 'x' }],
      ['write_note', { path: 'Notes/data.json', content: '{}' }],
      ['move_path', { from: 'Notes/Gamma.txt', to: 'Notes/Gamma.js' }],
      ['move_path', { from: 'Notes/image.png', to: 'Notes/image.md' }],
      ['write_note', { path: 'Notes/TooBig.md', content: 'x'.repeat(1024 * 1024 + 1) }],
    );
    for (const result of results) expect(result.isError, result.content).toBe(true);
    expect(results[0]!.content).toContain('must end in one of: .md, .canvas, .base, .txt, .csv');
    expect(results[3]!.content).toContain('character that file names cannot contain');
    expect(results[5]!.content).toContain('longer than 255 bytes');
    expect(results[9]!.content).toContain('larger than 1 MiB');
    expect((await fs.readdir(path.join(t.vaultDir, 'Notes'))).sort()).toEqual(
      ['.hidden', 'Alpha.md', 'Beta.md', 'Gamma.txt', 'cfg', 'image.png', 'link-hidden.md', 'link-out.md', 'out-dir', 'priv', 'script.js'].sort(),
    );
  });

  it('reads only text types, within the size limit', async () => {
    const [png, js, huge, binary, folder] = await calls(
      ['read_note', { path: 'Notes/image.png' }],
      ['read_note', { path: 'Notes/script.js' }],
      ['read_note', { path: 'Huge.md' }],
      ['read_note', { path: 'binary.md' }],
      ['read_note', { path: 'Notes' }],
    );
    expect(png!.content).toContain('not a text file the agent can read');
    expect(js!.isError).toBe(true);
    expect(huge!.content).toContain('larger than 1 MiB');
    expect(binary!.content).toBe('binary.md is not UTF-8 text.');
    expect(folder!.isError).toBe(true);
  });
});

describe('read tools', () => {
  it('list_files lists a folder, folders first, without hidden, excluded or linked-away entries', async () => {
    const root = await call('list_files', {});
    expect(root.json.entries.map((entry: { path: string; type: string }) => `${entry.type}:${entry.path}`)).toEqual([
      'folder:Notes',
      'file:Big.md',
      'file:Huge.md',
      'file:binary.md',
    ]);
    expect(root.json.truncated).toBe(false);
    expect(root.json.cursor).toBeUndefined();

    const all = await call('list_files', { folder: '', recursive: true });
    const paths = all.json.entries.map((entry: { path: string }) => entry.path);
    expect(paths).toEqual(['Notes', 'Big.md', 'Huge.md', 'Notes/Alpha.md', 'Notes/Beta.md', 'Notes/Gamma.txt', 'Notes/image.png', 'Notes/script.js', 'binary.md']);
    expect(all.json.entries.find((entry: { path: string }) => entry.path === 'Notes/Alpha.md')).toMatchObject({ type: 'file', size: expect.any(Number), mtime: expect.any(Number) });

    const notes = await call('list_files', { folder: 'Notes/' });
    expect(notes.json.entries.map((entry: { path: string }) => entry.path)).toEqual(['Notes/Alpha.md', 'Notes/Beta.md', 'Notes/Gamma.txt', 'Notes/image.png', 'Notes/script.js']);
    expect(notes.events.find((event) => event.type === 'tool.finished')).toMatchObject({ ok: true, summary: 'Listed Notes (5 entries)' });
  });

  it('list_files pages with a cursor and says when it was cut', async () => {
    const first = await call('list_files', { recursive: true, limit: 4 });
    expect(first.json.entries).toHaveLength(4);
    expect(first.json.truncated).toBe(true);
    const second = await call('list_files', { recursive: true, limit: 4, cursor: first.json.cursor });
    const third = await call('list_files', { recursive: true, limit: 4, cursor: second.json.cursor });
    expect(third.json.truncated).toBe(false);
    const paths = [...first.json.entries, ...second.json.entries, ...third.json.entries].map((entry: { path: string }) => entry.path);
    expect(paths).toHaveLength(9);
    expect(new Set(paths).size).toBe(9);
    expect((await call('list_files', { cursor: 'not-a-cursor' })).isError).toBe(true);
    expect((await call('list_files', { folder: 'Notes/Alpha.md' })).content).toBe('Notes/Alpha.md is a file, not a folder.');
    expect((await call('list_files', { folder: 'Nowhere' })).content).toBe('Nowhere does not exist.');
  });

  it('read_note returns raw text, line ranges, and truncates large files with a flag', async () => {
    const whole = await call('read_note', { path: 'Notes/Alpha.md' });
    expect(whole.json).toMatchObject({ path: 'Notes/Alpha.md', total_lines: 7, start_line: 1, end_line: 7, truncated: false });
    expect(whole.json.content).toBe(await t.read('Notes/Alpha.md'));

    const range = await call('read_note', { path: 'Notes/Alpha.md', start_line: 3, end_line: 4 });
    expect(range.json).toMatchObject({ start_line: 3, end_line: 4, truncated: false, content: 'See [[Beta]], [[Secret]] and [[Diary]].\nTagged #project here.\n' });

    const big = await call('read_note', { path: 'Big.md' });
    expect(big.json.truncated).toBe(true);
    expect(big.json.total_lines).toBe(33000);
    expect(big.json.content.length).toBeLessThanOrEqual(60_000);
    expect(big.content.length).toBeLessThanOrEqual(80_000);
    expect(big.json.end_line).toBeGreaterThan(1000);
    // The next range continues where the first stopped.
    const next = await call('read_note', { path: 'Big.md', start_line: big.json.end_line + 1 });
    expect(next.json.start_line).toBe(big.json.end_line + 1);
    expect(next.json.truncated).toBe(true);
    const tail = await call('read_note', { path: 'Big.md', start_line: 32990 });
    expect(tail.json).toMatchObject({ end_line: 33000, truncated: false });

    expect((await call('read_note', { path: 'Big.md', start_line: 70000 })).content).toContain('past the end');
    expect((await call('read_note', { path: 'Big.md', start_line: 5, end_line: 2 })).isError).toBe(true);
    expect((await call('read_note', { path: 'Notes/Nope.md' })).content).toBe('Notes/Nope.md does not exist.');
  });

  it('search_vault content: finds text, name matches first, never in hidden, excluded or unreadable files', async () => {
    const found = await call('search_vault', { query: 'needle' });
    expect(found.json.results.map((result: { path: string }) => result.path)).toEqual(['Notes/Alpha.md', 'Notes/Gamma.txt']);
    expect(found.json.results[0]).toEqual({ path: 'Notes/Alpha.md', name_match: false, matches: [{ line: 7, text: 'needle in alpha' }] });
    expect(found.json.truncated).toBe(false);

    const byName = await call('search_vault', { query: 'alpha' });
    expect(byName.json.results[0]).toMatchObject({ path: 'Notes/Alpha.md', name_match: true });
    expect(byName.json.results[0].matches.length).toBeLessThanOrEqual(3);
    expect(byName.json.results.map((result: { path: string }) => result.path)).toContain('Notes/Beta.md');

    // A file the agent may not read can match by name, but none of its lines are shown.
    const script = await call('search_vault', { query: 'script' });
    expect(script.json.results).toEqual([{ path: 'Notes/script.js', name_match: true, matches: [] }]);

    expect((await call('search_vault', { query: 'needle', folder: 'Notes', limit: 1 })).json).toMatchObject({ truncated: true, results: [{ path: 'Notes/Alpha.md' }] });
    expect((await call('search_vault', { query: 'zzz-not-there' })).json).toEqual({ results: [], truncated: false });
    expect((await call('search_vault', { query: '   ' })).isError).toBe(true);
  });

  it('search_vault path and tag scopes use names, aliases and tags from the index', async () => {
    const byAlias = await call('search_vault', { query: 'second', scope: 'path' });
    expect(byAlias.json.results).toEqual([{ path: 'Notes/Beta.md', name_match: true, matches: [] }]);
    const byName = await call('search_vault', { query: 'ALPHA', scope: 'path' });
    expect(byName.json.results.map((result: { path: string }) => result.path)).toEqual(['Notes/Alpha.md']);
    // "Diary" and "Secret" exist, but not for the agent.
    expect((await call('search_vault', { query: 'diary', scope: 'path' })).json.results).toEqual([]);
    expect((await call('search_vault', { query: 'secret', scope: 'path' })).json.results).toEqual([]);

    const tag = await call('search_vault', { query: '#project', scope: 'tag' });
    expect(tag.json.results).toEqual([{ path: 'Notes/Alpha.md', name_match: false, matches: [] }]);
    const nested = await call('search_vault', { query: 'topic', scope: 'tag' });
    expect(nested.json.results.map((result: { path: string }) => result.path)).toEqual(['Notes/Beta.md']);
    expect((await call('search_vault', { query: 'project', scope: 'tag', folder: 'Nowhere' })).json.results).toEqual([]);
  });

  it('get_note_info returns frontmatter, tags, outline, links and backlinks, hiding what the agent may not see', async () => {
    const beta = await call('get_note_info', { path: 'Notes/Beta.md' });
    expect(beta.json).toMatchObject({
      path: 'Notes/Beta.md',
      frontmatter: { aliases: ['Second'], tags: ['topic/sub'] },
      tags: ['#topic/sub'],
      outline: [
        { level: 1, text: 'Beta', line: 5 },
        { level: 2, text: 'Part', line: 7 },
      ],
      links: [
        { target: 'Alpha', resolved_path: 'Notes/Alpha.md', line: 8, embed: false },
        { target: 'Alpha#Details', resolved_path: 'Notes/Alpha.md', line: 8, embed: true },
      ],
      backlinks: [{ path: 'Notes/Alpha.md', line: 3, text: 'See [[Beta]], [[Secret]] and [[Diary]].' }],
      backlinks_truncated: false,
    });

    const alpha = await call('get_note_info', { path: 'Notes/Alpha.md' });
    // Links into the hidden and the excluded note are reported as unresolved.
    expect(alpha.json.links).toEqual([
      { target: 'Beta', resolved_path: 'Notes/Beta.md', line: 3, embed: false },
      { target: 'Secret', resolved_path: null, line: 3, embed: false },
      { target: 'Diary', resolved_path: null, line: 3, embed: false },
    ]);
    // The diary and the hidden note link here; neither is listed nor counted.
    expect(alpha.json.backlinks.map((backlink: { path: string }) => backlink.path)).toEqual(['Notes/Beta.md', 'Notes/Beta.md']);
    expect(alpha.json.tags).toEqual(['#project']);

    const only = await call('get_note_info', { path: 'Notes/Alpha.md', include: ['outline'] });
    expect(Object.keys(only.json).sort()).toEqual(['mtime', 'outline', 'path']);
    expect((await call('get_note_info', { path: 'Notes/Gamma.txt' })).content).toContain('not a Markdown note');
    expect((await call('get_note_info', { path: 'Notes/Nope.md' })).content).toBe('Notes/Nope.md does not exist.');
  });

  it('never returned text of a hidden, excluded or outside file in any result of this suite', () => {
    expect(everyResult.length).toBeGreaterThan(150);
    for (const result of everyResult) {
      for (const secret of SECRETS) expect(result.includes(secret), `${secret} leaked in: ${result.slice(0, 200)}`).toBe(false);
    }
    // And nothing of them was sent to the model in any other part of a request.
    const sent = JSON.stringify(t.backend.requests.map((request) => request.messages));
    for (const secret of SECRETS) expect(sent.includes(secret), secret).toBe(false);
  });
});
