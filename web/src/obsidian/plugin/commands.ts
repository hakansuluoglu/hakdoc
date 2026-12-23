import type * as O from 'obsidian';
import { Events } from '../base/events';
import { Platform } from '../base/platform';
import type * as I from '../internal';
import { t } from './strings';

/** What the editor-command wrapper needs from the active editor owner (a `MarkdownView` or an embed). */
interface EditorOwner extends O.MarkdownFileInfo {
  getMode?: () => string;
  titleEl?: HTMLElement;
  inlineTitleEl?: HTMLElement;
}

/**
 * Builds the `checkCallback` the host assigns to an editor command (plugin-loader §5.4, editor §3.3).
 * It answers "not available" without a usable editor, while the editor shows the reading view
 * (unless `allowPreview`), while focus is in the tab title or the inline title, and while focus is
 * inside the properties editor (unless `allowProperties`).
 */
function editorCheckCallback(app: I.AppInternal, command: I.CommandInternal): (checking: boolean) => boolean | void {
  return (checking: boolean): boolean | void => {
    const info = app.workspace.activeEditor as EditorOwner | null;
    const editor = info?.editor;
    if (!info || !editor) return false;
    if (!command.allowPreview && typeof info.getMode === 'function' && info.getMode() === 'preview') return false;
    const focused = activeDocument.activeElement;
    if (focused) {
      if (info.titleEl?.contains(focused) || info.inlineTitleEl?.contains(focused)) return false;
      if (!command.allowProperties && focused.closest('.metadata-container')) return false;
    }
    if (command.editorCheckCallback) return command.editorCheckCallback(checking, editor, info as O.MarkdownView | O.MarkdownFileInfo);
    if (command.editorCallback) {
      if (!checking) command.editorCallback(editor, info as O.MarkdownView | O.MarkdownFileInfo);
      return true;
    }
    return false;
  };
}

/** `app.commands` (plugin-loader §5.4, §6.2). */
export class CommandManager extends Events implements I.CommandManager {
  app: I.AppInternal;
  commands: Record<string, I.CommandInternal>;
  editorCommands: Record<string, I.CommandInternal>;

  constructor(app: I.AppInternal) {
    super();
    this.app = app;
    this.commands = {};
    this.editorCommands = {};
  }

  addCommand(command: O.Command): void {
    const cmd = command as I.CommandInternal;
    // Never true in HakDoc (the profile is always mobile); kept because the rule is part of the contract.
    if (cmd.mobileOnly && !Platform.isMobile) return;
    const isEditorCommand = !!(cmd.editorCallback || cmd.editorCheckCallback);
    if (isEditorCommand) cmd.checkCallback = editorCheckCallback(this.app, cmd);
    if (isEditorCommand || cmd.showOnMobileToolbar) this.editorCommands[cmd.id] = cmd;
    this.commands[cmd.id] = cmd;
    if (cmd.hotkeys && cmd.hotkeys.length > 0) this.app.hotkeyManager.addDefaultHotkeys(cmd.id, cmd.hotkeys);
    this.trigger('changed');
  }

  removeCommand(id: string): void {
    this.app.hotkeyManager.removeDefaultHotkeys(id);
    delete this.commands[id];
    delete this.editorCommands[id];
    this.trigger('changed');
  }

  findCommand(id: string): I.CommandInternal | undefined {
    return Object.prototype.hasOwnProperty.call(this.commands, id) ? this.commands[id] : undefined;
  }

  listCommands(): I.CommandInternal[] {
    const available: I.CommandInternal[] = [];
    for (const command of Object.values(this.commands)) {
      if (!command.checkCallback) {
        available.push(command);
        continue;
      }
      try {
        if (command.checkCallback(true)) available.push(command);
      } catch (error) {
        console.error(error);
      }
    }
    return available;
  }

  executeCommandById(id: string, event?: O.UserEvent | null): boolean {
    const command = this.findCommand(id);
    if (!command) return false;
    // Through the instance on purpose: Kanban replaces `executeCommand` after layout-ready (seams §5).
    return this.executeCommand(command, event);
  }

  executeCommand(command: I.CommandInternal, event?: O.UserEvent | null): boolean {
    this.app.lastEvent = event ?? null;
    try {
      if (command.checkCallback) command.checkCallback(false);
      else if (command.callback) command.callback();
      return true;
    } catch (error) {
      console.error(t('command.failed', { id: command.id }), error);
      return false;
    }
  }
}
