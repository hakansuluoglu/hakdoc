import { Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { registerPane, revealPane } from '../backlink/kit/pane';
import { ALL_PROPERTIES_VIEW_TYPE, AllPropertiesView } from './all-view';
import { FILE_PROPERTIES_VIEW_TYPE, FilePropertiesView } from './file-view';
import { STRINGS } from './strings';

class PropertiesPlugin extends Plugin {
  async onload(): Promise<void> {
    registerPane(this, ALL_PROPERTIES_VIEW_TYPE, 'left', (leaf) => new AllPropertiesView(leaf));
    registerPane(this, FILE_PROPERTIES_VIEW_TYPE, 'right', (leaf) => new FilePropertiesView(leaf));
    this.addCommand({ id: 'open', name: STRINGS.commandOpenAll, icon: 'lucide-archive', callback: () => void revealPane(this.app, ALL_PROPERTIES_VIEW_TYPE, 'left') });
    this.addCommand({ id: 'open-local', name: STRINGS.commandOpenFile, icon: 'lucide-info', callback: () => void revealPane(this.app, FILE_PROPERTIES_VIEW_TYPE, 'right') });
  }
}

const definition: InternalPluginDefinition = {
  id: 'properties',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: true,
  create: (app, manifest) => new PropertiesPlugin(app, manifest),
};
export default definition;
