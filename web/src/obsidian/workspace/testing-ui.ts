// Stand-ins for ui/'s `Menu` and `Notice`, which are still skeletons that throw in this branch.
// Tests swap them in with `vi.mock('../ui/menu', …)`; the Playwright spec aliases them at bundle time.
// This file must not import anything from workspace/.

export interface FakeMenuEntry {
  title: string;
  icon: string | null;
  section: string;
  checked: boolean | null;
  disabled: boolean;
  callback: ((evt: MouseEvent | KeyboardEvent) => unknown) | null;
}

export class FakeMenuItem {
  entry: FakeMenuEntry;

  constructor() {
    this.entry = { title: '', icon: null, section: '', checked: null, disabled: false, callback: null };
  }

  setTitle(title: string | DocumentFragment): this {
    this.entry.title = typeof title === 'string' ? title : (title.textContent ?? '');
    return this;
  }

  setIcon(icon: string | null): this {
    this.entry.icon = icon;
    return this;
  }

  setChecked(checked: boolean | null): this {
    this.entry.checked = checked;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.entry.disabled = disabled;
    return this;
  }

  setWarning(_isWarning: boolean): this {
    return this;
  }

  setIsLabel(_isLabel: boolean): this {
    return this;
  }

  setSection(section: string): this {
    this.entry.section = section;
    return this;
  }

  onClick(callback: (evt: MouseEvent | KeyboardEvent) => unknown): this {
    this.entry.callback = callback;
    return this;
  }
}

/** Records its items; when shown it renders a plain list so a browser test can click an entry. */
export class FakeMenu {
  static shown: FakeMenu[] = [];
  items: FakeMenuEntry[];
  el: HTMLElement | null;

  constructor() {
    this.items = [];
    this.el = null;
  }

  static last(): FakeMenu | undefined {
    return FakeMenu.shown[FakeMenu.shown.length - 1];
  }

  addItem(cb: (item: FakeMenuItem) => unknown): this {
    const item = new FakeMenuItem();
    cb(item);
    this.items.push(item.entry);
    return this;
  }

  addSeparator(): this {
    return this;
  }

  addSections(_sections: string[]): this {
    return this;
  }

  setNoIcon(): this {
    return this;
  }

  setUseNativeMenu(_useNativeMenu: boolean): this {
    return this;
  }

  setParentElement(_el: HTMLElement): this {
    return this;
  }

  showAtMouseEvent(_evt: MouseEvent): this {
    return this.show();
  }

  showAtPosition(_position: unknown, _doc?: Document): this {
    return this.show();
  }

  private show(): this {
    FakeMenu.shown.push(this);
    if (typeof document === 'undefined') return this;
    const el = document.createElement('div');
    el.className = 'menu';
    for (const entry of this.items) {
      const itemEl = document.createElement('div');
      itemEl.className = 'menu-item';
      itemEl.textContent = entry.title;
      itemEl.addEventListener('click', (evt) => {
        this.hide();
        entry.callback?.(evt);
      });
      el.appendChild(itemEl);
    }
    document.body.appendChild(el);
    this.el = el;
    return this;
  }

  hide(): this {
    this.el?.remove();
    this.el = null;
    return this;
  }

  close(): void {
    this.hide();
  }

  onHide(_callback: () => unknown): void {}

  /** Runs the entry with this title, as a click would. */
  click(title: string): void {
    const entry = this.items.find((item) => item.title === title);
    if (!entry) throw new Error(`menu has no item "${title}"; it has: ${this.items.map((item) => item.title).join(', ')}`);
    this.hide();
    entry.callback?.(new MouseEvent('click'));
  }
}

export class FakeNotice {
  static messages: string[] = [];
  message: string;

  constructor(message: string | DocumentFragment) {
    this.message = typeof message === 'string' ? message : (message.textContent ?? '');
    FakeNotice.messages.push(this.message);
  }

  setMessage(message: string): this {
    this.message = message;
    return this;
  }

  hide(): void {}
}
