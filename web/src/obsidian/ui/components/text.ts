// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { BaseComponent, ValueComponent } from './base';
import { notImplemented } from '../../not-implemented';

export class AbstractTextComponent<T extends HTMLInputElement | HTMLTextAreaElement> extends ValueComponent<string> implements O.AbstractTextComponent<T> {
  inputEl!: T;
  constructor(inputEl: T) {
    super();
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('AbstractTextComponent.setDisabled');
  }
  getValue(): string {
    throw notImplemented('AbstractTextComponent.getValue');
  }
  setValue(value: string): this {
    throw notImplemented('AbstractTextComponent.setValue');
  }
  setPlaceholder(placeholder: string): this {
    throw notImplemented('AbstractTextComponent.setPlaceholder');
  }
  onChanged(): void {
    throw notImplemented('AbstractTextComponent.onChanged');
  }
  onChange(callback: (value: string) => any): this {
    throw notImplemented('AbstractTextComponent.onChange');
  }
}

export class TextComponent extends AbstractTextComponent<HTMLInputElement> implements O.TextComponent {
  constructor(containerEl: HTMLElement) {
    super(undefined as never);
  }
}

export class TextAreaComponent extends AbstractTextComponent<HTMLTextAreaElement> implements O.TextAreaComponent {
  constructor(containerEl: HTMLElement) {
    super(undefined as never);
  }
}

export class SearchComponent extends AbstractTextComponent<HTMLInputElement> implements O.SearchComponent {
  clearButtonEl!: HTMLElement;
  constructor(containerEl: HTMLElement) {
    super(undefined as never);
  }
  onChanged(): void {
    throw notImplemented('SearchComponent.onChanged');
  }
}

export class MomentFormatComponent extends TextComponent implements O.MomentFormatComponent {
  sampleEl!: HTMLElement;
  setDefaultFormat(defaultFormat: string): this {
    throw notImplemented('MomentFormatComponent.setDefaultFormat');
  }
  setSampleEl(sampleEl: HTMLElement): this {
    throw notImplemented('MomentFormatComponent.setSampleEl');
  }
  setValue(value: string): this {
    throw notImplemented('MomentFormatComponent.setValue');
  }
  onChanged(): void {
    throw notImplemented('MomentFormatComponent.onChanged');
  }
  updateSample(): void {
    throw notImplemented('MomentFormatComponent.updateSample');
  }
}

export class SecretComponent extends BaseComponent implements O.SecretComponent {
  constructor(app: O.App, containerEl: HTMLElement) {
    super();
  }
  setValue(value: string): this {
    throw notImplemented('SecretComponent.setValue');
  }
  onChange(cb: (value: string | null) => unknown): this {
    throw notImplemented('SecretComponent.onChange');
  }
}
