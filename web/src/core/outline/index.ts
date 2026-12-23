import { Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { registerPane, revealPane } from '../backlink/kit/pane';
import { STRINGS } from './strings';
import { OUTLINE_VIEW_TYPE, OutlineView } from './view';

class OutlinePlugin extends Plugin {
  async onload(): Promise<void> {
    registerPane(this, OUTLINE_VIEW_TYPE, 'right', (leaf) => new OutlineView(leaf));
    this.addCommand({ id: 'open', name: STRINGS.commandOpen, icon: 'lucide-list', callback: () => void revealPane(this.app, OUTLINE_VIEW_TYPE, 'right') });
  }
}

const definition: InternalPluginDefinition = {
  id: 'outline',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: true,
  create: (app, manifest) => new OutlinePlugin(app, manifest),
};
export default definition;
