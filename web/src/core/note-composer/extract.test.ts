import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@obsidian/ui/notice', () => import('@obsidian/plugin/testing/fake-ui'));

// The picker is a modal; the tests answer it by calling `onChoose` themselves.
const picker: { onChoose: ((choice: unknown) => void) | null; initialQuery: string | undefined } = { onChoose: null, initialQuery: undefined };
vi.mock('./picker', () => ({
  TargetPicker: class {
    constructor(_app: unknown, options: { onChoose: (choice: unknown) => void; initialQuery?: string }) {
      picker.onChoose = options.onChoose;
      picker.initialQuery = options.initialQuery;
    }
    open(): void {}
  },
}));

import { TFile } from '@obsidian';
import { Notice } from '@obsidian/plugin/testing/fake-ui';
import { UNSAFE_NAME_CHARS } from './compose';
import definition from './index';
import { t } from './strings';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/** An editor over a plain string: enough of `Editor` for the composer. */
function fakeEditor(initial: string, selection: [number, number]) {
  let value = initial;
  const offsetToPos = (offset: number) => {
    const before = value.slice(0, Math.min(offset, value.length));
    const lines = before.split('\n');
    return { line: lines.length - 1, ch: (lines.at(-1) as string).length };
  };
  const posToOffset = (pos: { line: number; ch: number }) => {
    const lines = value.split('\n');
    let offset = 0;
    for (let index = 0; index < pos.line; index++) offset += (lines[index] as string).length + 1;
    return offset + pos.ch;
  };
  const editor = {
    getValue: () => value,
    setValue: (next: string) => {
      value = next;
    },
    offsetToPos,
    posToOffset,
    somethingSelected: () => true,
    getCursor: (which: string) => offsetToPos(which === 'to' ? selection[1] : selection[0]),
    transaction: vi.fn((tx: { changes: Array<{ from: { line: number; ch: number }; to: { line: number; ch: number }; text: string }> }) => {
      // Every change refers to the text before the transaction, as in CodeMirror.
      const changes = tx.changes.map((change) => ({ from: posToOffset(change.from), to: posToOffset(change.to), text: change.text })).sort((a, b) => b.from - a.from);
      for (const change of changes) value = value.slice(0, change.from) + change.text + value.slice(change.to);
    }),
  };
  return editor;
}

const SOURCE_TEXT = 'Intro line\n\nMove this paragraph.\n\nKeep this line.\n';
const SELECTION: [number, number] = [SOURCE_TEXT.indexOf('Move'), SOURCE_TEXT.indexOf('Move') + 'Move this paragraph.'.length];

function setup(options: { existing?: string; text?: string; selection?: [number, number] } = {}) {
  const sourceText = options.text ?? SOURCE_TEXT;
  const files = new Map<string, TFile>();
  const texts = new Map<string, string>();
  const commands: Record<string, any> = {};
  const gate = { create: null as Deferred | null, process: null as Deferred | null };
  const trashed: string[] = [];
  const app: any = {
    commands: { addCommand: (command: any) => (commands[command.id] = command), removeCommand: () => {} },
    setting: { addSettingTab: () => {}, removeSettingTab: () => {} },
    workspace: { on: () => ({}), getLeavesOfType: () => [], getLastOpenFiles: () => [] },
    metadataCache: { getBacklinksForFile: () => ({ data: new Map() }) },
    fileManager: {
      getNewFileParent: () => ({ isRoot: () => true, path: '/' }),
      generateMarkdownLink: (file: TFile) => `[[${file.basename}]]`,
      trashFile: async (file: TFile) => {
        trashed.push(file.path);
        files.delete(file.path);
        texts.delete(file.path);
      },
    },
    vault: {
      getFiles: () => [...files.values()],
      getMarkdownFiles: () => [...files.values()],
      getConfig: () => undefined,
      checkPath: () => {},
      getAbstractFileByPath: (path: string) => files.get(path) ?? null,
      getAbstractFileByPathInsensitive: (path: string) => [...files.values()].find((file) => file.path.toLowerCase() === path.toLowerCase()) ?? null,
      createFolder: async () => {},
      cachedRead: async (file: TFile) => texts.get(file.path) ?? '',
      create: async (path: string, data: string) => {
        const file = new TFile(app.vault, path);
        files.set(path, file);
        texts.set(path, data);
        if (gate.create) await gate.create.promise;
        return file;
      },
      process: async (file: TFile, fn: (text: string) => string) => {
        const next = fn(texts.get(file.path) ?? '');
        texts.set(file.path, next);
        if (gate.process) await gate.process.promise;
        return next;
      },
    },
  };
  const source = new TFile(app.vault, 'Source.md');
  files.set(source.path, source);
  texts.set(source.path, sourceText);
  if (options.existing !== undefined) {
    const target = new TFile(app.vault, 'Target.md');
    files.set(target.path, target);
    texts.set(target.path, options.existing);
  }
  const plugin: any = definition.create(app, { id: 'note-composer', name: 'Note composer' } as any);
  plugin.options = {};
  void plugin.onload();
  const editor = fakeEditor(sourceText, options.selection ?? SELECTION);
  const view = { file: source as TFile | null, editor };
  /** Runs "Extract current selection..." and answers the picker. */
  const extract = async (choice: unknown): Promise<void> => {
    commands['note-composer:split-file'].editorCheckCallback(false, editor, view);
    picker.onChoose?.(choice);
    await Promise.resolve();
  };
  /** Runs "Extract this heading..."; the picker stays open for the test to answer. */
  const extractHeading = (): void => {
    commands['note-composer:extract-heading'].editorCheckCallback(false, editor, view);
  };
  return { app, files, texts, trashed, gate, editor, view, source, extract, extractHeading };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  Notice.reset();
  picker.onChoose = null;
  picker.initialQuery = undefined;
});

