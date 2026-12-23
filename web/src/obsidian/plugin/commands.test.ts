import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import { keymapContext } from '../base/keymap';
import { Platform } from '../base/platform';
import { formatHotkey } from './hotkeys';
import { createTestApp, tick } from './testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const MOD = Platform.isMacOS ? { metaKey: true } : { ctrlKey: true };

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', { key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : '', bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(evt);
  return evt;
}

describe('CommandManager (plugin-loader §5.4, §6.2)', () => {
  it('stores commands, fires changed, registers default hotkeys and removes all of it again', async () => {
    const { app } = await createTestApp();
    let changes = 0;
    app.commands.on('changed', () => changes++);
    const command = { id: 'test:hello', name: 'Hello', hotkeys: [{ modifiers: ['Mod'], key: 'h' }], callback: vi.fn() };
    app.commands.addCommand(command);
    expect(app.commands.commands['test:hello']).toBe(command);
    expect(app.commands.findCommand('test:hello')).toBe(command);
    expect(app.commands.findCommand('toString')).toBeUndefined();
    expect(app.hotkeyManager.getDefaultHotkeys('test:hello')).toBe(command.hotkeys);
    expect(app.commands.editorCommands['test:hello']).toBeUndefined();
    expect(changes).toBe(1);
    app.commands.removeCommand('test:hello');
    expect(app.commands.commands['test:hello']).toBeUndefined();
    expect(app.hotkeyManager.getDefaultHotkeys('test:hello')).toBeUndefined();
    expect(changes).toBe(2);
  });

  it('stores mobile-only commands on this (always mobile) host', async () => {
    const { app } = await createTestApp();
    app.commands.addCommand({ id: 'test:mobile', name: 'Mobile', mobileOnly: true, callback() {} });
    expect(app.commands.commands['test:mobile']).toBeDefined();
  });

  it('executes through checkCallback or callback, records the event, and reports a throw as false', async () => {
    const { app } = await createTestApp();
    const calls: unknown[] = [];
    app.commands.addCommand({ id: 'a', name: 'A', callback: () => calls.push('callback') });
    app.commands.addCommand({ id: 'b', name: 'B', callback: () => calls.push('never'), checkCallback: (checking: boolean) => (calls.push(`check:${checking}`), true) });
    app.commands.addCommand({ id: 'c', name: 'C', callback: () => { throw new Error('bad command'); } });
    const evt = new MouseEvent('click');
    expect(app.commands.executeCommandById('a', evt)).toBe(true);
    expect(app.lastEvent).toBe(evt);
    expect(app.commands.executeCommandById('b')).toBe(true);
    expect(app.lastEvent).toBeNull();
    expect(calls).toEqual(['callback', 'check:false']);
    expect(app.commands.executeCommandById('nope')).toBe(false);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(app.commands.executeCommandById('c')).toBe(false);
    expect(error.mock.calls[0]?.[0]).toBe('Command failed to execute: c');
  });

  it('goes through executeCommand on the instance, so a plugin can wrap it in place', async () => {
    const { app } = await createTestApp();
    app.commands.addCommand({ id: 'a', name: 'A', callback() {} });
    const seen: string[] = [];
    const original = app.commands.executeCommand;
    app.commands.executeCommand = function (command: any, evt: any) {
      seen.push(command.id);
      return original.call(this, command, evt);
    };
    app.commands.executeCommandById('a');
    expect(seen).toEqual(['a']);
  });

  it('lists what is available now: no check, or a truthy check; a throwing check is left out', async () => {
    const { app } = await createTestApp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const id of Object.keys(app.commands.commands)) app.commands.removeCommand(id);
    app.commands.addCommand({ id: 'plain', name: 'Plain', callback() {} });
    app.commands.addCommand({ id: 'yes', name: 'Yes', checkCallback: () => true });
    app.commands.addCommand({ id: 'no', name: 'No', checkCallback: () => false });
    app.commands.addCommand({ id: 'throws', name: 'Throws', checkCallback: () => { throw new Error('x'); } });
    expect(app.commands.listCommands().map((command: any) => command.id)).toEqual(['plain', 'yes']);
  });
});

