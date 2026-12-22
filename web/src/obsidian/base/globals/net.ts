// Global functions and values (globals-and-dom §9).
import { assign, type Realm } from './define';

interface AjaxOptions {
  method?: string;
  url: string;
  success?: (response: any, req: XMLHttpRequest) => unknown;
  error?: (error: any, req: XMLHttpRequest) => unknown;
  data?: unknown;
  headers?: Record<string, string>;
  withCredentials?: boolean;
  req?: XMLHttpRequest;
}

export function installGlobalFunctions(win: Realm): void {
  const doc = win.document;

  function ajax(options: AjaxOptions): void {
    const { method = 'GET', url, success, error, data, headers, withCredentials } = options;
    // Looked up at call time so the realm's current XMLHttpRequest is used.
    const req = new win.XMLHttpRequest();
    // Published before `open`, so the caller can abort or observe it.
    options.req = req;
    req.open(method, url, true);
    req.onload = () => {
      // responseType is never set: the response is a string, JSON is not parsed.
      if (req.status >= 200 && req.status < 400) success?.(req.response, req);
      else error?.(req.response, req);
    };
    req.onerror = (event) => {
      error?.(event, req);
    };
    if (headers) {
      for (const key of Object.keys(headers)) req.setRequestHeader(key, headers[key] as string);
    }
    req.withCredentials = withCredentials || false;
    if (!data) {
      req.send();
      return;
    }
    // A body implies credentials unless the caller said otherwise.
    if (withCredentials === undefined) req.withCredentials = true;
    if (typeof data === 'string') {
      req.send(data);
    } else if (data instanceof win.ArrayBuffer || Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
      req.setRequestHeader('Content-Type', 'application/octet-stream');
      req.send(data as ArrayBuffer);
    } else {
      req.setRequestHeader('Content-Type', 'application/json; charset=utf-8');
      req.send(JSON.stringify(data));
    }
  }

  function ajaxPromise(options: AjaxOptions): Promise<unknown> {
    return new Promise((resolve, reject) => {
      // Overwrites the caller's callbacks; a failure rejects with the XHR itself, not an Error.
      options.success = resolve;
      options.error = (_error, req) => reject(req);
      ajax(options);
    });
  }

  assign(win, 'ajax', ajax);
  assign(win, 'ajaxPromise', ajaxPromise);

  assign(win, 'ready', (fn: () => unknown): void => {
    if (doc.readyState !== 'loading') fn();
    else doc.addEventListener('DOMContentLoaded', () => fn());
  });

  assign(win, 'sleep', (ms: number): Promise<void> => new Promise((resolve) => win.setTimeout(() => resolve(), ms)));

  // The frame timestamp is not passed through.
  assign(win, 'nextFrame', (): Promise<void> => new Promise((resolve) => win.requestAnimationFrame(() => resolve())));

  // Plain writable data properties; HakDoc has no popouts, so nothing ever reassigns them.
  assign(win, 'activeWindow', win);
  assign(win, 'activeDocument', doc);
}
