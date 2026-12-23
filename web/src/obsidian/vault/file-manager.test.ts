import type * as O from 'obsidian';
import { afterEach, describe, expect, it } from 'vitest';
import { extractMetadata } from '../../../../shared/markdown/metadata.ts';
import { LinkResolver, fileToLinktext, resolveNoteLinks } from '../../../../shared/markdown/resolver.ts';
import type { AppInternal } from '../internal';
import { FileManager } from './file-manager';
import type { LinkUpdateChoice } from './file-manager';
import { HttpAdapter } from './http-adapter';
import { ChoiceModal } from './prompts';
import { FakeServer, settle } from './testing';
import { Vault } from './vault';

const vaults: Vault[] = [];

interface Options {
  config?: Record<string, unknown>;
  /** Answer to "update links?"; default: fail the test if asked. */
  links?: LinkUpdateChoice;
  /** Leave out the metadata cache, as while it is not built yet. */
  noMetadata?: boolean;
}

async function setup(files: Record<string, string>, options: Options = {}) {
  const server = new FakeServer({
    ...files,
    '.obsidian/app.json': JSON.stringify(options.config ?? {}),
    '.obsidian/appearance.json': '{"showRibbon": true}',
  });
  const { api, events } = server.client('tab-1');
  const adapter = new HttpAdapter(api);
  const app = { api, events: events.asServerEvents(), appId: '0123456789abcdef' } as unknown as AppInternal;
  const vault = new Vault(app, adapter, 'Test Vault');
  vault.sync.renameWindowMs = 15;
  vaults.push(vault);
  app.vault = vault;
  await vault.loadConfig();
  vault.populate(await api.tree());

  let active: O.TFile | null = null;
  (app as { workspace: unknown }).workspace = { getActiveFile: () => active };
  if (!options.noMetadata) {
    // A stand-in for the metadata owner's cache, computed from the files on the fake server.
    const resolver = () => new LinkResolver(vault.getFiles().map((file) => file.path));
    const cacheOf = (file: O.TFile) => (file.extension === 'md' ? extractMetadata(server.text(file.path) ?? '') : null);
    (app as { metadataCache: unknown }).metadataCache = {
      getFileCache: cacheOf,
      fileToLinktext: (file: O.TFile, sourcePath: string, omitMd = true) =>
        fileToLinktext(resolver(), file.path, sourcePath, omitMd, (vault.getConfig('newLinkFormat') as 'shortest') ?? 'shortest'),
      get resolvedLinks() {
        const out: Record<string, Record<string, number>> = {};
        for (const file of vault.getMarkdownFiles()) out[file.path] = resolveNoteLinks(resolver(), cacheOf(file)!, file.path).resolved;
        return out;
      },
    };
  }

  const fileManager = new FileManager(app);
  const asked: string[] = [];
  const notices: string[] = [];
  fileManager.confirmLinkUpdate = async (links, count) => {
    asked.push(`links:${links}/${count}`);
    if (!options.links) throw new Error('the user was asked about links unexpectedly');
    return options.links;
  };
  fileManager.notify = (message) => void notices.push(message);
  return { server, vault, fileManager, asked, notices, setActive: (file: O.TFile | null) => (active = file) };
}

afterEach(() => {
  for (const vault of vaults.splice(0)) vault.dispose();
  localStorage.clear();
});

