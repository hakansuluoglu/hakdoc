// Following links from the editor: a plain click on a rendered link in Live Preview, a Mod-click on
// link syntax in either mode, and the `hover-link` event the page-preview plugin listens to.
import { type Extension, type StateField } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Keymap } from '../../base/keymap';
import { anyPhase } from '../../internal';
import type { ClickableToken } from '../cm-editor';
import { openLink } from '../live-preview/widgets';
import { editorLivePreviewField } from '../state-fields';
import type { BaseEditor } from './base-editor';

function tokenAtEvent(host: BaseEditor, view: EditorView, evt: MouseEvent): ClickableToken | null {
  const target = evt.target as HTMLElement | null;
  if (!target || !view.contentDOM.contains(target)) return null;
  // Text in a rendered widget (a callout, an embed) is not editor text.
  if (target.closest('.cm-embed-block, .internal-embed, .cm-html-embed, .math')) return null;
  const offset = view.posAtCoords({ x: evt.clientX, y: evt.clientY }, false);
  return host.editor.getClickableTokenAt(host.editor.offsetToPos(offset));
}

/** Opens what a token points at. */
export function followToken(host: BaseEditor, token: ClickableToken, newLeaf: unknown): boolean {
  if (token.type == 'internal-link') {
    openLink(host, token.text, false, newLeaf);
    return true;
  }
  if (token.type == 'external-link') {
    openLink(host, token.text, true, newLeaf);
    return true;
  }
  if (token.type == 'tag') {
    const plugins = (host.app as unknown as { internalPlugins?: { getPluginById?(id: string): { instance?: { openGlobalSearch?(query: string): void } } | null } }).internalPlugins;
    const search = plugins?.getPluginById?.('global-search')?.instance;
    if (search?.openGlobalSearch) {
      search.openGlobalSearch(`tag:${token.text}`);
      return true;
    }
  }
  return false;
}

export function linkInteractions(host: BaseEditor): Extension {
  let pending: { token: ClickableToken; x: number; y: number } | null = null;
  const livePreview = (view: EditorView): boolean => view.state.field(editorLivePreviewField as unknown as StateField<boolean>, false) === true;

  return EditorView.domEventHandlers({
    mousedown(evt, view) {
      pending = null;
      if (evt.button != 0 && evt.button != 1) return false;
      const target = evt.target as HTMLElement | null;
      const mod = Keymap.isModEvent(evt);
      // Live Preview: the rendered text of a link is a link. Source mode: only with the modifier.
      const rendered = livePreview(view) && !!target?.closest?.('.cm-underline, .external-link');
      if (!rendered && !mod) return false;
      const token = tokenAtEvent(host, view, evt);
      if (!token || token.type == 'blockid' || token.type == 'footref') return false;
      if (token.type == 'tag' && !mod) return false;
      pending = { token, x: evt.clientX, y: evt.clientY };
      // The click follows the link; it must not also move the caret (which would reveal the source).
      evt.preventDefault();
      return true;
    },
    mouseup(evt) {
      const current = pending;
      pending = null;
      if (!current) return false;
      if (Math.abs(evt.clientX - current.x) > 4 || Math.abs(evt.clientY - current.y) > 4) return false;
      const newLeaf = evt.button == 1 ? 'tab' : Keymap.isModEvent(evt);
      followToken(host, current.token, newLeaf);
      evt.preventDefault();
      return true;
    },
    mouseover(evt, view) {
      const target = evt.target as HTMLElement | null;
      if (!target?.closest?.('.cm-underline, .cm-hmd-internal-link')) return false;
      const token = tokenAtEvent(host, view, evt);
      if (!token || token.type != 'internal-link') return false;
      anyPhase(host.app.workspace)?.trigger?.('hover-link', {
        event: evt,
        source: 'editor',
        hoverParent: host.owner,
        targetEl: target,
        linktext: token.text,
        sourcePath: host.path,
      });
      return false;
    },
  });
}
