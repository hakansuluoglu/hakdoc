// Runs before every other gallery module: the DOM helpers must exist before a builder is called,
// and CodeMirror must have mounted its generated base theme before the mock editor is built.
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { installGlobals } from '../../web/src/obsidian/base/globals/index';

installGlobals(window);

/**
 * A real editor view, created detached and thrown away. Constructing it makes CodeMirror insert
 * its style element as the first child of `head`, and its root element carries the generated
 * theme class names that scope those rules. The mock `.cm-editor` reuses the names so the app
 * stylesheet has to beat the same rules as in the app.
 */
function probeCodeMirror(): string[] {
  const view = new EditorView({ state: EditorState.create({ doc: '' }) });
  const generated = view.dom.className.split(/\s+/).filter((name) => name !== '' && name !== 'cm-editor' && name !== 'cm-focused');
  view.destroy();
  return generated;
}

/** Generated class names CodeMirror puts next to `cm-editor`. */
export const codeMirrorClasses: string[] = probeCodeMirror();
