// editor/'s built-in registrar (design/seams.md §2.4): the `markdown` view type with the `md`
// extension, the `md` embed creator, and the `editor:*` commands. `App` calls it once, before any
// plugin is loaded.
import type * as O from 'obsidian';
import { anyPhase } from '../internal';
import type { AppInternal } from '../internal';
import { registerEditorCommands } from './commands';
import type * as I from './internal';
import { markdownEmbedCreator } from './markdown-embed';
import { MarkdownView } from './markdown-view';

const strings = {
  togglePreview: 'Toggle reading view',
  addProperty: 'Add file property',
};

function activeMarkdownView(app: AppInternal): I.MarkdownViewInternal | null {
  return (anyPhase(app.workspace).getActiveViewOfType(MarkdownView as unknown as O.Constructor<O.MarkdownView>) as I.MarkdownViewInternal | null) ?? null;
}

export const registerBuiltins: I.EditorBuiltins = (app) => {
  app.viewRegistry.registerView('markdown', (leaf) => new MarkdownView(leaf) as unknown as O.View);
  app.viewRegistry.registerExtensions(['md'], 'markdown');
  app.embedRegistry.registerExtension('md', markdownEmbedCreator);
  registerEditorCommands(app);

  app.commands.addCommand({
    id: 'markdown:toggle-preview',
    name: strings.togglePreview,
    icon: 'lucide-book-open',
    hotkeys: [{ modifiers: ['Mod'], key: 'E' }],
    checkCallback: (checking) => {
      const view = activeMarkdownView(app);
      if (!view) return false;
      if (!checking) view.toggleMode();
      return true;
    },
  });
  app.commands.addCommand({
    id: 'markdown:add-metadata-property',
    name: strings.addProperty,
    icon: 'lucide-plus-circle',
    hotkeys: [{ modifiers: ['Mod'], key: ';' }],
    checkCallback: (checking) => {
      const view = activeMarkdownView(app);
      const metadata = view?.metadataEditor as { addProperty?(): void } | null | undefined;
      if (!view || !view.canShowProperties() || !metadata || typeof metadata.addProperty != 'function') return false;
      if (!checking) metadata.addProperty();
      return true;
    },
  });
};
