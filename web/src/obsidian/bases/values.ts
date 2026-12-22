// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export abstract class Value implements O.Value {
  static type: string = undefined as never;
  static equals(a: O.Value | null, b: O.Value | null): boolean {
    throw notImplemented('Value.equals');
  }
  static looseEquals(a: O.Value | null, b: O.Value | null): boolean {
    throw notImplemented('Value.looseEquals');
  }
  abstract toString(): string;
  abstract isTruthy(): boolean;
  equals(other: this): boolean {
    throw notImplemented('Value.equals');
  }
  looseEquals(other: O.Value): boolean {
    throw notImplemented('Value.looseEquals');
  }
  renderTo(el: HTMLElement, ctx: O.RenderContext): void {
    throw notImplemented('Value.renderTo');
  }
}

export abstract class NotNullValue extends Value implements O.NotNullValue {}

export class NullValue extends Value implements O.NullValue {
  toString(): string {
    throw notImplemented('NullValue.toString');
  }
  isTruthy(): boolean {
    throw notImplemented('NullValue.isTruthy');
  }
  static value: O.NullValue = undefined as never;
}

export abstract class PrimitiveValue<T> extends NotNullValue implements O.PrimitiveValue<T> {
  constructor(value: T) {
    super();
  }
  toString(): string {
    throw notImplemented('PrimitiveValue.toString');
  }
  isTruthy(): boolean {
    throw notImplemented('PrimitiveValue.isTruthy');
  }
}

export class BooleanValue extends PrimitiveValue<boolean> implements O.BooleanValue {
  static type: string = undefined as never;
}

export class NumberValue extends PrimitiveValue<number> implements O.NumberValue {
  static type: string = undefined as never;
}

export class StringValue extends PrimitiveValue<string> implements O.StringValue {
  static type: string = undefined as never;
}

export class DateValue extends NotNullValue implements O.DateValue {
  toString(): string {
    throw notImplemented('DateValue.toString');
  }
  dateOnly(): O.DateValue {
    throw notImplemented('DateValue.dateOnly');
  }
  relative(): string {
    throw notImplemented('DateValue.relative');
  }
  isTruthy(): boolean {
    throw notImplemented('DateValue.isTruthy');
  }
  static parseFromString(input: string): O.DateValue | null {
    throw notImplemented('DateValue.parseFromString');
  }
}

export class RelativeDateValue extends DateValue implements O.RelativeDateValue {}

export class DurationValue extends NotNullValue implements O.DurationValue {
  toString(): string {
    throw notImplemented('DurationValue.toString');
  }
  isTruthy(): boolean {
    throw notImplemented('DurationValue.isTruthy');
  }
  addToDate(value: O.DateValue, subtract?: boolean): O.DateValue {
    throw notImplemented('DurationValue.addToDate');
  }
  getMilliseconds(): number {
    throw notImplemented('DurationValue.getMilliseconds');
  }
  static parseFromString(input: string): O.DurationValue | null {
    throw notImplemented('DurationValue.parseFromString');
  }
  static fromMilliseconds(milliseconds: number): O.DurationValue {
    throw notImplemented('DurationValue.fromMilliseconds');
  }
}

export class FileValue extends NotNullValue implements O.FileValue {
  toString(): string {
    throw notImplemented('FileValue.toString');
  }
  isTruthy(): boolean {
    throw notImplemented('FileValue.isTruthy');
  }
}

export class HTMLValue extends StringValue implements O.HTMLValue {}

export class IconValue extends StringValue implements O.IconValue {}

export class ImageValue extends StringValue implements O.ImageValue {}

export class LinkValue extends StringValue implements O.LinkValue {
  static parseFromString(app: O.App, input: string, sourcePath: string): O.LinkValue | null {
    throw notImplemented('LinkValue.parseFromString');
  }
}

export class ListValue extends NotNullValue implements O.ListValue {
  static type: string = undefined as never;
  constructor(value: (unknown | O.Value)[]) {
    super();
  }
  toString(): string {
    throw notImplemented('ListValue.toString');
  }
  isTruthy(): boolean {
    throw notImplemented('ListValue.isTruthy');
  }
  includes(value: O.Value): boolean {
    throw notImplemented('ListValue.includes');
  }
  length(): number {
    throw notImplemented('ListValue.length');
  }
  get(index: number): O.Value {
    throw notImplemented('ListValue.get');
  }
  concat(other: O.ListValue): O.ListValue {
    throw notImplemented('ListValue.concat');
  }
}

export class ObjectValue extends NotNullValue implements O.ObjectValue {
  static type: string = undefined as never;
  toString(): string {
    throw notImplemented('ObjectValue.toString');
  }
  isTruthy(): boolean {
    throw notImplemented('ObjectValue.isTruthy');
  }
  isEmpty(): boolean {
    throw notImplemented('ObjectValue.isEmpty');
  }
  get(key: string): O.Value | null {
    throw notImplemented('ObjectValue.get');
  }
}

export class RegExpValue extends NotNullValue implements O.RegExpValue {
  toString(): string {
    throw notImplemented('RegExpValue.toString');
  }
  isTruthy(): boolean {
    throw notImplemented('RegExpValue.isTruthy');
  }
}

export class TagValue extends StringValue implements O.TagValue {
  constructor(value: string) {
    super(value);
  }
}

export class UrlValue extends StringValue implements O.UrlValue {}
