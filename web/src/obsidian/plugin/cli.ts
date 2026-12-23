import type * as O from 'obsidian';
import type * as I from '../internal';

/**
 * `app.cli`: the registry behind `Plugin.registerCliHandler` (plugin-loader §6.9). Handlers are
 * stored and listed; no shell ever invokes them in HakDoc.
 */
export class AppCli implements I.AppCli {
  app: I.AppInternal;
  handlers: Map<string, I.CliHandlerEntry>;

  constructor(app: I.AppInternal) {
    this.app = app;
    this.handlers = new Map();
  }

  registerHandler(cmd: string, description: string, flags: O.CliFlags | null, handler: O.CliHandler): void {
    if (this.handlers.has(cmd)) throw new Error(`Command "${cmd}" is already registered as a handler.`);
    this.handlers.set(cmd, { handler, description, flags: flags ?? undefined });
  }

  unregisterHandler(cmd: string, handler?: O.CliHandler): void {
    const entry = this.handlers.get(cmd);
    if (entry && (!handler || entry.handler === handler)) this.handlers.delete(cmd);
  }

  /** Upstream installs `window.handleCli` here; nothing can call it in a browser tab, so nothing is installed. */
  init(): void {}
}
