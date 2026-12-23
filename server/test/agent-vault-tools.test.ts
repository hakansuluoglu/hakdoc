import fs from 'node:fs/promises';
import path from 'node:path';
import moment from 'moment';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../shared/agent/protocol.ts';
import { fillTemplate } from '../agent/tools/daily.ts';
import { appendMarkdown } from '../agent/tools/write.ts';
import { startAgentServer, toolResults, type AgentTestServer } from './agent-helpers.ts';

let t: AgentTestServer;
let sessionId: string;

beforeEach(async () => {
  t = await startAgentServer();
  await t.agent('PUT', '/settings', { writeMode: 'auto', excludedFolders: ['Private'] });
  sessionId = await t.session();
});

afterEach(() => t.stop());

interface CallResult {
  content: string;
  isError: boolean;
  json: any;
  events: AgentEvent[];
}

async function calls(list: Array<[name: string, input: unknown]>, context: Record<string, unknown> = {}): Promise<CallResult[]> {
  const before = t.backend.requests.length;
  t.backend.script({ tools: list.map(([name, input], i) => ({ id: `toolu_${before}_${i}`, name, input })) }, { text: 'ok' });
  const { turnId, seq } = await t.turn(sessionId, 'run the tools', { context });
  const events = await t.finished(sessionId, turnId, seq - 1);
  return toolResults(t.backend.requests[before + 1]!).map((result) => {
    let json: unknown;
    try {
      json = JSON.parse(result.content);
    } catch {
      json = undefined;
    }
    return { content: result.content, isError: result.is_error, json, events };
  });
}

const call = async (name: string, input: unknown, context: Record<string, unknown> = {}): Promise<CallResult> => (await calls([[name, input]], context))[0]!;