describe('editor commands (plugin-loader §5.4, editor §3.3)', () => {
  async function setup() {
    const test = await createTestApp();
    const editor = { id: 'editor' };
    const titleEl = document.body.createDiv({ attr: { tabindex: '0' } });
    const inlineTitleEl = document.body.createDiv({ attr: { tabindex: '0' } });
    const info: any = { editor, mode: 'source', getMode: () => info.mode, titleEl, inlineTitleEl };
    return { ...test, editor, info, titleEl, inlineTitleEl };
  }

  it('assigns checkCallback, files the command under editorCommands, and reports "not available" without an editor', async () => {
    const { app, workspace, editor, info } = await setup();
    const editorCallback = vi.fn();
    const command: any = { id: 'ed', name: 'Ed', editorCallback };
    app.commands.addCommand(command);
    expect(typeof command.checkCallback).toBe('function');
    expect(app.commands.editorCommands.ed).toBe(command);
    expect(command.checkCallback(true)).toBe(false);
    expect(app.commands.listCommands()).not.toContain(command);
    // Executing still answers true although nothing happened (observed upstream).
    expect(app.commands.executeCommandById('ed')).toBe(true);
    expect(editorCallback).not.toHaveBeenCalled();

    workspace.activeEditor = info;
    expect(command.checkCallback(true)).toBe(true);
    expect(editorCallback).not.toHaveBeenCalled();
    app.commands.executeCommandById('ed');
    expect(editorCallback).toHaveBeenCalledWith(editor, info);
  });

  it('forwards to editorCheckCallback with the checking flag', async () => {
    const { app, workspace, editor, info } = await setup();
    const editorCheckCallback = vi.fn((checking: boolean) => !checking || undefined);
    app.commands.addCommand({ id: 'ed', name: 'Ed', editorCheckCallback });
    workspace.activeEditor = info;
    app.commands.commands.ed.checkCallback(true);
    app.commands.commands.ed.checkCallback(false);
    expect(editorCheckCallback.mock.calls).toEqual([
      [true, editor, info],
      [false, editor, info],
    ]);
  });

  it('refuses in reading mode, in the titles and in the properties editor unless the command allows it', async () => {
    const { app, workspace, info, titleEl, inlineTitleEl } = await setup();
    workspace.activeEditor = info;
    app.commands.addCommand({ id: 'strict', name: 'Strict', editorCallback() {} });
    app.commands.addCommand({ id: 'loose', name: 'Loose', editorCallback() {}, allowPreview: true, allowProperties: true });
    const strict = app.commands.commands.strict.checkCallback;
    const loose = app.commands.commands.loose.checkCallback;

    info.mode = 'preview';
    expect([strict(true), loose(true)]).toEqual([false, true]);
    info.mode = 'source';

    titleEl.focus();
    expect([strict(true), loose(true)]).toEqual([false, false]);
    inlineTitleEl.focus();
    expect([strict(true), loose(true)]).toEqual([false, false]);

    const properties = document.body.createDiv('metadata-container');
    const input = properties.createEl('input');
    input.focus();
    expect([strict(true), loose(true)]).toEqual([false, true]);
    input.blur();
    expect(strict(true)).toBe(true);
  });

  it('files showOnMobileToolbar commands under editorCommands too', async () => {
    const { app } = await createTestApp();
    app.commands.addCommand({ id: 'bar', name: 'Bar', showOnMobileToolbar: true, callback() {} });
    expect(app.commands.editorCommands.bar).toBeDefined();
    expect(app.commands.commands.bar.checkCallback).toBeUndefined();
  });
});

