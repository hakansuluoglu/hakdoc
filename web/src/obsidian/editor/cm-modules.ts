// The one copy of CodeMirror 6 and Lezer, and the module objects plugins get from `require`
// (design/compat/editor.md §1). Everything in editor/ imports the stock packages directly, except
// the stream language, which comes from `./cm/stream-language` (re-exported here as part of the
// patched `@codemirror/language` object).
import * as autocomplete from '@codemirror/autocomplete';
import * as collab from '@codemirror/collab';
import * as commands from '@codemirror/commands';
import * as stockLanguage from '@codemirror/language';
import * as lint from '@codemirror/lint';
import * as search from '@codemirror/search';
import * as stockState from '@codemirror/state';
import * as stockView from '@codemirror/view';
import * as lezerCommon from '@lezer/common';
import * as lezerHighlight from '@lezer/highlight';
import * as lezerLr from '@lezer/lr';
import { ignoreSpellcheckToken, lineHighlighter } from './cm/line-highlighter';
import { StreamLanguage, StringStream, lineClassNodeProp, tokenClassNodeProp } from './cm/stream-language';

type ModuleObject = Record<string, unknown>;

let patched = false;

/** Compatibility patches on the shared classes; idempotent, applied when this module is evaluated. */
function applyPatches(): void {
  if (patched) return;
  patched = true;

  // 0.19-era precedence names.
  const prec = stockState.Prec as unknown as Record<string, unknown>;
  prec.override = stockState.Prec.highest;
  prec.extend = stockState.Prec.high;
  prec.fallback = stockState.Prec.lowest;

  // The browser's EditContext API is not used: IME and spellcheck behave more predictably on the
  // plain contenteditable path across Chrome and Safari. Must be set before the first view exists.
  (stockView.EditorView as unknown as { EDIT_CONTEXT: boolean }).EDIT_CONTEXT = false;

  // Pre-0.20 `tree.iterate({enter(type, from, to)})`: detected by callback arity.
  const proto = lezerCommon.Tree.prototype as unknown as { iterate(spec: any): void; __legacyIterate?: boolean };
  if (!proto.__legacyIterate) {
    const iterate = proto.iterate;
    let warned = false;
    proto.iterate = function (this: lezerCommon.Tree, spec: any): void {
      const { enter, leave } = spec ?? {};
      if ((typeof enter == 'function' && enter.length > 1) || (typeof leave == 'function' && leave.length > 1)) {
        if (!warned) {
          warned = true;
          console.error(new Error('[CM6] tree.iterate has changed syntax.'));
        }
        spec = {
          ...spec,
          enter: enter && ((node: lezerCommon.SyntaxNodeRef) => enter(node.type, node.from, node.to)),
          leave: leave && ((node: lezerCommon.SyntaxNodeRef) => leave(node.type, node.from, node.to)),
        };
      }
      return iterate.call(this, spec);
    };
    Object.defineProperty(proto, '__legacyIterate', { value: true });
  }
}

applyPatches();

const noopField = (): { from(): void } => ({ from() {} });

/** `@codemirror/view` as handed to plugins: the package plus the 0.19 `PluginField` stub. */
export const viewModule: ModuleObject = {
  ...stockView,
  PluginField: { define: noopField(), decorations: noopField(), atomicRanges: noopField(), scrollMargins: noopField() },
};

/** `@codemirror/language` as handed to plugins: the package with the class-named stream language and four extra exports. */
export const languageModule: ModuleObject = {
  ...stockLanguage,
  StreamLanguage,
  StringStream,
  tokenClassNodeProp,
  lineClassNodeProp,
  ignoreSpellcheckToken,
  lineHighlighter,
};

const stateModule: ModuleObject = { ...stockState };
const commandsModule: ModuleObject = { ...commands };
const autocompleteModule: ModuleObject = { ...autocomplete };

/** Module id → module object, exactly the ids of editor.md §1.1 (primary table and the twelve legacy aliases). */
export const codemirrorModules: Record<string, unknown> = {
  '@codemirror/autocomplete': autocompleteModule,
  '@codemirror/collab': { ...collab },
  '@codemirror/commands': commandsModule,
  '@codemirror/language': languageModule,
  '@codemirror/lint': { ...lint },
  '@codemirror/search': { ...search },
  '@codemirror/state': stateModule,
  '@codemirror/text': stateModule,
  '@codemirror/view': viewModule,
  '@lezer/common': { ...lezerCommon },
  '@lezer/lr': { ...lezerLr },
  '@lezer/highlight': { ...lezerHighlight },
  // Deprecated 0.19-era names; each is the same object as its target.
  '@codemirror/closebrackets': autocompleteModule,
  '@codemirror/comment': commandsModule,
  '@codemirror/fold': languageModule,
  '@codemirror/gutter': viewModule,
  '@codemirror/highlight': languageModule,
  '@codemirror/history': commandsModule,
  '@codemirror/matchbrackets': languageModule,
  '@codemirror/panel': viewModule,
  '@codemirror/rangeset': stateModule,
  '@codemirror/rectangular-selection': viewModule,
  '@codemirror/stream-parser': languageModule,
  '@codemirror/tooltip': viewModule,
};

/** The deprecated ids, for a loader that wants to log their use (editor.md §1.1 step 1). */
export const deprecatedCodemirrorModules: readonly string[] = [
  '@codemirror/closebrackets',
  '@codemirror/comment',
  '@codemirror/fold',
  '@codemirror/gutter',
  '@codemirror/highlight',
  '@codemirror/history',
  '@codemirror/matchbrackets',
  '@codemirror/panel',
  '@codemirror/rangeset',
  '@codemirror/rectangular-selection',
  '@codemirror/stream-parser',
  '@codemirror/tooltip',
];
