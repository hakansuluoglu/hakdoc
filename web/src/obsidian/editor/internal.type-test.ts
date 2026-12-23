// Compile-time check that the classes of editor/ satisfy the seams of ./internal.ts
// (design/seams.md §1 "editor/"). No run-time code.
import type { ItemViewHeader } from '../workspace/internal';
import type { CMEditor } from './cm-editor';
import type { MarkdownEditor } from './edit/markdown-editor';
import type { EditorSuggestManager } from './editor-suggest-manager';
import type { FoldManager } from './fold-manager';
import type * as I from './internal';
import type { MarkdownEmbed } from './markdown-embed';
import type { MarkdownEditView, MarkdownView } from './markdown-view';
import type { MobileToolbar } from './mobile-toolbar';
import type { registerBuiltins } from './builtins';

type Assert<T extends U, U> = T;

export type EditorSeam = Assert<CMEditor, I.EditorInternal>;
export type EditorStaticsSeam = Assert<typeof CMEditor, I.EditorStatics>;
export type EditComponentSeam = Assert<MarkdownEditor, I.MarkdownEditorComponent>;
export type EditComponentConstructorSeam = Assert<typeof MarkdownEditor, I.MarkdownEditorConstructor>;
export type EditViewSeam = Assert<MarkdownEditView, I.MarkdownEditorComponent>;
// The header elements come from workspace/'s ItemView, which is a skeleton in this branch.
export type ViewSeam = Assert<MarkdownView, Omit<I.MarkdownViewInternal, keyof ItemViewHeader | 'previewMode' | 'modes'>>;
export type ViewStaticsSeam = Assert<typeof MarkdownView, I.MarkdownViewStatics>;
export type ViewIsOwner = Assert<MarkdownView, I.MarkdownEditorOwner>;
export type EmbedSeam = Assert<MarkdownEmbed, I.MarkdownEmbed>;
export type SuggestManagerSeam = Assert<EditorSuggestManager, I.EditorSuggestManager>;
export type SuggestManagerConstructorSeam = Assert<typeof EditorSuggestManager, I.EditorSuggestManagerConstructor>;
export type FoldManagerSeam = Assert<FoldManager, I.FoldManager>;
export type FoldManagerConstructorSeam = Assert<typeof FoldManager, I.FoldManagerConstructor>;
export type MobileToolbarSeam = Assert<MobileToolbar, I.MobileToolbar>;
export type MobileToolbarConstructorSeam = Assert<typeof MobileToolbar, I.MobileToolbarConstructor>;
export type BuiltinsSeam = Assert<typeof registerBuiltins, I.EditorBuiltins>;
