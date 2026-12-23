import type * as O from 'obsidian';
import { Component } from '../base/component';

/**
 * A component tied to an element of rendered Markdown. A reading view unloads it once
 * `containerEl` is no longer inside one of its sections (design/compat/markdown.md §5.2).
 */
export class MarkdownRenderChild extends Component implements O.MarkdownRenderChild {
  containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    super();
    this.containerEl = containerEl;
  }
}
