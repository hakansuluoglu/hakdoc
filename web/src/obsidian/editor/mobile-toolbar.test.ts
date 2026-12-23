import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Events } from '../base/events';
import type { AppInternal } from '../internal';
import { DEFAULT_MOBILE_TOOLBAR_COMMANDS } from './config';
import { MobileToolbar } from './mobile-toolbar';

interface FakeCommand {
  id: string;
  name: string;
  icon?: string;
  editorIsActive?(editor: O.Editor): boolean;
}

function setup(config: Record<string, unknown> = {}) {
  const appContainerEl = document.body.createDiv({ cls: 'app-container' });
  appContainerEl.createDiv({ cls: 'horizontal-main-container' });
  let focused = false;
  const editor = { hasFocus: () => focused, bold: false } as unknown as O.Editor & { bold: boolean };
  const executed: string[] = [];
  const commands = Object.assign(new Events(), {
    commands: {} as Record<string, FakeCommand>,
    findCommand(this: { commands: Record<string, FakeCommand> }, id: string) {
      return this.commands[id];
    },
    executeCommandById(id: string) {
      executed.push(id);
      return true;
    },
  });
  const add = (command: FakeCommand): void => {
    commands.commands[command.id] = command;
  };
  add({ id: 'editor:undo', name: 'Undo', icon: 'lucide-undo-2' });
  add({ id: 'editor:toggle-bold', name: 'Toggle bold', icon: 'lucide-bold', editorIsActive: (e) => (e as unknown as { bold: boolean }).bold });
  add({ id: 'editor:configure-toolbar', name: 'Configure mobile toolbar' });
  add({ id: 'plugin:thing', name: 'Plugin thing' });
  const vault = Object.assign(new Events(), {
    config,
    getConfig(this: { config: Record<string, unknown> }, key: string) {
      return this.config[key];
    },
  });
  const workspace = Object.assign(new Events(), { activeEditor: { editor } as { editor: O.Editor } | null });
  const app = { dom: { appContainerEl }, commands, vault, workspace } as unknown as AppInternal;
  const toolbar = new MobileToolbar(app);
  const setFocus = (value: boolean): void => {
    focused = value;
  };
  const buttons = (): HTMLElement[] => Array.from(toolbar.containerEl.querySelectorAll<HTMLElement>('.mobile-toolbar-option'));
  return { app, toolbar, appContainerEl, editor, executed, commands, vault, workspace, setFocus, buttons, add };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.empty();
  document.body.className = '';
  vi.unstubAllGlobals();
});

