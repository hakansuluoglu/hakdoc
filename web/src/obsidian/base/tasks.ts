import type * as O from 'obsidian';

export class Tasks implements O.Tasks {
  private promises: Array<Promise<unknown>>;

  constructor() {
    this.promises = [];
  }

  add(callback: () => Promise<any>): void {
    this.addPromise(callback());
  }

  addPromise(promise: Promise<any>): void {
    this.promises.push(promise);
  }

  isEmpty(): boolean {
    return this.promises.length === 0;
  }

  promise(): Promise<any> {
    return Promise.all(this.promises);
  }
}