describe('FileManager.renameFile', () => {
  it('rewrites only the links whose target changed (rename with a namesake elsewhere)', async () => {
    const h = await setup(
      {
        'A/Target.md': 'target',
        'B/Target.md': 'other target',
        'A/Source.md': 'full [[A/Target]] short [[Target]] heading [[Target#Part|see part]]',
        'B/Other.md': 'this one means its neighbour: [[Target]]',
      },
      { config: { alwaysUpdateLinks: true } },
    );
    await h.fileManager.renameFile(h.vault.getFileByPath('A/Target.md')!, 'A/Renamed.md');
    expect(h.server.text('A/Renamed.md')).toBe('target');
    expect(h.server.text('A/Source.md')).toBe('full [[Renamed]] short [[Renamed]] heading [[Renamed#Part|see part]]');
    expect(h.server.text('B/Other.md')).toBe('this one means its neighbour: [[Target]]');
    expect(h.notices).toEqual(['Updated 3 links in 1 file.']);
    expect(h.asked).toEqual([]);
  });

  it('leaves links alone that still resolve after a move, and fixes the ones that do not', async () => {
    const h = await setup(
      {
        'Notes/Alpha.md': '# Alpha',
        'Archive/keep.md': '',
        'Home.md': '[[Alpha]] [[Alpha#^blk1]] ![[Alpha#Heading Two]] [md alpha](Notes/Alpha.md) [[Notes/Alpha|Alpha]]',
      },
      { config: { alwaysUpdateLinks: true } },
    );
    await h.fileManager.renameFile(h.vault.getFileByPath('Notes/Alpha.md')!, 'Archive/Alpha.md');
    expect(h.server.text('Home.md')).toBe('[[Alpha]] [[Alpha#^blk1]] ![[Alpha#Heading Two]] [md alpha](Alpha.md) [[Alpha|Alpha]]');
  });

  it('follows the rename of an attachment and keeps the embed size', async () => {
    const h = await setup({ 'assets/pic.png': 'png', 'Home.md': '![[pic.png|100x50]] and ![alt](assets/pic.png)' }, { config: { alwaysUpdateLinks: true } });
    await h.fileManager.renameFile(h.vault.getFileByPath('assets/pic.png')!, 'assets/photo.png');
    expect(h.server.text('Home.md')).toBe('![[photo.png|100x50]] and ![alt](photo.png)');
  });

  it('updates links into a renamed folder and links inside notes that moved with it', async () => {
    const h = await setup(
      {
        'Old/a.md': 'sibling: [[./b]] and [[Elsewhere]]',
        'Old/b.md': 'b',
        'Elsewhere.md': 'e',
        'Home.md': '[[Old/a]] [[Old/b|bee]] [[b]]',
      },
      { config: { alwaysUpdateLinks: true } },
    );
    await h.fileManager.renameFile(h.vault.getFolderByPath('Old')!, 'New');
    expect(h.server.text('Home.md')).toBe('[[a]] [[b|bee]] [[b]]');
    expect(h.server.text('New/a.md')).toBe('sibling: [[./b]] and [[Elsewhere]]');
    expect(h.vault.getFileByPath('New/b.md')).not.toBeNull();
  });

  it('rewrites frontmatter links', async () => {
    const h = await setup({ 'People/Ada.md': '', 'Note.md': '---\nauthor: "[[People/Ada]]"\n---\nbody [[People/Ada]]' }, { config: { alwaysUpdateLinks: true } });
    await h.fileManager.renameFile(h.vault.getFileByPath('People/Ada.md')!, 'People/Ada Lovelace.md');
    expect(h.server.text('Note.md')).toBe('---\nauthor: "[[Ada Lovelace]]"\n---\nbody [[Ada Lovelace]]');
  });

  it('asks when alwaysUpdateLinks is off and obeys the answer', async () => {
    const files = { 'a.md': '', 'Home.md': '[[a]]', 'Second.md': '[[a]] and [[a|again]]' };
    const never = await setup(files, { links: 'never' });
    await never.fileManager.renameFile(never.vault.getFileByPath('a.md')!, 'b.md');
    expect(never.asked).toEqual(['links:3/2']);
    expect(never.server.text('b.md')).toBe('');
    expect(never.server.text('Home.md')).toBe('[[a]]');

    const once = await setup(files, { links: 'once' });
    await once.fileManager.renameFile(once.vault.getFileByPath('a.md')!, 'b.md');
    expect(once.server.text('Home.md')).toBe('[[b]]');
    expect(once.server.text('Second.md')).toBe('[[b]] and [[b|again]]');
    expect(once.vault.getConfig('alwaysUpdateLinks')).toBe(false);
    expect(once.notices).toEqual([]);

    const always = await setup(files, { links: 'always' });
    await always.fileManager.renameFile(always.vault.getFileByPath('a.md')!, 'b.md');
    expect(always.server.text('Home.md')).toBe('[[b]]');
    expect(always.vault.getConfig('alwaysUpdateLinks')).toBe(true);
  });

  it('asks once per batch (renameFileInBatch); a rename outside the batch is asked about on its own', async () => {
    const h = await setup({ 'a.md': '', 'b.md': '', 'c.md': '', 'Home.md': '[[a]] [[b]] [[c]]' }, { links: 'once' });
    const batch = {};
    await Promise.all([
      h.fileManager.renameFileInBatch(h.vault.getFileByPath('a.md')!, 'a2.md', batch),
      h.fileManager.renameFile(h.vault.getFileByPath('c.md')!, 'c2.md'),
      h.fileManager.renameFileInBatch(h.vault.getFileByPath('b.md')!, 'b2.md', batch),
    ]);
    expect(h.asked).toEqual(['links:1/1', 'links:1/1']);
    expect(h.server.text('Home.md')).toBe('[[a2]] [[b2]] [[c2]]');
    await h.fileManager.renameFileInBatch(h.vault.getFileByPath('a2.md')!, 'a3.md', {});
    expect(h.asked).toHaveLength(3);
  });

  it('does not ask when no link has to change', async () => {
    const h = await setup({ 'a.md': '', 'Home.md': 'no links here', 'Other.md': '[[Home]]' });
    await h.fileManager.renameFile(h.vault.getFileByPath('a.md')!, 'b.md');
    expect(h.asked).toEqual([]);
    expect(h.vault.getFileByPath('b.md')).not.toBeNull();
  });

  it('works from the note texts alone while the metadata cache is not available', async () => {
    const h = await setup({ 'a.md': '', 'Home.md': '[[a]]' }, { config: { alwaysUpdateLinks: true }, noMetadata: true });
    await h.fileManager.renameFile(h.vault.getFileByPath('a.md')!, 'b.md');
    expect(h.server.text('Home.md')).toBe('[[b]]');
  });

  it('keeps an edit another device made to a linking note while the links were being updated', async () => {
    const h = await setup({ 'a.md': '', 'Home.md': 'first [[a]]' }, { config: { alwaysUpdateLinks: true } });
    const cachedRead = h.vault.cachedRead.bind(h.vault);
    h.vault.cachedRead = async (file) => {
      const text = await cachedRead(file);
      // Between the planning read and the rewrite, the note gains a line elsewhere.
      if (file.path === 'Home.md') h.server.put('Home.md', 'first [[a]]\nadded on the phone [[a]]');
      return text;
    };
    await h.fileManager.renameFile(h.vault.getFileByPath('a.md')!, 'b.md');
    expect(h.server.text('Home.md')).toBe('first [[b]]\nadded on the phone [[b]]');
  });

  it('propagates the rename error and touches no link when the rename is refused', async () => {
    const h = await setup({ 'a.md': '', 'b.md': '', 'Home.md': '[[a]]' }, { config: { alwaysUpdateLinks: true } });
    await expect(h.fileManager.renameFile(h.vault.getFileByPath('a.md')!, 'b.md')).rejects.toThrow('Destination file already exists!');
    expect(h.server.text('Home.md')).toBe('[[a]]');
  });
});