describe('move_path', () => {
  beforeEach(async () => {
    await t.write('Projects/Plan.md', '# Plan\n\nSee [[Ideas]] and [the list](Ideas.md).\n');
    await t.write('Projects/Ideas.md', '# Ideas\n\nBack to [[Plan]].\n');
    await t.write('Home.md', 'Start: [[Ideas]], [[Ideas#Ideas|the heading]], ![[Ideas]] and [[Plan]].\n');
    await t.write('Private/Diary.md', 'Thought about [[Ideas]] today.\n');
    await t.write('Other/Unrelated.md', 'Nothing to see, [[Plan]] only.\n');
    await t.write('Projects/pic.png', 'png');
  });

  it('renames a note and rewrites the links to it in one change', async () => {
    const result = await call('move_path', { from: 'Projects/Ideas.md', to: 'Projects/Brainstorm.md' });
    expect(result.isError).toBe(false);
    const change = result.events.find((event) => event.type === 'change.proposed') as Extract<AgentEvent, { type: 'change.proposed' }>;
    expect(change.change.files[0]).toMatchObject({ op: 'move', path: 'Projects/Brainstorm.md', fromPath: 'Projects/Ideas.md', newHash: null, diff: '' });
    expect(change.change.files.slice(1).map((file) => [file.op, file.path])).toEqual([
      ['modify', 'Home.md'],
      ['modify', 'Private/Diary.md'],
      ['modify', 'Projects/Plan.md'],
    ]);
    expect(change.change.summary).toBe('Move Projects/Ideas.md → Projects/Brainstorm.md (links updated in 3 notes)');

    expect(await t.exists('Projects/Ideas.md')).toBe(false);
    expect(await t.read('Projects/Brainstorm.md')).toBe('# Ideas\n\nBack to [[Plan]].\n');
    expect(await t.read('Home.md')).toBe('Start: [[Brainstorm]], [[Brainstorm#Ideas|the heading]], ![[Brainstorm]] and [[Plan]].\n');
    expect(await t.read('Projects/Plan.md')).toBe('# Plan\n\nSee [[Brainstorm]] and [the list](Brainstorm.md).\n');
    expect(await t.read('Other/Unrelated.md')).toBe('Nothing to see, [[Plan]] only.\n');
    // The excluded note's link is fixed too (it would break otherwise) ...
    expect(await t.read('Private/Diary.md')).toBe('Thought about [[Brainstorm]] today.\n');
    // ... but the model only learns how many such notes there were, never which.
    expect(result.json).toEqual({
      status: 'applied',
      from: 'Projects/Ideas.md',
      to: 'Projects/Brainstorm.md',
      updated_links_in: ['Home.md', 'Projects/Plan.md'],
      updated_links_elsewhere: 1,
      change_id: change.change.id,
    });
    expect(result.content).not.toContain('Diary');

    // The index follows at once: a second call in the same session sees the new name.
    const info = await call('get_note_info', { path: 'Projects/Brainstorm.md', include: ['backlinks'] });
    expect(info.json.backlinks.map((backlink: { path: string }) => backlink.path)).toEqual(['Home.md', 'Home.md', 'Home.md', 'Projects/Plan.md', 'Projects/Plan.md']);
    expect((await call('get_note_info', { path: 'Projects/Ideas.md' })).isError).toBe(true);
  });

  it('moving a note without changing its name leaves links that still resolve as they are', async () => {
    const result = await call('move_path', { from: 'Projects/Ideas.md', to: 'Archive/2026/Ideas.md' });
    // Every link still finds the note by its name, so none is touched (vault-format.md section 2.8).
    expect(result.json).toMatchObject({ status: 'applied', updated_links_in: [], updated_links_elsewhere: 0 });
    expect(await t.read('Home.md')).toContain('[[Ideas]]');
    expect(await t.read('Private/Diary.md')).toBe('Thought about [[Ideas]] today.\n');
    expect(await t.read('Projects/Plan.md')).toBe('# Plan\n\nSee [[Ideas]] and [the list](Ideas.md).\n');
    expect(await t.read('Archive/2026/Ideas.md')).toBe('# Ideas\n\nBack to [[Plan]].\n');
  });

  it('moves a folder with everything in it, and undo brings it back', async () => {
    const [moved] = await calls([['move_path', { from: 'Projects', to: 'Work/Active' }]]);
    expect(moved!.json).toMatchObject({ status: 'applied', from: 'Projects', to: 'Work/Active' });
    expect(await t.exists('Projects')).toBe(false);
    expect((await fs.readdir(path.join(t.vaultDir, 'Work', 'Active'))).sort()).toEqual(['Ideas.md', 'Plan.md', 'pic.png']);
    expect(await t.read('Home.md')).toContain('[[Ideas]]');

    const turnId = moved!.events.at(-1)!.type === 'turn.finished' ? (moved!.events.at(-1) as { turnId: string }).turnId : '';
    const undone = await (await t.agent('POST', `/turns/${turnId}/undo`, {})).json();
    expect(undone.conflicts).toEqual([]);
    expect((await fs.readdir(path.join(t.vaultDir, 'Projects'))).sort()).toEqual(['Ideas.md', 'Plan.md', 'pic.png']);
    expect(await t.exists('Work/Active')).toBe(false);
    expect(await t.read('Projects/Plan.md')).toBe('# Plan\n\nSee [[Ideas]] and [the list](Ideas.md).\n');
  });

  it('refuses what it should not do', async () => {
    const results = await calls([
      ['move_path', { from: 'Projects/Ideas.md', to: 'Projects/Plan.md' }],
      ['move_path', { from: 'Projects/Nope.md', to: 'Projects/X.md' }],
      ['move_path', { from: 'Projects', to: 'Projects/Inner' }],
      ['move_path', { from: 'Projects/Ideas.md', to: 'Projects/Ideas.md' }],
      ['move_path', { from: 'Projects/pic.png', to: 'Projects/pic.md' }],
      ['move_path', { from: 'Projects/Ideas.md', to: 'Private/Ideas.md' }],
      ['move_path', { from: 'Private/Diary.md', to: 'Diary.md' }],
      ['move_path', { from: 'Projects/Ideas.md', to: '.trash/Ideas.md' }],
      ['move_path', { from: 'Projects/pic.png', to: 'Projects/photo.png' }],
    ]);
    expect(results.slice(0, 8).every((result) => result.isError)).toBe(true);
    expect(results[0]!.content).toBe('Projects/Plan.md already exists.');
    expect(results[1]!.content).toBe('Projects/Nope.md does not exist.');
    expect(results[2]!.content).toBe('A folder cannot be moved into itself.');
    // An attachment may be renamed as long as it keeps its type.
    expect(results[8]!.isError).toBe(false);
    expect(await t.exists('Projects/photo.png')).toBe(true);
    expect(await t.exists('Private/Ideas.md')).toBe(false);
    expect(await t.exists('Diary.md')).toBe(false);

    // A folder that holds an excluded folder cannot be moved as a whole.
    await t.agent('PUT', '/settings', { excludedFolders: ['Private', 'Other/Secret'] });
    await t.write('Other/Secret/Hidden.md', 'x');
    expect((await call('move_path', { from: 'Other', to: 'Elsewhere' })).content).toContain('excluded');
    expect(await t.exists('Other/Secret/Hidden.md')).toBe(true);
  });

  it('puts everything back when one write of a multi-file change fails', async () => {
    // The note that links to the moved one sits in a folder that cannot be written to.
    await t.write('Locked/Reader.md', 'reads [[Ideas]] closely\n');
    await call('list_files', {});
    await fs.chmod(path.join(t.vaultDir, 'Locked'), 0o555);
    try {
      const result = await call('move_path', { from: 'Projects/Ideas.md', to: 'Projects/Brainstorm.md' });
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/^Could not write Locked\/Reader\.md: E/);
      expect(result.events.find((event) => event.type === 'change.failed')).toMatchObject({ status: 'failed' });
      // The move and the rewrites that had already happened were rolled back.
      expect(await t.exists('Projects/Brainstorm.md')).toBe(false);
      expect(await t.read('Projects/Ideas.md')).toBe('# Ideas\n\nBack to [[Plan]].\n');
      expect(await t.read('Home.md')).toContain('[[Ideas]], [[Ideas#Ideas|the heading]]');
      expect(await t.read('Projects/Plan.md')).toContain('[[Ideas]]');
      expect(await t.read('Locked/Reader.md')).toBe('reads [[Ideas]] closely\n');
      expect(result.events.at(-1)).toMatchObject({ type: 'turn.finished', undoable: false });
    } finally {
      await fs.chmod(path.join(t.vaultDir, 'Locked'), 0o755);
    }
  });
});

