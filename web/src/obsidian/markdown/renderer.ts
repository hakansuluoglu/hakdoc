// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { MarkdownRenderChild } from './render-child';
import { notImplemented } from '../not-implemented';

export abstract class MarkdownRenderer extends MarkdownRenderChild implements O.MarkdownRenderer {
  app!: O.App;
  hoverPopover!: O.HoverPopover | null;
  abstract get file(): O.TFile;
  static renderMarkdown(markdown: string, el: HTMLElement, sourcePath: string, component: O.Component): Promise<void> {
    throw notImplemented('MarkdownRenderer.renderMarkdown');
  }
  static render(app: O.App, markdown: string, el: HTMLElement, sourcePath: string, component: O.Component): Promise<void> {
    throw notImplemented('MarkdownRenderer.render');
  }
}

export class MarkdownPreviewRenderer implements O.MarkdownPreviewRenderer {
  static registerPostProcessor(postProcessor: O.MarkdownPostProcessor, sortOrder?: number): void {
    throw notImplemented('MarkdownPreviewRenderer.registerPostProcessor');
  }
  static unregisterPostProcessor(postProcessor: O.MarkdownPostProcessor): void {
    throw notImplemented('MarkdownPreviewRenderer.unregisterPostProcessor');
  }
  static createCodeBlockPostProcessor(language: string, handler: (source: string, el: HTMLElement, ctx: O.MarkdownPostProcessorContext) => Promise<any> | void): (el: HTMLElement, ctx: O.MarkdownPostProcessorContext) => void {
    throw notImplemented('MarkdownPreviewRenderer.createCodeBlockPostProcessor');
  }
}