describe('FileManager.generateMarkdownLink', () => {
  const files = {
    'Home.md': '',
    'Notes/Alpha.md': '',
    'Notes/Beta.md': '',
    'Notes/Deep/Space Name.md': '',
    'A/Target.md': '',
    'B/Target.md': '',
    'assets/pic.png': '',
  };
  const rows: Array<[config: Record<string, unknown>, file: string, source: string, subpath: string | undefined, alias: string | undefined, expected: string]> = [
    [{}, 'Notes/Alpha.md', 'Home.md', undefined, undefined, '[[Alpha]]'],
    [{}, 'Notes/Alpha.md', 'Home.md', '#Heading Two', 'Alias X', '[[Alpha#Heading Two|Alias X]]'],
    [{}, 'Notes/Alpha.md', 'Home.md', '', 'alpha', '[[alpha]]'],
    [{}, 'Home.md', 'Home.md', '#Home', undefined, '[[#Home]]'],
    [{}, 'assets/pic.png', 'Home.md', '', '100', '[[pic.png|100]]'],
    [{}, 'A/Target.md', 'Home.md', undefined, undefined, '[[A/Target]]'],
    [{ newLinkFormat: 'relative' }, 'Notes/Alpha.md', 'Notes/Deep/Space Name.md', undefined, undefined, '[[../Alpha]]'],
    [{ newLinkFormat: 'absolute' }, 'Notes/Alpha.md', 'Home.md', undefined, undefined, '[[Notes/Alpha]]'],
    [{ useMarkdownLinks: true }, 'Notes/Alpha.md', 'Home.md', undefined, undefined, '[Alpha](Alpha.md)'],
    [{ useMarkdownLinks: true }, 'Notes/Deep/Space Name.md', 'Home.md', '#Heading Two', 'Alias X', '[Alias X](Space%20Name.md#Heading%20Two)'],
    [{ useMarkdownLinks: true }, 'assets/pic.png', 'Home.md', undefined, undefined, '[](pic.png)'],
    [{ useMarkdownLinks: true }, 'Home.md', 'Home.md', '#Home', undefined, '[Home](#Home)'],
    [{ useMarkdownLinks: true, newLinkFormat: 'relative' }, 'A/Target.md', 'Notes/Beta.md', undefined, undefined, '[Target](../A/Target.md)'],
  ];
  for (const [config, file, source, subpath, alias, expected] of rows) {
    it(`${JSON.stringify(config)} ${file} from ${source} ${subpath ?? ''} ${alias ?? ''} -> ${expected}`, async () => {
      const h = await setup(files, { config });
      expect(h.fileManager.generateMarkdownLink(h.vault.getFileByPath(file)!, source, subpath, alias)).toBe(expected);
      // The same answer without the metadata cache.
      const bare = await setup(files, { config, noMetadata: true });
      expect(bare.fileManager.generateMarkdownLink(bare.vault.getFileByPath(file)!, source, subpath, alias)).toBe(expected);
    });
  }
});