describe('append_to_daily_note', () => {
  it('uses the defaults when the vault has no daily-note settings, and the user\'s local date', async () => {
    // 23:30 on the 23rd in Istanbul is still the 23rd, although it is the 23rd 20:30 in UTC ...
    const evening = await call('append_to_daily_note', { content: 'evening note' }, { localTime: '2026-12-23T23:30:00+03:00' });
    expect(evening.json).toMatchObject({ status: 'applied', path: '2026-12-23.md', created: true });
    expect(await t.read('2026-12-23.md')).toBe('evening note\n');
    // ... and 00:30 on the 24th there is the 24th, although UTC still says the 23rd.
    const night = await call('append_to_daily_note', { content: 'past midnight' }, { localTime: '2026-12-24T00:30:00+03:00' });
    expect(night.json).toMatchObject({ path: '2026-12-24.md', created: true });

    const again = await call('append_to_daily_note', { content: 'second entry', heading: 'Log' }, { localTime: '2026-12-23T23:45:00+03:00' });
    expect(again.json).toMatchObject({ path: '2026-12-23.md', created: false });
    expect(await t.read('2026-12-23.md')).toBe('evening note\n\n## Log\n\nsecond entry\n');

    const dated = await call('append_to_daily_note', { content: 'for another day', date: '2027-01-05' });
    expect(dated.json).toMatchObject({ path: '2027-01-05.md', created: true });
    expect((await call('append_to_daily_note', { content: 'x', date: '2027-02-30' })).content).toContain('not a calendar date');
    expect((await call('append_to_daily_note', { content: 'x', date: 'tomorrow' })).isError).toBe(true);
  });

  it('follows the vault\'s daily-note settings: folder, format with subfolders, and template', async () => {
    await t.write('.obsidian/daily-notes.json', JSON.stringify({ folder: 'Journal', format: 'YYYY/MM/YYYY-MM-DD', template: 'Templates/Daily' }));
    await t.write('Templates/Daily.md', '# {{title}}\n\nCreated {{date}} at {{time}} ({{DATE:YYYY}}) {{unknown}}\n\n## Log\n\n## Tasks\n');
    const result = await call('append_to_daily_note', { content: '- did a thing', date: '2026-03-05', heading: 'log' }, { localTime: '2026-12-23T00:21:00+03:00' });
    expect(result.json).toMatchObject({ status: 'applied', path: 'Journal/2026/03/2026-03-05.md', created: true });
    // {{title}} is the whole formatted name; {{date}} and {{time}} are now, not the note's day.
    expect(await t.read('Journal/2026/03/2026-03-05.md')).toMatch(
      /^# 2026\/03\/2026-03-05\n\nCreated \d{4}-\d{2}-\d{2} at \d{2}:\d{2} \(\d{4}\) \{\{unknown\}\}\n\n## Log\n\n- did a thing\n\n## Tasks\n$/,
    );
    // An existing daily note is found without regard to case.
    await t.write('Journal/2026/03/2026-03-06.MD', 'already here\n');
    const existing = await call('append_to_daily_note', { content: 'more', date: '2026-03-06' });
    expect(existing.json).toMatchObject({ path: 'Journal/2026/03/2026-03-06.MD', created: false });
    expect(await t.read('Journal/2026/03/2026-03-06.MD')).toBe('already here\nmore\n');
  });

  it('falls back to the vault\'s new-note folder, and refuses a daily folder the agent may not write to', async () => {
    await t.write('.obsidian/app.json', JSON.stringify({ newFileLocation: 'folder', newFileFolderPath: 'Inbox' }));
    await t.write('Inbox/.keep', '');
    expect((await call('append_to_daily_note', { content: 'x', date: '2026-01-01' })).json.path).toBe('Inbox/2026-01-01.md');

    await t.write('.obsidian/daily-notes.json', JSON.stringify({ folder: 'Private/Journal' }));
    const refused = await call('append_to_daily_note', { content: 'x', date: '2026-01-02' });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('cannot be written by the agent');
    expect(await t.exists('Private/Journal/2026-01-02.md')).toBe(false);
  });

  it('fills template variables the way the daily-notes feature does', () => {
    const now = moment.parseZone('2026-12-23T00:21:00+03:00');
    expect(fillTemplate('Template: {{title}} {{date}} {{time}} {{date:YYYY}} {{time:HH}} {{TITLE}} {{Date}}', '2026/03/2026-03-05', now)).toBe(
      'Template: 2026/03/2026-03-05 2026-12-23 00:21 2026 00 2026/03/2026-03-05 2026-12-23',
    );
    expect(fillTemplate('{{other}} <% tp.date.now() %> $1', 'x', now)).toBe('{{other}} <% tp.date.now() %> $1');
  });
});

