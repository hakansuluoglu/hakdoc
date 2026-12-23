import { Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { registerPane, revealPane } from '../backlink/kit/pane';
import { STRINGS } from './strings';
import { OUTGOING_HOVER_SOURCE, OUTGOING_VIEW_TYPE, OutgoingLinkView } from './view';

class OutgoingLinkPlugin extends Plugin {
  async onload(): Promise<void> {
    registerPane(this, OUTGOING_VIEW_TYPE, 'right', (leaf) => new OutgoingLinkView(leaf));
    this.registerHoverLinkSource(OUTGOING_HOVER_SOURCE, { display: STRINGS.hoverSource, defaultMod: true });
    this.addCommand({ id: 'open', name: STRINGS.commandOpen, icon: 'links-going-out', callback: () => void revealPane(this.app, OUTGOING_VIEW_TYPE, 'right') });
  }
}

const definition: InternalPluginDefinition = {
  id: 'outgoing-link',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: true,
  create: (app, manifest) => new OutgoingLinkPlugin(app, manifest),
};
export default definition;