describe('FileManager: new files', () => {
  it('chooses the parent folder for a new note from the setting', async () => {
    const files = { 'Notes/Beta.md': '', 'Inbox/x.md': '' };
    const root = await setup(files);
    expect(root.fileManager.getNewFileParent('Notes/Beta.md').path).toBe('/');
    const current = await setup(files, { config: { newFileLocation: 'current' } });
    expect(current.fileManager.getNewFileParent('Notes/Beta.md').path).toBe('Notes');
    expect(current.fileManager.getNewFileParent('Gone/Beta.md').path).toBe('/');
    expect(current.fileManager.getNewFileParent('').path).toBe('/');
    const folder = await setup(files, { config: { newFileLocation: 'folder', newFileFolderPath: 'Inbox' } });
    expect(folder.fileManager.getNewFileParent('Notes/Beta.md').path).toBe('Inbox');
    const missing = await setup(files, { config: { newFileLocation: 'folder', newFileFolderPath: 'Nope' } });
    expect(missing.fileManager.getNewFileParent('Notes/Beta.md').path).toBe('/');
  });

  it('creates Markdown files with a free name, trimming and dropping a redundant extension', async () => {
    const h = await setup({ 'Notes/Untitled.md': '', 'Notes/x.md': '' });
    const notes = h.vault.getFolderByPath('Notes')!;
    expect((await h.fileManager.createNewMarkdownFile(notes)).path).toBe('Notes/Untitled 1.md');
    expect((await h.fileManager.createNewMarkdownFile(notes, '  Plan.md  ')).path).toBe('Notes/Plan.md');
    expect((await h.fileManager.createNewMarkdownFile(notes, 'x')).path).toBe('Notes/x 1.md');
    const deep = await h.fileManager.createNewMarkdownFile(h.vault.getRoot(), 'Projects/2027/Kickoff', 'body');
    expect(deep.path).toBe('Projects/2027/Kickoff.md');
    expect(h.server.text('Projects/2027/Kickoff.md')).toBe('body');
    expect(h.vault.getFolderByPath('Projects/2027')).not.toBeNull();
  });

  it('createNewNote places the note by the setting, or where it is told', async () => {
    const h = await setup({ 'Notes/Beta.md': '', 'Inbox/x.md': '' }, { config: { newFileLocation: 'current' } });
    expect((await h.fileManager.createNewNote({ sourcePath: 'Notes/Beta.md' })).path).toBe('Notes/Untitled.md');
    expect((await h.fileManager.createNewNote({ parent: h.vault.getFolderByPath('Inbox')!, name: 'Idea' })).path).toBe('Inbox/Idea.md');
    expect((await h.fileManager.createNewNote()).path).toBe('Untitled.md');
  });

  it('finds an attachment path from the source note, or the active note', async () => {
    const h = await setup({ 'Home.md': '', 'Notes/Beta.md': '' }, { config: { attachmentFolderPath: './assets' } });
    expect(await h.fileManager.getAvailablePathForAttachment('photo.png', 'Notes/Beta.md')).toBe('Notes/assets/photo.png');
    expect(await h.fileManager.getAvailablePathForAttachment('pic.png', 'Home.md')).toBe('assets/pic.png');
    h.setActive(h.vault.getFileByPath('Notes/Beta.md'));
    expect(await h.fileManager.getAvailablePathForAttachment('clip.tar.gz')).toBe('Notes/assets/clip.tar.gz');
    expect(await h.fileManager.getAvailablePathForAttachment('other.png', 'Missing.md')).toBe('Notes/assets/other.png');
    expect(await h.fileManager.getAvailablePathForAttachment('README')).toBe('Notes/assets/README');
  });
});

