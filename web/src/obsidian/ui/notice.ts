// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class Notice implements O.Notice {
  noticeEl!: HTMLElement;
  containerEl!: HTMLElement;
  messageEl!: HTMLElement;
  constructor(message: string | DocumentFragment, duration?: number) {}
  setMessage(message: string | DocumentFragment): this {
    throw notImplemented('Notice.setMessage');
  }
  hide(): void {
    throw notImplemented('Notice.hide');
  }
}
