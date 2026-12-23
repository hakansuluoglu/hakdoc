import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component } from '../base/component';
import { HoverPopover, Popover, PopoverState } from './popover';
import { fakeApp, press } from './testing';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.empty();
});

const move = (el: Element): void => void el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
const state = (popover: HoverPopover): number => popover.state as unknown as number;

describe('PopoverState', () => {
  it('names the four states both ways, like a compiled enum', () => {
    const states = PopoverState as unknown as Record<string, unknown>;
    expect([states.Showing, states.Shown, states.Hiding, states.Hidden]).toEqual([0, 1, 2, 3]);
    expect(states[0]).toBe('Showing');
    expect(states[3]).toBe('Hidden');
  });
});

describe('HoverPopover', () => {
  it('waits out the delay, then shows .popover.hover-popover on body and loads', () => {
    const parent: O.HoverParent = { hoverPopover: null };
    const link = document.body.createEl('a');
    const popover = new HoverPopover(parent, link, 300);
    expect(popover).toBeInstanceOf(Component);
    expect(popover.hoverEl.className).toBe('popover hover-popover');
    expect(parent.hoverPopover).toBe(popover);
    expect(state(popover)).toBe(PopoverState.Showing as unknown as number);
    popover.hoverEl.createDiv({ text: 'preview' });
    const loaded = vi.fn();
    popover.addChild(Object.assign(new Component(), { onload: loaded }));
    vi.advanceTimersByTime(299);
    expect(popover.hoverEl.isConnected).toBe(false);
    expect(loaded).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(popover.hoverEl.parentElement).toBe(document.body);
    expect(state(popover)).toBe(PopoverState.Shown as unknown as number);
    expect(popover.hoverEl.style.left).not.toBe('');
    expect(popover.hoverEl.style.top).not.toBe('');
    expect(loaded).toHaveBeenCalledTimes(1);
  });

  it('no hover intent: leaving the target before the delay cancels it', () => {
    const parent: O.HoverParent = { hoverPopover: null };
    const link = document.body.createEl('a');
    const elsewhere = document.body.createDiv();
    const popover = new HoverPopover(parent, link, 300);
    move(elsewhere);
    vi.advanceTimersByTime(1000);
    expect(popover.hoverEl.isConnected).toBe(false);
    expect(state(popover)).toBe(PopoverState.Hidden as unknown as number);
    expect(parent.hoverPopover).toBeNull();
  });

  it('stays while the pointer is on the target or the popover; leaves after a grace period; unloads', () => {
    const parent: O.HoverParent = { hoverPopover: null };
    const link = document.body.createEl('a');
    const elsewhere = document.body.createDiv();
    const popover = new HoverPopover(parent, link, 0);
    const unloaded = vi.fn();
    popover.register(unloaded);
    vi.advanceTimersByTime(0);
    expect(state(popover)).toBe(PopoverState.Shown as unknown as number);

    // On the way from the link to the popover the pointer crosses other things.
    move(elsewhere);
    expect(state(popover)).toBe(PopoverState.Hiding as unknown as number);
    vi.advanceTimersByTime(100);
    move(popover.hoverEl);
    expect(state(popover)).toBe(PopoverState.Shown as unknown as number);
    vi.advanceTimersByTime(5000);
    expect(popover.hoverEl.isConnected).toBe(true);

    move(elsewhere);
    vi.advanceTimersByTime(1000);
    expect(popover.hoverEl.isConnected).toBe(false);
    expect(state(popover)).toBe(PopoverState.Hidden as unknown as number);
    expect(parent.hoverPopover).toBeNull();
    expect(unloaded).toHaveBeenCalledTimes(1);
    expect(popover._loaded).toBe(false);
  });

  it('a new popover for the same parent replaces the old one', () => {
    const parent: O.HoverParent = { hoverPopover: null };
    const first = new HoverPopover(parent, document.body.createEl('a'), 0);
    vi.advanceTimersByTime(0);
    const second = new HoverPopover(parent, document.body.createEl('a'), 0);
    expect(first.hoverEl.isConnected).toBe(false);
    expect(parent.hoverPopover).toBe(second);
  });

  it('a press outside or Escape dismisses; a press inside does not', () => {
    const parent: O.HoverParent = { hoverPopover: null };
    const link = document.body.createEl('a');
    let popover = new HoverPopover(parent, link, 0);
    vi.advanceTimersByTime(0);
    popover.hoverEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(popover.hoverEl.isConnected).toBe(true);
    link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(popover.hoverEl.isConnected).toBe(false);

    popover = new HoverPopover(parent, link, 0);
    vi.advanceTimersByTime(0);
    press('Escape');
    expect(popover.hoverEl.isConnected).toBe(false);
  });

  it('a popover opened from a link inside another keeps the outer one open, and goes with it', () => {
    const outerParent: O.HoverParent = { hoverPopover: null };
    const link = document.body.createEl('a');
    const outer = new HoverPopover(outerParent, link, 0);
    vi.advanceTimersByTime(0);
    const innerLink = outer.hoverEl.createEl('a');
    const innerParent: O.HoverParent = { hoverPopover: null };
    const inner = new HoverPopover(innerParent, innerLink, 0);
    vi.advanceTimersByTime(0);
    expect(inner.hoverEl.isConnected).toBe(true);

    move(inner.hoverEl);
    vi.advanceTimersByTime(5000);
    expect(outer.hoverEl.isConnected).toBe(true);
    inner.hoverEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(outer.hoverEl.isConnected).toBe(true);

    outer.hide();
    expect(inner.hoverEl.isConnected).toBe(false);
    expect(innerParent.hoverPopover).toBeNull();
  });

  it('a static position needs no target', () => {
    const parent: O.HoverParent = { hoverPopover: null };
    const popover = new HoverPopover(parent, null, 0, { x: 40, y: 50 });
    vi.advanceTimersByTime(0);
    expect(popover.hoverEl.isConnected).toBe(true);
    // Nothing to hover: it stays until the pointer has been on it and left, or a press elsewhere.
    move(document.body);
    vi.advanceTimersByTime(5000);
    expect(popover.hoverEl.isConnected).toBe(true);
    move(popover.hoverEl);
    move(document.body);
    vi.advanceTimersByTime(1000);
    expect(popover.hoverEl.isConnected).toBe(false);
  });

  it('subclasses get onShow and onHide; a target that left the document shows nothing', () => {
    const events: string[] = [];
    class Preview extends HoverPopover {
      onShow(): void {
        events.push('show');
      }
      onHide(): void {
        events.push('hide');
      }
    }
    const parent: O.HoverParent = { hoverPopover: null };
    const popover = new Preview(parent, document.body.createEl('a'), 0);
    vi.advanceTimersByTime(0);
    popover.hide();
    popover.hide();
    expect(events).toEqual(['show', 'hide']);

    const gone = document.body.createEl('a');
    const never = new Preview(parent, gone, 100);
    gone.remove();
    vi.advanceTimersByTime(100);
    expect(never.hoverEl.isConnected).toBe(false);
    expect(events).toEqual(['show', 'hide']);
  });
});

describe('Popover', () => {
  it('shows under an anchor, closes on Escape and on a press outside', () => {
    vi.useRealTimers();
    const fake = fakeApp();
    const anchor = document.body.createEl('button');
    const popover = new Popover(fake.app);
    const hidden = vi.fn();
    popover.onHide(hidden);
    popover.popoverEl.createDiv({ text: 'content' });
    popover.show(anchor);
    expect(popover.popoverEl.parentElement).toBe(document.body);
    expect(popover.popoverEl.className).toBe('popover');
    expect(popover.isOpen).toBe(true);
    anchor.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    popover.popoverEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(popover.isOpen).toBe(true);
    press('Escape');
    expect(popover.isOpen).toBe(false);
    popover.show({ left: 10, right: 20, top: 10, bottom: 20 });
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(popover.popoverEl.isConnected).toBe(false);
    expect(hidden).toHaveBeenCalledTimes(2);
    fake.stop();
  });
});