describe('FileManager: deletion', () => {
  it('trashes to .trash by default and deletes for good when configured', async () => {
    const system = await setup({ 'a.md': 'A' });
    expect(await system.fileManager.trashFile(system.vault.getFileByPath('a.md')!)).toBe(true);
    expect(system.server.text('.trash/a.md')).toBe('A');
    const local = await setup({ 'a.md': 'A' }, { config: { trashOption: 'local' } });
    await local.fileManager.trashFile(local.vault.getFileByPath('a.md')!);
    expect(local.server.text('.trash/a.md')).toBe('A');
    const none = await setup({ 'F/a.md': 'A', 'F/.hidden': '' }, { config: { trashOption: 'none' } });
    expect(await none.fileManager.trashFile(none.vault.getFolderByPath('F')!)).toBe(true);
    expect(none.server.paths().filter((path) => !path.startsWith('.obsidian'))).toEqual([]);
    expect(await none.fileManager.trashFile(none.vault.getRoot())).toBe(false);
  });

  it('renames through the rename dialog: validates the name, keeps the extension, leaves a dismissed dialog alone', async () => {
    const h = await setup({ 'Folder/a.md': '', 'Folder/b.md': '' });
    const file = h.vault.getFileByPath('Folder/a.md')!;
    let answer: string | null = null;
    const problems: Array<string | null> = [];
    h.fileManager.askForName = async (_file, current, validate) => {
      expect(current).toBe('a');
      for (const candidate of ['', 'x/y', 'b', 'c']) problems.push(validate(candidate));
      return answer;
    };
    await h.fileManager.promptForFileRename(file);
    expect(h.vault.getFileByPath('Folder/a.md')).not.toBeNull();
    expect(problems.map((problem) => problem !== null)).toEqual([true, true, true, false]);
    answer = ' c ';
    await h.fileManager.promptForFileRename(file);
    expect(h.vault.getFileByPath('Folder/a.md')).toBeNull();
    expect(h.vault.getFileByPath('Folder/c.md')).not.toBeNull();
  });

  it('asks before deleting unless promptDelete is off', async () => {
    const h = await setup({ 'a.md': '', 'b.md': '' });
    const asked: string[] = [];
    let answer = false;
    h.fileManager.confirmDeletion = async (file) => {
      asked.push(file.path);
      return answer;
    };
    expect(await h.fileManager.promptForDeletion(h.vault.getFileByPath('a.md')!)).toBe(false);
    expect(h.vault.getFileByPath('a.md')).not.toBeNull();
    answer = true;
    expect(await h.fileManager.promptForFileDeletion(h.vault.getFileByPath('a.md')!)).toBe(true);
    expect(h.vault.getFileByPath('a.md')).toBeNull();
    expect(asked).toEqual(['a.md', 'a.md']);

    const quiet = await setup({ 'a.md': '' }, { config: { promptDelete: false } });
    quiet.fileManager.confirmDeletion = async () => {
      throw new Error('must not ask');
    };
    expect(await quiet.fileManager.promptForDeletion(quiet.vault.getFileByPath('a.md')!)).toBe(true);
  });

  it('offers to delete attachments that only the deleted note linked to', async () => {
    const files = { 'Note.md': '![[only.png]] ![[shared.png]] [[Other]]', 'Other.md': '![[shared.png]]', 'only.png': 'o', 'shared.png': 's' };
    const ask = await setup(files, { config: { promptDelete: false } });
    const offered: string[][] = [];
    ask.fileManager.confirmAttachmentDeletion = async (_file, attachments) => {
      offered.push(attachments.map((attachment) => attachment.path));
      return true;
    };
    await ask.fileManager.promptForDeletion(ask.vault.getFileByPath('Note.md')!);
    expect(offered).toEqual([['only.png']]);
    expect(ask.vault.getFileByPath('only.png')).toBeNull();
    expect(ask.vault.getFileByPath('shared.png')).not.toBeNull();
    expect(ask.vault.getFileByPath('Other.md')).not.toBeNull();

    const never = await setup(files, { config: { promptDelete: false, deleteUnlinkedAttachments: 'never' } });
    await never.fileManager.promptForDeletion(never.vault.getFileByPath('Note.md')!);
    expect(never.vault.getFileByPath('only.png')).not.toBeNull();

    const always = await setup(files, { config: { promptDelete: false, deleteUnlinkedAttachments: 'always' } });
    await always.fileManager.promptForDeletion(always.vault.getFileByPath('Note.md')!);
    expect(always.vault.getFileByPath('only.png')).toBeNull();
  });

  it('tells the user when a deletion fails and reports false', async () => {
    const h = await setup({ 'a.md': '' }, { config: { promptDelete: false } });
    h.server.offline = true;
    expect(await h.fileManager.promptForDeletion(h.vault.getFileByPath('a.md')!)).toBe(false);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatch(/^Could not delete "a.md"/);
    expect(h.vault.getFileByPath('a.md')).not.toBeNull();
  });
});

