// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class Component implements O.Component {
  load(): void {
    throw notImplemented('Component.load');
  }
  onload(): void {
    throw notImplemented('Component.onload');
  }
  unload(): void {
    throw notImplemented('Component.unload');
  }
  onunload(): void {
    throw notImplemented('Component.onunload');
  }
  addChild<T extends O.Component>(component: T): T {
    throw notImplemented('Component.addChild');
  }
  removeChild<T extends O.Component>(component: T): T {
    throw notImplemented('Component.removeChild');
  }
  register(cb: () => any): void {
    throw notImplemented('Component.register');
  }
  registerEvent(eventRef: O.EventRef): void {
    throw notImplemented('Component.registerEvent');
  }
  registerDomEvent<K extends keyof WindowEventMap>(el: Window, type: K, callback: (this: HTMLElement, ev: WindowEventMap[K]) => any, options?: boolean | AddEventListenerOptions): void;
  registerDomEvent<K extends keyof DocumentEventMap>(el: Document, type: K, callback: (this: HTMLElement, ev: DocumentEventMap[K]) => any, options?: boolean | AddEventListenerOptions): void;
  registerDomEvent<K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, callback: (this: HTMLElement, ev: HTMLElementEventMap[K]) => any, options?: boolean | AddEventListenerOptions): void;
  registerDomEvent(...args: any[]): any {
    throw notImplemented('Component.registerDomEvent');
  }
  registerInterval(id: number): number {
    throw notImplemented('Component.registerInterval');
  }
}
