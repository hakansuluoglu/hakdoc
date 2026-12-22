// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { ValueComponent } from './base';
import { notImplemented } from '../../not-implemented';

export class ToggleComponent extends ValueComponent<boolean> implements O.ToggleComponent {
  toggleEl!: HTMLElement;
  constructor(containerEl: HTMLElement) {
    super();
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('ToggleComponent.setDisabled');
  }
  getValue(): boolean {
    throw notImplemented('ToggleComponent.getValue');
  }
  setValue(on: boolean): this {
    throw notImplemented('ToggleComponent.setValue');
  }
  setTooltip(tooltip: string, options?: O.TooltipOptions): this {
    throw notImplemented('ToggleComponent.setTooltip');
  }
  onClick(): void {
    throw notImplemented('ToggleComponent.onClick');
  }
  onChange(callback: (value: boolean) => any): this {
    throw notImplemented('ToggleComponent.onChange');
  }
}

export class DropdownComponent extends ValueComponent<string> implements O.DropdownComponent {
  selectEl!: HTMLSelectElement;
  constructor(containerEl: HTMLElement) {
    super();
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('DropdownComponent.setDisabled');
  }
  addOption(value: string, display: string): this {
    throw notImplemented('DropdownComponent.addOption');
  }
  addOptions(options: Record<string, string>): this {
    throw notImplemented('DropdownComponent.addOptions');
  }
  getValue(): string {
    throw notImplemented('DropdownComponent.getValue');
  }
  setValue(value: string): this {
    throw notImplemented('DropdownComponent.setValue');
  }
  onChange(callback: (value: string) => any): this {
    throw notImplemented('DropdownComponent.onChange');
  }
}

export class SliderComponent extends ValueComponent<number> implements O.SliderComponent {
  sliderEl!: HTMLInputElement;
  constructor(containerEl: HTMLElement) {
    super();
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('SliderComponent.setDisabled');
  }
  setInstant(instant: boolean): this {
    throw notImplemented('SliderComponent.setInstant');
  }
  setLimits(min: number | null, max: number | null, step: number | 'any'): this {
    throw notImplemented('SliderComponent.setLimits');
  }
  getValue(): number {
    throw notImplemented('SliderComponent.getValue');
  }
  setValue(value: number): this {
    throw notImplemented('SliderComponent.setValue');
  }
  getValuePretty(): string {
    throw notImplemented('SliderComponent.getValuePretty');
  }
  setDisplayFormat(format: (value: number) => string): this {
    throw notImplemented('SliderComponent.setDisplayFormat');
  }
  setDynamicTooltip(): this {
    throw notImplemented('SliderComponent.setDynamicTooltip');
  }
  onChange(callback: (value: number) => any): this {
    throw notImplemented('SliderComponent.onChange');
  }
}

export class ColorComponent extends ValueComponent<string> implements O.ColorComponent {
  constructor(containerEl: HTMLElement) {
    super();
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('ColorComponent.setDisabled');
  }
  getValue(): O.HexString {
    throw notImplemented('ColorComponent.getValue');
  }
  getValueRgb(): O.RGB {
    throw notImplemented('ColorComponent.getValueRgb');
  }
  getValueHsl(): O.HSL {
    throw notImplemented('ColorComponent.getValueHsl');
  }
  setValue(value: O.HexString): this {
    throw notImplemented('ColorComponent.setValue');
  }
  setValueRgb(rgb: O.RGB): this {
    throw notImplemented('ColorComponent.setValueRgb');
  }
  setValueHsl(hsl: O.HSL): this {
    throw notImplemented('ColorComponent.setValueHsl');
  }
  onChange(callback: (value: string) => any): this {
    throw notImplemented('ColorComponent.onChange');
  }
}

export class ProgressBarComponent extends ValueComponent<number> implements O.ProgressBarComponent {
  constructor(containerEl: HTMLElement) {
    super();
  }
  getValue(): number {
    throw notImplemented('ProgressBarComponent.getValue');
  }
  setValue(value: number): this {
    throw notImplemented('ProgressBarComponent.setValue');
  }
}

export class DisplayValueComponent implements O.DisplayValueComponent {
  valueEl!: HTMLElement;
  constructor(containerEl: HTMLElement) {}
  setValue(value: string | null): this {
    throw notImplemented('DisplayValueComponent.setValue');
  }
  setStatus(status: 'warning' | null): this {
    throw notImplemented('DisplayValueComponent.setStatus');
  }
}
