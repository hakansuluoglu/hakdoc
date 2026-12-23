import { Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { registerPane, revealPane } from '../backlink/kit/pane';
import { STRINGS } from './strings';
import { TAG_VIEW_TYPE, TagView } from './view';

class TagPanePlugin extends Plugin {
  async onload(): Promise<void> {
    registerPane(this, TAG_VIEW_TYPE, 'left', (leaf) => new TagView(leaf));
    this.addCommand({ id: 'open', name: STRINGS.commandOpen, icon: 'lucide-tags', callback: () => void revealPane(this.app, TAG_VIEW_TYPE, 'left') });
  }
}

const definition: InternalPluginDefinition = {
  id: 'tag-pane',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: true,
  create: (app, manifest) => new TagPanePlugin(app, manifest),
};
export default definition;