describe('HotkeyManager (plugin-loader §6.6, vault-format §1.5)', () => {
  it('runs the command of a pressed default hotkey and consumes the key', async () => {
    const { app } = await createTestApp();
    const callback = vi.fn();
    app.commands.addCommand({ id: 'test:p', name: 'P', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'p' }], callback });
    const hit = press('P', { ...MOD, shiftKey: true });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(hit.defaultPrevented).toBe(true);
    expect(app.lastEvent).toBe(hit);
    // Without the modifiers the key is nobody's.
    const miss = press('p');
    expect(callback).toHaveBeenCalledTimes(1);
    expect(miss.defaultPrevented).toBe(false);
  });

  it('lets a user override replace the defaults entirely; an empty list means no hotkey', async () => {
    const { app } = await createTestApp();
    const callback = vi.fn();
    app.commands.addCommand({ id: 'test:p', name: 'P', hotkeys: [{ modifiers: ['Mod'], key: 'p' }], callback });
    app.hotkeyManager.setHotkeys('test:p', [{ modifiers: ['Mod'], key: 'j' }]);
    press('p', MOD);
    expect(callback).not.toHaveBeenCalled();
    press('j', MOD);
    expect(callback).toHaveBeenCalledTimes(1);
    app.hotkeyManager.setHotkeys('test:p', []);
    press('j', MOD);
    press('p', MOD);
    expect(callback).toHaveBeenCalledTimes(1);
    app.hotkeyManager.removeHotkeys('test:p');
    press('p', MOD);
    expect(callback).toHaveBeenCalledTimes(2);
    expect(app.hotkeyManager.getHotkeys('test:p')).toBeUndefined();
  });

  it('does not run, and does not swallow the key of, a command that is not available', async () => {
    const { app } = await createTestApp();
    const run = vi.fn();
    app.commands.addCommand({ id: 'test:b', name: 'B', hotkeys: [{ modifiers: ['Mod'], key: 'b' }], checkCallback: (checking: boolean) => (checking ? false : run()) });
    const evt = press('b', MOD);
    expect(run).not.toHaveBeenCalled();
    expect(evt.defaultPrevented).toBe(false);
  });

  it('gives a user binding precedence over another command’s default on the same chord', async () => {
    const { app } = await createTestApp();
    const first = vi.fn();
    const second = vi.fn();
    app.commands.addCommand({ id: 'test:first', name: 'First', hotkeys: [{ modifiers: ['Mod'], key: 'k' }], callback: first });
    app.commands.addCommand({ id: 'test:second', name: 'Second', callback: second });
    app.hotkeyManager.setHotkeys('test:second', [{ modifiers: ['Mod'], key: 'k' }]);
    press('k', MOD);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
  });

  it('ignores key repeats unless the command is repeatable', async () => {
    const { app } = await createTestApp();
    const once = vi.fn();
    const many = vi.fn();
    app.commands.addCommand({ id: 'test:once', name: 'Once', hotkeys: [{ modifiers: ['Mod'], key: 'o' }], callback: once });
    app.commands.addCommand({ id: 'test:many', name: 'Many', repeatable: true, hotkeys: [{ modifiers: ['Mod'], key: 'm' }], callback: many });
    press('o', { ...MOD, repeat: true });
    press('m', { ...MOD, repeat: true });
    expect([once.mock.calls.length, many.mock.calls.length]).toEqual([0, 1]);
  });

  it('dispatches through app.commands.executeCommand at call time', async () => {
    const { app } = await createTestApp();
    app.commands.addCommand({ id: 'test:w', name: 'W', hotkeys: [{ modifiers: ['Mod'], key: 'w' }], callback() {} });
    const wrapped = vi.fn(() => true);
    app.commands.executeCommand = wrapped;
    const evt = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', cancelable: true, ...MOD });
    expect(app.hotkeyManager.onTrigger(evt, keymapContext(evt))).toBe(false);
    expect(wrapped).toHaveBeenCalledWith(app.commands.commands['test:w'], evt);
  });

  it('reads hotkeys.json at boot, honours `code`, and hands out copies of the overrides', async () => {
    const stored = { 'test:x': [{ modifiers: ['Mod'], key: 'ignored', code: 'KeyX' }], 'app:open-help': [], broken: 'nope' };
    const { app } = await createTestApp({ files: { '.obsidian/hotkeys.json': JSON.stringify(stored) } });
    const callback = vi.fn();
    app.commands.addCommand({ id: 'test:x', name: 'X', callback });
    press('x', MOD);
    expect(callback).toHaveBeenCalledTimes(1);
    const copy = app.hotkeyManager.customKeys;
    expect(copy).toEqual({ 'test:x': stored['test:x'], 'app:open-help': [] });
    copy['test:x'].length = 0;
    expect(app.hotkeyManager.getHotkeys('test:x')).toHaveLength(1);
    expect(app.hotkeyManager.bakedIds).toContain('test:x');
    expect(app.hotkeyManager.baked).toBe(true);
  });

  it('saves overrides as hotkeys.json and adopts a change made elsewhere', async () => {
    const { app, adapter } = await createTestApp();
    app.hotkeyManager.setHotkeys('test:s', [{ modifiers: ['Mod', 'Shift'], key: 'S' }]);
    await app.hotkeyManager.save();
    expect(JSON.parse(adapter.files.get('.obsidian/hotkeys.json')!.data)).toEqual({ 'test:s': [{ modifiers: ['Mod', 'Shift'], key: 'S' }] });
    await tick(600);
    // The echo of the own save changed nothing.
    expect(app.hotkeyManager.getHotkeys('test:s')).toHaveLength(1);
    adapter.externalWrite('.obsidian/hotkeys.json', JSON.stringify({ 'test:other': [{ modifiers: [], key: 'F2' }] }));
    await tick(600);
    expect(app.hotkeyManager.getHotkeys('test:s')).toBeUndefined();
    expect(app.hotkeyManager.getHotkeys('test:other')).toEqual([{ modifiers: [], key: 'F2' }]);
  });

  it('prints hotkeys for display', async () => {
    const { app } = await createTestApp();
    app.commands.addCommand({ id: 'test:d', name: 'D', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'd' }], callback() {} });
    expect(app.hotkeyManager.printHotkeyForCommand('test:d')).toBe(Platform.isMacOS ? '⌘ ⇧ D' : 'Ctrl + Shift + D');
    expect(app.hotkeyManager.printHotkeyForCommand('test:none')).toBe('');
    expect(formatHotkey({ modifiers: [], key: 'ArrowUp' })).toBe('↑');
    expect(formatHotkey({ modifiers: ['Alt'], key: ' ' })).toBe(Platform.isMacOS ? '⌥ Space' : 'Alt + Space');
  });
});