describe('MobileToolbar', () => {
  it('builds its DOM detached and touches nothing on construction', () => {
    const { toolbar, appContainerEl, commands, vault } = setup();
    expect(toolbar.containerEl.className).toBe('mobile-toolbar');
    expect(toolbar.containerEl.isConnected).toBe(false);
    const path: string[] = [];
    for (let el: Element | null = toolbar.containerEl; el; el = el.firstElementChild) path.push(el.className);
    expect(path).toEqual(['mobile-toolbar', 'mobile-toolbar-options-container', 'mobile-toolbar-options-list-container mod-raised', 'mobile-toolbar-options-list']);
    expect(appContainerEl.children).toHaveLength(1);
    expect(document.body.classList.contains('mod-toolbar-open')).toBe(false);
    // No subscription before the first show.
    expect((commands as unknown as { _: Record<string, unknown> })._.changed).toBeUndefined();
    expect((vault as unknown as { _: Record<string, unknown> })._['config-changed']).toBeUndefined();
  });

  it('is shown as the last child of the shell while an editor has focus, and hidden shortly after', () => {
    const { toolbar, appContainerEl, setFocus } = setup();
    toolbar.update();
    expect(toolbar.containerEl.isConnected).toBe(false);
    setFocus(true);
    toolbar.update();
    expect(appContainerEl.lastElementChild).toBe(toolbar.containerEl);
    expect(document.body.classList.contains('mod-toolbar-open')).toBe(true);
    expect(toolbar.isShown).toBe(true);

    setFocus(false);
    toolbar.update();
    // Still there during the grace period.
    expect(toolbar.containerEl.isConnected).toBe(true);
    vi.advanceTimersByTime(150);
    expect(toolbar.containerEl.isConnected).toBe(false);
    expect(document.body.classList.contains('mod-toolbar-open')).toBe(false);
    expect(toolbar.isShown).toBe(false);
  });

  it('does not flicker when focus moves from one editor to another', () => {
    const { toolbar, setFocus } = setup();
    setFocus(true);
    toolbar.update();
    setFocus(false);
    toolbar.update();
    vi.advanceTimersByTime(50);
    setFocus(true);
    toolbar.update();
    vi.advanceTimersByTime(500);
    expect(toolbar.containerEl.isConnected).toBe(true);
  });

  it('falls back to the body without app.dom and hides without an active editor', () => {
    const { toolbar, app, workspace, setFocus } = setup();
    (app as unknown as { dom: unknown }).dom = undefined;
    setFocus(true);
    toolbar.update();
    expect(toolbar.containerEl.parentElement).toBe(document.body);
    workspace.activeEditor = null;
    toolbar.update();
    vi.advanceTimersByTime(150);
    expect(toolbar.containerEl.isConnected).toBe(false);
  });

  it('renders one button per known command of the configured list, in order', () => {
    const { toolbar, setFocus, buttons } = setup({ mobileToolbarCommands: ['editor:toggle-bold', 'missing:command', 'plugin:thing', 'editor:undo'] });
    setFocus(true);
    toolbar.update();
    expect(toolbar.commandIds).toEqual(['editor:toggle-bold', 'plugin:thing', 'editor:undo']);
    const list = buttons();
    expect(list.map((el) => el.dataset.commandId)).toEqual(['editor:toggle-bold', 'plugin:thing', 'editor:undo']);
    expect(list.map((el) => el.getAttribute('aria-label'))).toEqual(['Toggle bold', 'Plugin thing', 'Undo']);
    for (const el of list) {
      expect(el.getAttribute('role')).toBe('button');
      expect(el.getAttribute('tabindex')).toBe('0');
      expect(el.querySelector('svg')).not.toBeNull();
    }
    // Only toggles carry aria-pressed.
    expect(list.map((el) => el.getAttribute('aria-pressed'))).toEqual(['false', null, null]);
  });

  it('uses the default list when the config has none', () => {
    const { toolbar, setFocus } = setup();
    setFocus(true);
    toolbar.update();
    const known = ['editor:undo', 'editor:toggle-bold', 'editor:configure-toolbar'];
    expect(toolbar.commandIds).toEqual(DEFAULT_MOBILE_TOOLBAR_COMMANDS.filter((id) => known.includes(id)));
  });

  it('rebuilds when the config list or the command set changes', () => {
    const { toolbar, setFocus, vault, commands, add } = setup({ mobileToolbarCommands: ['editor:undo', 'late:command'] });
    setFocus(true);
    toolbar.update();
    expect(toolbar.commandIds).toEqual(['editor:undo']);
    add({ id: 'late:command', name: 'Late' });
    commands.trigger('changed');
    expect(toolbar.commandIds).toEqual(['editor:undo', 'late:command']);
    (vault as unknown as { config: Record<string, unknown> }).config.mobileToolbarCommands = ['editor:toggle-bold'];
    vault.trigger('config-changed', 'tabSize');
    expect(toolbar.commandIds).toEqual(['editor:undo', 'late:command']);
    vault.trigger('config-changed', 'mobileToolbarCommands');
    expect(toolbar.commandIds).toEqual(['editor:toggle-bold']);
  });

  it('runs the command through the manager on click and on Enter or Space, keeping the editor focus', () => {
    const { toolbar, setFocus, buttons, executed } = setup({ mobileToolbarCommands: ['editor:undo', 'editor:toggle-bold'] });
    setFocus(true);
    toolbar.update();
    const [undo, bold] = buttons();
    for (const type of ['mousedown', 'pointerdown']) {
      const press = new Event(type, { bubbles: true, cancelable: true });
      undo!.dispatchEvent(press);
      expect(press.defaultPrevented, type).toBe(true);
    }
    expect(executed).toEqual([]);
    undo!.querySelector('svg')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(executed).toEqual(['editor:undo']);
    bold!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    bold!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    bold!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
    expect(executed).toEqual(['editor:undo', 'editor:toggle-bold', 'editor:toggle-bold']);
    // A click on the bar itself, outside any button, does nothing.
    toolbar.containerEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(executed).toHaveLength(3);
  });

  it('calls executeCommandById on the manager at click time, so a patched manager is honoured', () => {
    const { toolbar, setFocus, buttons, commands } = setup({ mobileToolbarCommands: ['editor:undo'] });
    setFocus(true);
    toolbar.update();
    const patched: string[] = [];
    (commands as unknown as { executeCommandById(id: string): boolean }).executeCommandById = (id) => (patched.push(id), true);
    buttons()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(patched).toEqual(['editor:undo']);
  });

  it('reflects the pressed state of toggles on update, after a command and on selection changes', () => {
    const { toolbar, setFocus, buttons, editor, workspace } = setup({ mobileToolbarCommands: ['editor:toggle-bold'] });
    setFocus(true);
    toolbar.update();
    const [bold] = buttons();
    expect(bold!.getAttribute('aria-pressed')).toBe('false');
    editor.bold = true;
    toolbar.update();
    expect(bold!.getAttribute('aria-pressed')).toBe('true');
    expect(bold!.classList.contains('is-active')).toBe(true);
    editor.bold = false;
    workspace.trigger('editor-selection-change');
    expect(bold!.getAttribute('aria-pressed')).toBe('false');
    editor.bold = true;
    bold!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(bold!.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps itself above the on-screen keyboard through the visual viewport', () => {
    const viewport = Object.assign(new EventTarget(), { height: 500, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 800);
    const { toolbar, setFocus } = setup();
    setFocus(true);
    toolbar.update();
    expect(toolbar.containerEl.style.getPropertyValue('--mobile-toolbar-offset')).toBe('300px');
    viewport.height = 780;
    viewport.offsetTop = 40;
    viewport.dispatchEvent(new Event('resize'));
    expect(toolbar.containerEl.style.getPropertyValue('--mobile-toolbar-offset')).toBe('0px');
    viewport.height = 600;
    viewport.offsetTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    expect(toolbar.containerEl.style.getPropertyValue('--mobile-toolbar-offset')).toBe('200px');
    // No listener is left behind once hidden.
    setFocus(false);
    toolbar.update();
    vi.advanceTimersByTime(150);
    viewport.height = 100;
    viewport.dispatchEvent(new Event('resize'));
    expect(toolbar.containerEl.style.getPropertyValue('--mobile-toolbar-offset')).toBe('200px');
  });
});
