// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class Tasks implements O.Tasks {
  add(callback: () => Promise<any>): void {
    throw notImplemented('Tasks.add');
  }
  addPromise(promise: Promise<any>): void {
    throw notImplemented('Tasks.addPromise');
  }
  isEmpty(): boolean {
    throw notImplemented('Tasks.isEmpty');
  }
  promise(): Promise<any> {
    throw notImplemented('Tasks.promise');
  }
}
