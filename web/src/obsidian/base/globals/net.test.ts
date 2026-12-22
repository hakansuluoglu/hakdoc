// Vectors from design/compat/globals-and-dom.md §15 ("Globals") and the ajax contract of §9.
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Records what `ajax` does with the request; the test then completes it by hand. */
class FakeXhr {
  static last: FakeXhr;
  log: unknown[][] = [];
  headers: Array<[string, string]> = [];
  body: unknown = undefined;
  sent = false;
  withCredentials = false;
  status = 0;
  response: unknown = '';
  responseType = '';
  onload: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor() {
    FakeXhr.last = this;
  }
  open(...args: unknown[]): void {
    this.log.push(['open', ...args]);
  }
  setRequestHeader(name: string, value: string): void {
    this.headers.push([name, value]);
  }
  send(body?: unknown): void {
    this.sent = true;
    this.body = body;
    this.log.push(['send']);
  }
  respond(status: number, response: string): void {
    this.status = status;
    this.response = response;
    this.onload?.();
  }
  fail(): unknown {
    const event = { type: 'error' };
    this.onerror?.(event);
    return event;
  }
}

function useFakeXhr(): void {
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ajax', () => {
  it('defaults to an asynchronous GET and publishes the request before open', () => {
    useFakeXhr();
    const options: AjaxOptions = { url: '/thing' };
    let reqAtOpen: unknown;
    const open = FakeXhr.prototype.open;
    FakeXhr.prototype.open = function (this: FakeXhr, ...args: unknown[]) {
      reqAtOpen = options.req;
      open.apply(this, args);
    };
    try {
      expect(ajax(options)).toBeUndefined();
    } finally {
      FakeXhr.prototype.open = open;
    }
    const xhr = FakeXhr.last;
    expect(reqAtOpen).toBe(xhr);
    expect(options.req).toBe(xhr);
    expect(xhr.log).toEqual([['open', 'GET', '/thing', true], ['send']]);
    expect(xhr.body).toBeUndefined();
    expect(xhr.headers).toEqual([]);
    expect(xhr.withCredentials).toBe(false);
    expect(xhr.responseType).toBe('');
  });

  it('sends an object as JSON after the caller\'s headers and turns credentials on', () => {
    useFakeXhr();
    ajax({ url: '/u', method: 'POST', data: { a: 1 }, headers: { 'X-A': 'b' } });
    const xhr = FakeXhr.last;
    expect(xhr.log[0]).toEqual(['open', 'POST', '/u', true]);
    expect(xhr.headers).toEqual([['X-A', 'b'], ['Content-Type', 'application/json; charset=utf-8']]);
    expect(xhr.body).toBe('{"a":1}');
    expect(xhr.withCredentials).toBe(true);
  });

  it('sends a string verbatim without a Content-Type and honours withCredentials: false', () => {
    useFakeXhr();
    ajax({ url: '/u', method: 'POST', data: 'raw', withCredentials: false });
    const xhr = FakeXhr.last;
    expect(xhr.headers).toEqual([]);
    expect(xhr.body).toBe('raw');
    expect(xhr.withCredentials).toBe(false);
  });

  it('treats an empty string as "no body"', () => {
    useFakeXhr();
    ajax({ url: '/u', method: 'POST', data: '' });
    const xhr = FakeXhr.last;
    expect(xhr.sent).toBe(true);
    expect(xhr.body).toBeUndefined();
    expect(xhr.headers).toEqual([]);
    expect(xhr.withCredentials).toBe(false);
  });

  it('sends an ArrayBuffer as application/octet-stream', () => {
    useFakeXhr();
    const data = new Uint8Array([1, 2, 3]).buffer;
    ajax({ url: '/u', method: 'POST', data });
    const xhr = FakeXhr.last;
    expect(xhr.headers).toEqual([['Content-Type', 'application/octet-stream']]);
    expect(xhr.body).toBe(data);
    expect(xhr.withCredentials).toBe(true);
  });

  it('keeps an explicit withCredentials: true without a body', () => {
    useFakeXhr();
    ajax({ url: '/u', withCredentials: true });
    expect(FakeXhr.last.withCredentials).toBe(true);
  });

  it('calls success(response, xhr) for 200-399 and error(response, xhr) otherwise', () => {
    useFakeXhr();
    const success = vi.fn();
    const error = vi.fn();
    for (const status of [200, 204, 304, 399]) {
      ajax({ url: '/u', success, error });
      FakeXhr.last.respond(status, 'body');
      expect(success).toHaveBeenLastCalledWith('body', FakeXhr.last);
    }
    expect(success).toHaveBeenCalledTimes(4);
    expect(error).not.toHaveBeenCalled();
    for (const status of [199, 400, 404, 500]) {
      ajax({ url: '/u', success, error });
      FakeXhr.last.respond(status, 'nope');
      expect(error).toHaveBeenLastCalledWith('nope', FakeXhr.last);
    }
    expect(error).toHaveBeenCalledTimes(4);
    expect(success).toHaveBeenCalledTimes(4);
  });

  it('calls error(progressEvent, xhr) on a network failure and tolerates missing callbacks', () => {
    useFakeXhr();
    const error = vi.fn();
    ajax({ url: '/u', error });
    const event = FakeXhr.last.fail();
    expect(error).toHaveBeenCalledWith(event, FakeXhr.last);
    ajax({ url: '/u' });
    expect(() => FakeXhr.last.respond(200, 'x')).not.toThrow();
    expect(() => FakeXhr.last.fail()).not.toThrow();
  });
});

