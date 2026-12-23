import type * as O from 'obsidian';
import type * as I from '../internal';

/**
 * `app.embedRegistry`: file extension → creator of the component that renders a file of that kind
 * inside another note (design/compat/plugin-loader.md §6.7). Starts empty; the built-in registrars
 * fill it (markdown/ the media kinds, editor/ `md`).
 */
export class EmbedRegistry implements I.EmbedRegistry {
  // Plain object, own property: Kanban reads `embedByExtension.md` directly during `onload`.
  embedByExtension: Record<string, I.EmbedCreator>;

  constructor() {
    this.embedByExtension = {};
  }

  registerExtension(extension: string, creator: I.EmbedCreator): void {
    if (this.isExtensionRegistered(extension)) {
      throw new Error(`Attempting to register an existing file extension "${extension}"`);
    }
    this.embedByExtension[extension] = creator;
  }

  registerExtensions(extensions: string[], creator: I.EmbedCreator): void {
    for (const extension of extensions) this.registerExtension(extension, creator);
  }

  unregisterExtension(extension: string): void {
    delete this.embedByExtension[extension];
  }

  unregisterExtensions(extensions: string[]): void {
    for (const extension of extensions) this.unregisterExtension(extension);
  }

  isExtensionRegistered(extension: string): boolean {
    return Object.hasOwn(this.embedByExtension, extension);
  }

  getEmbedCreator(file: O.TFile): I.EmbedCreator | null {
    const extension = String(file?.extension ?? '').toLowerCase();
    return this.isExtensionRegistered(extension) ? (this.embedByExtension[extension] ?? null) : null;
  }
}