describe('appendMarkdown', () => {
  it('appends at the end with exactly one line break before the addition', () => {
    expect(appendMarkdown('', 'first')).toBe('first\n');
    expect(appendMarkdown('one', 'two')).toBe('one\ntwo\n');
    expect(appendMarkdown('one\n\n\n', 'two\n\n')).toBe('one\ntwo\n');
    expect(appendMarkdown('one  \n', 'two')).toBe('one  \ntwo\n');
    expect(appendMarkdown('one\r\ntwo\r\n', 'three')).toBe('one\r\ntwo\r\nthree\r\n');
  });

  it('appends at the end of the section under a heading', () => {
    const note = '# Title\n\n## Log\n- a\n- b\n\n### Sub\ndeep\n\n## Next\nrest\n';
    expect(appendMarkdown(note, '- c', 'log')).toBe('# Title\n\n## Log\n- a\n- b\n\n### Sub\ndeep\n- c\n\n## Next\nrest\n');
    expect(appendMarkdown(note, 'more', ' Sub ')).toBe('# Title\n\n## Log\n- a\n- b\n\n### Sub\ndeep\nmore\n\n## Next\nrest\n');
    expect(appendMarkdown(note, 'tail', 'Next')).toBe('# Title\n\n## Log\n- a\n- b\n\n### Sub\ndeep\n\n## Next\nrest\ntail\n');
    expect(appendMarkdown('## Empty\n\n## After\n', 'x', 'Empty')).toBe('## Empty\n\nx\n\n## After\n');
  });

  it('creates the heading at the end when it is missing, and ignores headings inside code', () => {
    expect(appendMarkdown('text\n', 'x', 'New')).toBe('text\n\n## New\n\nx\n');
    expect(appendMarkdown('', 'x', 'New')).toBe('## New\n\nx\n');
    expect(appendMarkdown('```\n## Fake\n```\n', 'x', 'Fake')).toBe('```\n## Fake\n```\n\n## Fake\n\nx\n');
  });

  it('trims trailing line breaks only, in time linear in a long run of them', () => {
    expect(appendMarkdown('one\r\r\n', 'two\n\r\n')).toBe('one\r\r\ntwo\r\n');
    expect(appendMarkdown('one\r', 'two')).toBe('one\r\ntwo\n');
    // A long run of line breaks followed by other text made a backtracking pattern take seconds.
    const run = '\n'.repeat(50_000) + 'x';
    const started = performance.now();
    expect(appendMarkdown(run, run)).toBe(run + '\n' + run + '\n');
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('the index follows the vault', () => {
  it('sees notes that were created, changed and removed outside the agent', async () => {
    await t.write('A.md', '# A\n\nlinks to [[B]]\n');
    await t.write('B.md', '# B\n');
    const first = await call('get_note_info', { path: 'B.md', include: ['backlinks'] });
    expect(first.json.backlinks.map((backlink: { path: string }) => backlink.path)).toEqual(['A.md']);

    // The user works in the app meanwhile: a new note links to B, and A stops linking to it.
    await t.write('C.md', '---\naliases: [Third]\n---\nsee [[B]] #fresh\n');
    await t.write('A.md', '# A\n\nno links any more, but a longer text\n');
    await expect
      .poll(async () => (await call('get_note_info', { path: 'B.md', include: ['backlinks'] })).json.backlinks.map((backlink: { path: string }) => backlink.path), { timeout: 10_000 })
      .toEqual(['C.md']);
    expect((await call('search_vault', { query: 'third', scope: 'path' })).json.results.map((result: { path: string }) => result.path)).toEqual(['C.md']);
    expect((await call('search_vault', { query: 'fresh', scope: 'tag' })).json.results.map((result: { path: string }) => result.path)).toEqual(['C.md']);

    await fs.rm(path.join(t.vaultDir, 'C.md'));
    await expect
      .poll(async () => (await call('get_note_info', { path: 'B.md', include: ['backlinks'] })).json.backlinks, { timeout: 10_000 })
      .toEqual([]);
  });
});