describe('ajaxPromise', () => {
  it('resolves with the response string (JSON is not parsed) and overwrites the callbacks', async () => {
    useFakeXhr();
    const success = vi.fn();
    const options: AjaxOptions = { url: '/data.json', success };
    const promise = ajaxPromise(options);
    expect(options.success).not.toBe(success);
    FakeXhr.last.respond(200, '{"a":1}');
    await expect(promise).resolves.toBe('{"a":1}');
    expect(success).not.toHaveBeenCalled();
  });

  it('rejects with the XMLHttpRequest itself', async () => {
    useFakeXhr();
    const failed = ajaxPromise({ url: '/down' });
    const xhr = FakeXhr.last;
    xhr.fail();
    await expect(failed).rejects.toBe(xhr);
    expect(xhr.status).toBe(0);

    const notFound = ajaxPromise({ url: '/missing' });
    const xhr404 = FakeXhr.last;
    xhr404.respond(404, 'gone');
    await expect(notFound).rejects.toBe(xhr404);
  });
});

describe('ready, sleep, nextFrame', () => {
  it('ready calls the function synchronously once the document has loaded', () => {
    const fn = vi.fn();
    expect(document.readyState).not.toBe('loading');
    expect(ready(fn)).toBeUndefined();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('sleep resolves with undefined after the delay', async () => {
    vi.useFakeTimers();
    let value: unknown = 'pending';
    void sleep(30).then((v) => (value = v));
    await vi.advanceTimersByTimeAsync(29);
    expect(value).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(value).toBeUndefined();
    expect(window.sleep).toBe(sleep);
  });

  it('nextFrame resolves with undefined on the next animation frame', async () => {
    await expect(nextFrame()).resolves.toBeUndefined();
    expect(window.nextFrame).toBe(nextFrame);
  });
});

describe('activeWindow / activeDocument', () => {
  it('start as this window and document', () => {
    expect(activeWindow).toBe(window);
    expect(activeDocument).toBe(document);
  });

  it('are plain writable data properties', () => {
    for (const name of ['activeWindow', 'activeDocument']) {
      const d = Object.getOwnPropertyDescriptor(window, name);
      expect(d, name).toMatchObject({ writable: true, enumerable: true, configurable: true });
      expect(d && 'value' in d, name).toBe(true);
    }
    const original = window.activeDocument;
    const other = document.implementation.createHTMLDocument('other');
    window.activeDocument = other;
    expect(activeDocument).toBe(other);
    window.activeDocument = original;
  });
});
