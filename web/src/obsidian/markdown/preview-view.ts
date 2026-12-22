// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { MarkdownRenderer } from './renderer';
import { notImplemented } from '../not-implemented';

export class MarkdownPreviewView extends MarkdownRenderer implements O.MarkdownPreviewView {
  declare containerEl: HTMLElement;
  get file(): O.TFile {
    throw notImplemented('MarkdownPreviewView.file');
  }
  get(): string {
    throw notImplemented('MarkdownPreviewView.get');
  }
  set(data: string, clear: boolean): void {
    throw notImplemented('MarkdownPreviewView.set');
  }
  clear(): void {
    throw notImplemented('MarkdownPreviewView.clear');
  }
  rerender(full?: boolean): void {
    throw notImplemented('MarkdownPreviewView.rerender');
  }
  getScroll(): number {
    throw notImplemented('MarkdownPreviewView.getScroll');
  }
  applyScroll(scroll: number): void {
    throw notImplemented('MarkdownPreviewView.applyScroll');
  }
}
