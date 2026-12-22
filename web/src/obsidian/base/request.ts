import type * as O from 'obsidian';
import type { ProxiedRequest } from '../../server/api';
import { getServerApi } from '../../server/instance';

/** What a status of 400 or more rejects with: an `Error` that also carries the response's status and headers. */
class RequestUrlError extends Error {
  status: number;
  headers: Record<string, string>;

  constructor(status: number, headers: Record<string, string>) {
    super(`Request failed, status ${status}`);
    this.status = status;
    this.headers = headers;
  }
}

function toParam(request: O.RequestUrlParam | string): O.RequestUrlParam {
  return typeof request === 'string' ? { url: request } : request;
}

function toProxiedBody(body: unknown): ProxiedRequest['body'] {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string' || body instanceof ArrayBuffer) return body;
  // Not in the typings, but plugins do hand over typed arrays.
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer as ArrayBuffer, body.byteOffset, body.byteLength);
  if (Object.prototype.toString.call(body) === '[object ArrayBuffer]') return body as ArrayBuffer;
  return String(body);
}

function toProxiedHeaders(param: O.RequestUrlParam): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  let any = false;
  for (const [name, value] of Object.entries(param.headers ?? {})) {
    if (value === undefined || value === null) continue;
    headers[name] = String(value);
    any = true;
  }
  if (param.contentType) {
    // `contentType` is the dedicated field, so it wins over a Content-Type given in `headers`
    // (the reference behaviour for that clash is unspecified).
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'content-type') delete headers[name];
    }
    headers['Content-Type'] = String(param.contentType);
    any = true;
  }
  return any ? headers : undefined;
}

async function send(param: O.RequestUrlParam): Promise<O.RequestUrlResponse> {
  let proxied;
  try {
    proxied = await getServerApi().request({
      url: String(param.url),
      method: param.method,
      headers: toProxiedHeaders(param),
      body: toProxiedBody(param.body),
    });
  } catch (error) {
    // The request never produced an upstream response (DNS, refused target, server offline). The
    // proxy's own HTTP status must not look like the target's, so it is not copied onto the error.
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`net::ERR_FAILED (${param.url}): ${reason}`, { cause: error });
  }

  const { status, headers, arrayBuffer } = proxied;
  // Only a nullish `throw` means "default to true"; any other falsy value (false, 0, '') disables it.
  if (status >= 400 && (param.throw ?? true)) throw new RequestUrlError(status, headers);

  return {
    status,
    headers,
    arrayBuffer,
    // Lazy on purpose: decoded on every access, and `json` throws at access time for a non-JSON body.
    get json(): unknown {
      return JSON.parse(new TextDecoder().decode(arrayBuffer));
    },
    get text(): string {
      return new TextDecoder().decode(arrayBuffer);
    },
  };
}

/** Like {@link requestUrl}, resolving to the response body as text. */
export async function request(request: O.RequestUrlParam | string): Promise<string> {
  return (await send(toParam(request))).text;
}

/**
 * HTTP request without cross-origin limits, made by the HakDoc server on the page's behalf.
 * The returned promise also has `arrayBuffer`, `json` and `text` accessors, each a promise of that field.
 */
export function requestUrl(request: O.RequestUrlParam | string): O.RequestUrlResponsePromise {
  const promise = send(toParam(request));
  // Derived promises are created on access, so an accessor nobody reads cannot become an unhandled rejection.
  Object.defineProperties(promise, {
    arrayBuffer: { configurable: true, get: () => promise.then((response) => response.arrayBuffer) },
    json: { configurable: true, get: () => promise.then((response) => response.json as unknown) },
    text: { configurable: true, get: () => promise.then((response) => response.text) },
  });
  return promise as O.RequestUrlResponsePromise;
}