describe('FileManager.processFrontMatter', () => {
  async function run(text: string, fn: (frontmatter: any) => void): Promise<string> {
    const h = await setup({ 'n.md': text });
    await h.fileManager.processFrontMatter(h.vault.getFileByPath('n.md')!, fn);
    return h.server.text('n.md')!;
  }

  it('changes a property and leaves the body byte for byte', async () => {
    const body = '\n# Title\n\n  indented   text\t\n\n---\nnot frontmatter\n';
    expect(await run(`---\ntitle: Old\ntags:\n  - a\n---\n${body}`, (fm) => (fm.title = 'New'))).toBe(`---\ntitle: New\ntags:\n  - a\n---\n${body}`);
  });

  it('adds frontmatter to a note that has none', async () => {
    expect(await run('# Just a body\n', (fm) => (fm.done = true))).toBe('---\ndone: true\n---\n# Just a body\n');
    expect(await run('', (fm) => (fm.tags = ['x', 'y']))).toBe('---\ntags:\n  - x\n  - y\n---\n');
  });

  it('removes the block when the last property is deleted', async () => {
    expect(await run('---\nonly: 1\n---\nbody', (fm) => delete fm.only)).toBe('body');
  });

  it('does not rewrite anything when the callback changes nothing', async () => {
    const text = '---\n# a comment the serialiser would drop\ntitle:   spaced\n---\nbody';
    const h = await setup({ 'n.md': text });
    const before = h.server.mtime('n.md');
    await h.fileManager.processFrontMatter(h.vault.getFileByPath('n.md')!, (fm) => void fm.title);
    expect(h.server.text('n.md')).toBe(text);
    expect(h.server.mtime('n.md')).toBe(before);
  });

  it('keeps Windows line endings in the block and the body', async () => {
    expect(await run('---\r\na: 1\r\n---\r\nline one\r\nline two\r\n', (fm) => (fm.b = 2))).toBe('---\r\na: 1\r\nb: 2\r\n---\r\nline one\r\nline two\r\n');
  });

  it('handles an empty block and passes dates through as strings', async () => {
    expect(await run('---\n---\nbody', (fm) => (fm.created = '2026-12-23'))).toBe('---\ncreated: 2026-12-23\n---\nbody');
  });

  it('is atomic: concurrent calls all land', async () => {
    const h = await setup({ 'n.md': '---\ncount: 0\n---\nbody' });
    const file = h.vault.getFileByPath('n.md')!;
    await Promise.all([1, 2, 3, 4].map(() => h.fileManager.processFrontMatter(file, (fm) => (fm.count += 1))));
    expect(h.server.text('n.md')).toBe('---\ncount: 4\n---\nbody');
  });

  it('rejects on invalid YAML and leaves the note alone', async () => {
    const text = '---\nbad: [unclosed\n---\nbody';
    const h = await setup({ 'n.md': text });
    await expect(h.fileManager.processFrontMatter(h.vault.getFileByPath('n.md')!, (fm) => (fm.x = 1))).rejects.toThrow();
    expect(h.server.text('n.md')).toBe(text);
  });

  it('applies to the newer version when the note changed underneath', async () => {
    const h = await setup({ 'n.md': '---\na: 1\n---\nold body' });
    const file = h.vault.getFileByPath('n.md')!;
    let first = true;
    await h.fileManager.processFrontMatter(file, (fm) => {
      if (first) {
        first = false;
        h.server.put('n.md', '---\na: 1\n---\nbody edited on the phone');
      }
      fm.b = 2;
    });
    expect(h.server.text('n.md')).toBe('---\na: 1\nb: 2\n---\nbody edited on the phone');
  });
});