describe('extracting while the note changes underneath', () => {
  it('moves the selection into a new note when nothing changed meanwhile', async () => {
    const test = setup();
    await test.extract({ kind: 'create', name: 'Moved' });
    await settle();
    expect(test.texts.get('Moved.md')).toBe('Move this paragraph.');
    expect(test.editor.getValue()).toBe('Intro line\n\n[[Moved]]\n\nKeep this line.\n');
    expect(Notice.messages).toEqual([t('notice.extracted', { target: 'Moved' })]);
  });

  it('leaves the editor alone and takes the new note back when the user typed while it was created', async () => {
    const test = setup();
    test.gate.create = deferred();
    await test.extract({ kind: 'create', name: 'Moved' });
    // The picker closed and gave the selection back: one key replaces it.
    const typed = SOURCE_TEXT.slice(0, SELECTION[0]) + 'X' + SOURCE_TEXT.slice(SELECTION[1]);
    test.editor.setValue(typed);
    test.gate.create.resolve();
    await settle();
    expect(test.editor.transaction).not.toHaveBeenCalled();
    expect(test.editor.getValue()).toBe(typed);
    expect(test.trashed).toEqual(['Moved.md']);
    expect(Notice.messages).toEqual([t('notice.changed')]);
  });

  it('does not cut the range out of another note the tab switched to', async () => {
    const test = setup();
    test.gate.create = deferred();
    await test.extract({ kind: 'create', name: 'Moved' });
    const other = 'A different note that happens to be long enough to hold the old range easily.\n';
    test.view.file = new TFile(test.app.vault, 'Other.md');
    test.editor.setValue(other);
    test.gate.create.resolve();
    await settle();
    expect(test.editor.getValue()).toBe(other);
    expect(test.trashed).toEqual(['Moved.md']);
    expect(Notice.messages).toEqual([t('notice.changed')]);
  });

  it('takes the appended text back out of an existing note when the source changed', async () => {
    const test = setup({ existing: 'Target body\n' });
    test.gate.process = deferred();
    await test.extract({ kind: 'file', file: test.files.get('Target.md'), match: null });
    test.editor.setValue(`Typed first. ${SOURCE_TEXT}`);
    test.gate.process.resolve();
    await settle();
    expect(test.editor.getValue()).toBe(`Typed first. ${SOURCE_TEXT}`);
    expect(test.texts.get('Target.md')).toBe('Target body\n');
    expect(Notice.messages).toEqual([t('notice.changed')]);
  });

  it('names the note that keeps a copy when the append cannot be taken back', async () => {
    const test = setup({ existing: 'Target body\n' });
    test.gate.process = deferred();
    await test.extract({ kind: 'file', file: test.files.get('Target.md'), match: null });
    test.editor.setValue(`Typed first. ${SOURCE_TEXT}`);
    // Someone else edited the target after the append.
    test.texts.set('Target.md', `${test.texts.get('Target.md')}\nMore from elsewhere.\n`);
    test.gate.process.resolve();
    await settle();
    expect(test.editor.getValue()).toBe(`Typed first. ${SOURCE_TEXT}`);
    expect(test.texts.get('Target.md')).toContain('Move this paragraph.');
    expect(Notice.messages).toEqual([t('notice.changedCopied', { target: 'Target' })]);
  });
});

describe('naming the note a heading is extracted to', () => {
  const HEADING_TEXT = 'Intro\n\n## C# tips | [Draft]\nUse var.\n\n## Next\nKept.\n';
  const ON_HEADING: [number, number] = [HEADING_TEXT.indexOf('C#'), HEADING_TEXT.indexOf('C#')];

  it('offers the heading without the characters that would break the link left behind', async () => {
    const test = setup({ text: HEADING_TEXT, selection: ON_HEADING });
    test.extractHeading();
    expect(picker.initialQuery).toBe('C tips Draft');
    picker.onChoose?.({ kind: 'create', name: picker.initialQuery });
    await settle();
    expect(test.texts.get('C tips Draft.md')).toBe('Use var.\n');
    expect(test.editor.getValue()).toBe('Intro\n\n[[C tips Draft]]\n\n## Next\nKept.\n');
  });

  it('refuses a typed name that a link cannot point at, and changes nothing', async () => {
    const test = setup({ text: HEADING_TEXT, selection: ON_HEADING });
    test.extractHeading();
    for (const name of ['C# tips', 'Q3 | Plan', 'Plans/[Draft]', 'a^b']) {
      picker.onChoose?.({ kind: 'create', name });
      await settle();
    }
    expect([...test.files.keys()]).toEqual(['Source.md']);
    expect(test.editor.getValue()).toBe(HEADING_TEXT);
    expect(test.editor.transaction).not.toHaveBeenCalled();
    expect(Notice.messages).toEqual(['C# tips', 'Q3 | Plan', 'Plans/[Draft]', 'a^b'].map((name) => t('notice.unsafeName', { name, chars: UNSAFE_NAME_CHARS })));
  });
});
