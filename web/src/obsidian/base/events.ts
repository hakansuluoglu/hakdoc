// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class Events implements O.Events {
  on(name: string, callback: (...data: unknown[]) => unknown, ctx?: any): O.EventRef {
    throw notImplemented('Events.on');
  }
  off(name: string, callback: (...data: unknown[]) => unknown): void {
    throw notImplemented('Events.off');
  }
  offref(ref: O.EventRef): void {
    throw notImplemented('Events.offref');
  }
  trigger(name: string, ...data: unknown[]): void {
    throw notImplemented('Events.trigger');
  }
  tryTrigger(evt: O.EventRef, args: unknown[]): void {
    throw notImplemented('Events.tryTrigger');
  }
}