describe('FileManager: offline conflicts', () => {
  it('tells the user where an offline edit went when it met a newer version', async () => {
    const h = await setup({ 'Notes/a.md': 'base' });
    const file = h.vault.getFileByPath('Notes/a.md')!;
    h.server.offline = true;
    await h.vault.modify(file, 'mine, offline');
    h.server.put('Notes/a.md', 'theirs');
    h.server.offline = false;
    await h.vault.adapter.flush();
    await settle();
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatch(/^Your offline changes to "a\.md" met a newer version from another device\. They were saved as "a \(conflict .+\)\.md"\.$/);
  });
});

describe('FileManager: conflicts from before it existed', () => {
  it('reports a conflict copy that was made while the app was still starting', async () => {
    const h = await setup({ 'a.md': 'base' });
    h.vault.recentConflicts.push({ path: 'Notes/a.md', conflictPath: 'Notes/a (conflict 2026-12-23 10-00-00).md' });
    const late = new FileManager(h.vault.app);
    const notices: string[] = [];
    late.notify = (message) => void notices.push(message);
    await settle();
    expect(notices).toEqual(['Your offline changes to "a.md" met a newer version from another device. They were saved as "a (conflict 2026-12-23 10-00-00).md".']);
  });
});

describe('ChoiceModal', () => {
  it('renders a confirmation with reachable, named buttons and answers with the pressed one', async () => {
    let answer: string | null | undefined;
    const modal = new ChoiceModal<string>(
      {} as O.App,
      {
        title: 'Update links',
        message: 'Do you want to update 2 links?',
        items: ['a.md'],
        choices: [
          { label: 'Do not update', value: 'never', kind: 'cancel' },
          { label: 'Just once', value: 'once' },
          { label: 'Always update', value: 'always', kind: 'cta' },
        ],
      },
      (value) => (answer = value),
    );
    // The skeleton Modal builds no DOM in this branch: give it the elements the real one has.
    modal.containerEl = document.body.createDiv({ cls: 'modal-container' });
    modal.modalEl = modal.containerEl.createDiv({ cls: 'modal' });
    modal.titleEl = modal.modalEl.createDiv({ cls: 'modal-title' });
    modal.contentEl = modal.modalEl.createDiv({ cls: 'modal-content' });
    modal.setTitle = function (title: string) {
      this.titleEl.setText(title);
      return this;
    };
    modal.close = function () {
      this.onClose();
    };

    modal.onOpen();
    expect(modal.containerEl.hasClass('mod-confirmation')).toBe(true);
    expect(modal.titleEl.textContent).toBe('Update links');
    expect(modal.contentEl.querySelector('p')!.textContent).toBe('Do you want to update 2 links?');
    expect(modal.contentEl.querySelectorAll('li')).toHaveLength(1);
    const buttons = [...modal.modalEl.querySelectorAll<HTMLButtonElement>('.modal-button-container button')];
    expect(buttons.map((button) => [button.textContent, button.className, button.type])).toEqual([
      ['Do not update', 'mod-cancel', 'button'],
      ['Just once', '', 'button'],
      ['Always update', 'mod-cta', 'button'],
    ]);
    expect(document.activeElement).toBe(buttons[2]);
    buttons[1]!.click();
    await settle(1);
    expect(answer).toBe('once');

    // Dismissed without a button: the answer is null.
    let dismissed: string | null | undefined = 'unset';
    const second = new ChoiceModal<string>({} as O.App, { title: 't', message: 'm', choices: [] }, (value) => (dismissed = value));
    second.contentEl = document.body.createDiv();
    second.onClose();
    expect(dismissed).toBeNull();
    modal.containerEl.remove();
  });
});

