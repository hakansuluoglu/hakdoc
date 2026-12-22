// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Component } from '../base/component';

export class HoverPopover extends Component implements O.HoverPopover {
  hoverEl!: HTMLElement;
  state!: O.PopoverState;
  constructor(parent: O.HoverParent, targetEl: HTMLElement | null, waitTime?: number, staticPos?: O.Point | null) {
    super();
  }
}

export const PopoverState = {} as typeof O.PopoverState;
export type PopoverState = O.PopoverState;
