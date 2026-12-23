// Live Preview: the same editor with extra decorations (design/compat/editor.md §7).
import type { Extension } from '@codemirror/state';
import type { BaseEditor } from '../edit/base-editor';

/** The Live Preview extensions of one editor. */
export function livePreview(_host: BaseEditor): Extension {
  return [];
}