describe('FileManager: announcing sync trouble', () => {
  it('tells the user about a conflict copy and a refused write through its notices by default', async () => {
    const { vault, notices } = await setup({ 'Note.md': 'text' });
    vault.trigger('hakdoc:conflict', { path: 'Folder/Note.md', conflictPath: 'Folder/Note (conflict 2026-12-23 10-00-00).md' });
    vault.trigger('hakdoc:write-failed', { path: 'Folder/Note.md', code: 'EACCES', message: 'refused' });
    expect(notices).toEqual([
      'Your offline changes to "Note.md" met a newer version from another device. They were saved as "Note (conflict 2026-12-23 10-00-00).md".',
      'Changes to "Note.md" could not be saved to the server (EACCES). They are kept on this device.',
    ]);
  });

  it('lets the app shell replace both announcements after construction, so each event is told once', async () => {
    const { vault, fileManager, notices } = await setup({ 'Note.md': 'text' });
    const told: string[] = [];
    fileManager.announceConflict = (info) => void told.push(`conflict:${info.path}`);
    fileManager.announceWriteFailed = (info) => void told.push(`failed:${info.path}:${info.code}`);
    vault.trigger('hakdoc:conflict', { path: 'Note.md', conflictPath: 'Note (conflict).md' });
    vault.trigger('hakdoc:write-failed', { path: 'Note.md', code: 'EACCES', message: 'refused' });
    expect(told).toEqual(['conflict:Note.md', 'failed:Note.md:EACCES']);
    expect(notices).toEqual([]);
  });
});
