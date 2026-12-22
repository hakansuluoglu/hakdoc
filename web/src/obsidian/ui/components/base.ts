// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../../not-implemented';

export abstract class BaseComponent implements O.BaseComponent {
  disabled!: boolean;
  then(cb: (component: this) => any): this {
    throw notImplemented('BaseComponent.then');
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('BaseComponent.setDisabled');
  }
}

export abstract class ValueComponent<T> extends BaseComponent implements O.ValueComponent<T> {
  registerOptionListener(listeners: Record<string, (value?: T) => T>, key: string): this {
    throw notImplemented('ValueComponent.registerOptionListener');
  }
  abstract getValue(): T;
  abstract setValue(value: T): this;
}
