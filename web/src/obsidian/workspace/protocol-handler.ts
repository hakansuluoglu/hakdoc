import type * as O from 'obsidian';
import { Events } from '../base/events';
import { Notice } from '../ui/notice';
import type * as I from './internal';
import { t } from './strings';

/** Shows a notice without letting a failure of the notice layer reach the caller. */
export function safeNotice(message: string): void {
  try {
    new Notice(message);
  } catch (error) {
    console.warn(message, error);
  }
}

/** `workspace.protocolHandler`: the `obsidian://` action table (plugin-loader §6.11, vault-format §5.7). */
export class ProtocolHandler extends Events implements I.ProtocolHandler {
  handlers: Map<string, O.ObsidianProtocolHandler>;

  constructor() {
    super();
    this.handlers = new Map();
  }

  register(action: string, handler: O.ObsidianProtocolHandler): void {
    if (this.handlers.has(action)) throw new Error(`Action "${action}" is already registered as a handler.`);
    this.handlers.set(action, handler);
  }

  unregister(action: string, handler: O.ObsidianProtocolHandler): void {
    if (this.handlers.get(action) === handler) this.handlers.delete(action);
  }

  dispatch(params: O.ObsidianProtocolData): void {
    const handler = this.handlers.get(params.action);
    if (!handler) {
      safeNotice(t('notice.unknown-action', { action: String(params.action) }));
      return;
    }
    try {
      const result = handler(params) as unknown;
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        (result as Promise<unknown>).catch((error) => console.error(error));
      }
    } catch (error) {
      console.error(error);
    }
  }
}

/**
 * Turns an `obsidian://…` URL (or the query of HakDoc's own URL) into the parameter object a handler
 * receives: `{ action, ...params }`, values percent-decoded, a key without `=` becomes `"true"`, the
 * fragment is exposed as `hash` (vault-format §5.7). Returns `null` when the text carries no action.
 */
export function parseProtocolUrl(url: string): O.ObsidianProtocolData | null {
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  let rest = url.trim();
  let action = '';
  const params: Record<string, string> = {};
  const scheme = /^obsidian:\/\//i.exec(rest);
  if (scheme) {
    rest = rest.slice(scheme[0].length);
    let hash: string | undefined;
    const hashAt = rest.indexOf('#');
    const queryAt = rest.indexOf('?');
    // A fragment only counts after the query: `file=a%23b` is already encoded, `#x` at the end is not.
    if (hashAt !== -1 && (queryAt === -1 || hashAt > queryAt)) {
      hash = decode(rest.slice(hashAt + 1));
      rest = rest.slice(0, hashAt);
    }
    const [head = '', query = ''] = queryAt === -1 ? [rest] : [rest.slice(0, queryAt), rest.slice(queryAt + 1)];
    if (head.startsWith('/')) {
      // `obsidian:///absolute/os/path`: shorthand for `open` with `path`.
      action = 'open';
      params.path = decode(head);
    } else if (/^vault\//i.test(head)) {
      // `obsidian://vault/<vault>/<file path>`: shorthand for `open`.
      const segments = head.split('/').slice(1).map(decode);
      action = 'open';
      params.vault = segments[0] ?? '';
      params.file = segments.slice(1).join('/');
    } else {
      action = decode(head.replace(/\/+$/, ''));
    }
    parseQuery(query, params, decode);
    if (hash !== undefined) params.hash = hash;
  } else {
    const queryAt = rest.indexOf('?');
    parseQuery(queryAt === -1 ? rest : rest.slice(queryAt + 1).replace(/#.*$/, ''), params, decode);
    action = params.action ?? '';
    delete params.action;
  }
  if (!action) return null;
  return { ...params, action };
}

function parseQuery(query: string, into: Record<string, string>, decode: (text: string) => string): void {
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq === -1) into[decode(part)] = 'true';
    else into[decode(part.slice(0, eq))] = decode(part.slice(eq + 1).replace(/\+/g, '%20'));
  }
}
