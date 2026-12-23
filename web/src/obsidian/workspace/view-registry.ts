import type * as O from 'obsidian';
import { Events } from '../base/events';
import type * as I from './internal';

/**
 * `app.viewRegistry`: view type → creator and file extension → view type (plugin-loader §6.7).
 * Starts empty; the owners' registrars add the built-ins. The workspace listens to the three events
 * and rebuilds leaves.
 */
export class ViewRegistry extends Events implements I.ViewRegistry {
  viewByType: Record<string, O.ViewCreator>;
  typeByExtension: Record<string, string>;

  constructor() {
    super();
    this.viewByType = {};
    this.typeByExtension = {};
  }

  registerView(type: string, viewCreator: O.ViewCreator): void {
    if (Object.hasOwn(this.viewByType, type)) {
      throw new Error(`Attempting to register an existing view type "${type}"`);
    }
    this.viewByType[type] = viewCreator;
    this.trigger('view-registered', type);
  }

  unregisterView(type: string): void {
    if (!Object.hasOwn(this.viewByType, type)) return;
    delete this.viewByType[type];
    this.trigger('view-unregistered', type);
  }

  registerExtensions(extensions: string[], type: string): void {
    // Checked up front so a failing call registers nothing.
    for (const extension of extensions) {
      if (Object.hasOwn(this.typeByExtension, extension)) {
        throw new Error(`Attempting to register an existing file extension "${extension}"`);
      }
    }
    for (const extension of extensions) this.typeByExtension[extension] = type;
    this.trigger('extensions-updated');
  }

  unregisterExtensions(extensions: string[]): void {
    for (const extension of extensions) delete this.typeByExtension[extension];
    this.trigger('extensions-updated');
  }

  registerViewWithExtensions(extensions: string[], type: string, viewCreator: O.ViewCreator): void {
    this.registerView(type, viewCreator);
    this.registerExtensions(extensions, type);
  }

  getViewCreatorByType(type: string): O.ViewCreator | undefined {
    return Object.hasOwn(this.viewByType, type) ? this.viewByType[type] : undefined;
  }

  getTypeByExtension(extension: string): string | undefined {
    return Object.hasOwn(this.typeByExtension, extension) ? this.typeByExtension[extension] : undefined;
  }

  isExtensionRegistered(extension: string): boolean {
    return Object.hasOwn(this.typeByExtension, extension);
  }
}
