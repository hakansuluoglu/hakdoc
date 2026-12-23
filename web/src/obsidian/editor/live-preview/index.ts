// Live Preview: the same editor with extra decorations (design/compat/editor.md §7). Source mode
// shows exactly the token and line classes; everything here is added on top while
// `editorLivePreviewField` is true.
import type { Extension } from '@codemirror/state';
import { livePreviewState } from '../state-fields';
import { blockLivePreview, type BlockHost } from './blocks';
import { inlineLivePreview } from './inline';
import { livePreviewStateExtensions } from './state';

/** The Live Preview extensions of one editor. */
export function livePreview(host: BlockHost): Extension {
  return [livePreviewState as unknown as Extension, livePreviewStateExtensions, inlineLivePreview(host), blockLivePreview(host)];
}

export { refreshLivePreview } from './state';
