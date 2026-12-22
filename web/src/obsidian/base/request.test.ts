import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ProxiedRequest, type ProxiedResponse, type ServerApi } from '../../server/api';
import { setServerApi } from '../../server/instance';
import { request, requestUrl } from './request';

function bytes(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

/** Installs a stand-in ServerApi whose proxy answers with `response` and records what it was asked. */
function stubProxy(response: Partial<ProxiedResponse> | Error): { calls: ProxiedRequest[] } {
  const calls: ProxiedRequest[] = [];
  const api = {
    request: vi.fn(async (req: ProxiedRequest): Promise<ProxiedResponse> => {
      calls.push(req);
      if (response instanceof Error) throw response;
      return { status: 200, headers: {}, arrayBuffer: bytes(''), ...response };
    }),
  };
  setServerApi(api as unknown as ServerApi);
  return { calls };
}

afterEach(() => setServerApi(null));

describe('requestUrl', () => {
  it('resolves to status, headers, arrayBuffer and lazy json/text', async () => {
    const body = bytes('{"a":1,"ş":"ğ"}');
    stubProxy({ status: 201, headers: { 'content-type': 'application/json' }, arrayBuffer: body });
    const response = await requestUrl({ url: 'https://example.com/x' });
    expect(response.status).toBe(201);
    expect(response.headers).toEqual({ 'content-type': 'application/json' });
    expect(response.arrayBuffer).toBe(body);
    expect(response.text).toBe('{"a":1,"ş":"ğ"}');
    expect(response.json).toEqual({ a: 1, ş: 'ğ' });
    // Decoded on each access: two reads give equal but distinct objects.
    expect(response.json).not.toBe(response.json);
    expect(typeof Object.getOwnPropertyDescriptor(response, 'json')?.get).toBe('function');
    expect(typeof Object.getOwnPropertyDescriptor(response, 'text')?.get).toBe('function');
  });

  it('throws from the json getter only when it is read', async () => {
    stubProxy({ arrayBuffer: bytes('<html>') });
    const response = await requestUrl('https://example.com');
    expect(response.text).toBe('<html>');
    expect(() => response.json).toThrow(SyntaxError);
  });

  it('accepts a bare URL string', async () => {
    const { calls } = stubProxy({});
    await requestUrl('https://example.com/a?b=c');
    expect(calls).toEqual([{ url: 'https://example.com/a?b=c', method: undefined, headers: undefined, body: undefined }]);
  });

  it('puts own, non-enumerable arrayBuffer/json/text promise accessors on the returned promise', async () => {
    const body = bytes('{"ok":true}');
    stubProxy({ arrayBuffer: body });
    const promise = requestUrl({ url: 'https://example.com' });
    expect(promise).toBeInstanceOf(Promise);
    for (const key of ['arrayBuffer', 'json', 'text'] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(promise, key);
      expect(typeof descriptor?.get, key).toBe('function');
      expect(descriptor?.enumerable, key).toBe(false);
      expect(promise[key], key).toBeInstanceOf(Promise);
    }
    expect(Object.keys(promise)).toEqual([]);
    expect(await promise.arrayBuffer).toBe(body);
    expect(await promise.json).toEqual({ ok: true });
    expect(await promise.text).toBe('{"ok":true}');
  });

  it('passes method, headers and body through, and maps contentType to a Content-Type header', async () => {
    const { calls } = stubProxy({});
    const binary = new Uint8Array([1, 2, 3]).buffer;
    await requestUrl({
      url: 'https://example.com',
      method: 'POST',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer t', 'content-type': 'text/plain' },
      body: '{"a":1}',
    });
    await requestUrl({ url: 'https://example.com', method: 'PUT', body: binary });
    expect(calls[0]).toEqual({
      url: 'https://example.com',
      method: 'POST',
      headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: '{"a":1}',
    });
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[1]?.body).toBe(binary);
    expect(calls[1]?.headers).toBeUndefined();
  });

  it('hands a typed-array body over as the bytes it views', async () => {
    const { calls } = stubProxy({});
    const view = new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4);
    await requestUrl({ url: 'https://example.com', method: 'POST', body: view as unknown as ArrayBuffer });
    expect(Array.from(calls[0]?.body as Uint8Array)).toEqual([1, 2, 3]);
  });

  it('rejects a status of 400 or more with an Error carrying status and headers', async () => {
    stubProxy({ status: 404, headers: { 'x-a': 'b' }, arrayBuffer: bytes('nope') });
    const error = await requestUrl({ url: 'https://example.com' }).then(
      () => null,
      (e: unknown) => e as Error & { status: number; headers: Record<string, string> },
    );
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe('Request failed, status 404');
    expect(error?.status).toBe(404);
    expect(error?.headers).toEqual({ 'x-a': 'b' });
  });

  it('does not reject below 400', async () => {
    stubProxy({ status: 399 });
    expect((await requestUrl({ url: 'https://example.com' })).status).toBe(399);
  });

  it.each([
    ['undefined', undefined, true],
    ['null', null, true],
    ['true', true, true],
    ['false', false, false],
    ['0', 0, false],
    ["''", '', false],
  ])('treats throw: %s as %s only when nullish defaults to true', async (_label, flag, rejects) => {
    stubProxy({ status: 500, arrayBuffer: bytes('boom') });
    const promise = requestUrl({ url: 'https://example.com', throw: flag as boolean | undefined });
    if (rejects) {
      await expect(promise).rejects.toThrow('Request failed, status 500');
    } else {
      const response = await promise;
      expect(response.status).toBe(500);
      expect(response.text).toBe('boom');
    }
  });

  it('rejects when the proxy itself fails, even with throw: false, without borrowing its HTTP status', async () => {
    stubProxy(new ApiError('EUPSTREAM', 'getaddrinfo ENOTFOUND nowhere.invalid', 502));
    const error = await requestUrl({ url: 'https://nowhere.invalid', throw: false }).then(
      () => null,
      (e: unknown) => e as Error & { status?: number },
    );
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toContain('net::ERR_FAILED');
    expect(error?.message).toContain('ENOTFOUND');
    expect(error?.status).toBeUndefined();
    expect(error?.cause).toBeInstanceOf(ApiError);
  });

  it('leaves no unhandled rejection behind when the accessors are never read', async () => {
    stubProxy({ status: 500 });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      await requestUrl({ url: 'https://example.com' }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('requestUrl — contract details (design/compat/globals-and-dom.md section 11)', () => {
  it('rejects with an instance of an Error subclass, not a bare Error or a plain object', async () => {
    stubProxy({ status: 418, headers: { 'retry-after': '1' } });
    const error = await requestUrl('https://example.com').then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(Object.getPrototypeOf(error)).not.toBe(Error.prototype);
    expect(Object.getPrototypeOf(Object.getPrototypeOf(error))).toBe(Error.prototype);
    expect(Object.prototype.hasOwnProperty.call(error, 'status')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(error, 'headers')).toBe(true);
    expect(typeof (error as Error).stack).toBe('string');
  });

  it('rejects at exactly 400 and for every class of error status, with the status in the message', async () => {
    for (const status of [400, 401, 404, 429, 499, 500, 503, 599]) {
      stubProxy({ status });
      await expect(requestUrl('https://example.com'), String(status)).rejects.toMatchObject({
        message: `Request failed, status ${status}`,
        status,
      });
    }
    for (const status of [200, 204, 301, 304, 399]) {
      stubProxy({ status });
      expect((await requestUrl('https://example.com')).status).toBe(status);
    }
  });

  it('decodes text and json from the arrayBuffer anew on every access', async () => {
    const buffer = bytes('{"n":1}');
    stubProxy({ arrayBuffer: buffer });
    const response = await requestUrl('https://example.com');
    expect(response.text).toBe('{"n":1}');
    // Proof of laziness: the getters see a change made to the buffer after the response was built.
    new Uint8Array(buffer)[5] = '2'.charCodeAt(0);
    expect(response.text).toBe('{"n":2}');
    expect(response.json).toEqual({ n: 2 });
  });

  it('decodes as UTF-8 whatever the response says about its charset', async () => {
    const latin1 = new Uint8Array([0x67, 0xfc, 0x6e]).buffer; // "gün" in ISO-8859-9, invalid as UTF-8
    stubProxy({ headers: { 'content-type': 'text/plain; charset=iso-8859-9' }, arrayBuffer: latin1 });
    expect((await requestUrl('https://example.com')).text).toBe('g\uFFFDn');
  });

  it('the promise accessors reject like the promise itself, and json rejects for a body that is not JSON', async () => {
    stubProxy({ status: 500, arrayBuffer: bytes('boom') });
    const failing = requestUrl('https://example.com');
    await expect(failing.text).rejects.toMatchObject({ status: 500 });
    await expect(failing.json).rejects.toMatchObject({ status: 500 });
    await expect(failing.arrayBuffer).rejects.toMatchObject({ status: 500 });
    await expect(failing).rejects.toMatchObject({ status: 500 });

    stubProxy({ arrayBuffer: bytes('<html>') });
    const html = requestUrl('https://example.com');
    await expect(html.json).rejects.toBeInstanceOf(SyntaxError);
    expect(await html.text).toBe('<html>');
    // The response itself still resolves; only reading `json` throws.
    expect((await html).status).toBe(200);
  });

  it('with throw: false the accessors of an error response resolve', async () => {
    stubProxy({ status: 404, arrayBuffer: bytes('{"error":"nope"}') });
    const promise = requestUrl({ url: 'https://example.com', throw: false });
    expect(await promise.json).toEqual({ error: 'nope' });
    expect(await promise.text).toBe('{"error":"nope"}');
    expect((await promise).status).toBe(404);
  });

  it('never throws synchronously: a broken argument is a rejection', async () => {
    stubProxy({});
    let promise: Promise<unknown> | undefined;
    expect(() => {
      promise = requestUrl(undefined as unknown as string);
    }).not.toThrow();
    await expect(promise).rejects.toBeInstanceOf(Error);
  });

  it('sends headers as given when no contentType is set, and an empty body is still a body', async () => {
    const { calls } = stubProxy({});
    await requestUrl({ url: 'https://example.com', method: 'POST', headers: { 'content-type': 'text/csv', 'X-Api-Key': 'k' }, body: '' });
    expect(calls[0]).toEqual({
      url: 'https://example.com',
      method: 'POST',
      headers: { 'content-type': 'text/csv', 'X-Api-Key': 'k' },
      body: '',
    });
  });
});

describe('request', () => {
  it('rejects with the same error shape as requestUrl, also for a bare URL', async () => {
    stubProxy({ status: 502, headers: { via: 'proxy' } });
    const error = await request('https://example.com').then(
      () => null,
      (e: unknown) => e as Error & { status: number; headers: Record<string, string> },
    );
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe('Request failed, status 502');
    expect(error?.status).toBe(502);
    expect(error?.headers).toEqual({ via: 'proxy' });
  });

  it.each([
    ['null', null, true],
    ['0', 0, false],
    ["''", '', false],
  ])('applies the nullish throw rule: throw: %s', async (_label, flag, rejects) => {
    stubProxy({ status: 500, arrayBuffer: bytes('boom') });
    const promise = request({ url: 'https://example.com', throw: flag as unknown as boolean });
    if (rejects) await expect(promise).rejects.toMatchObject({ status: 500 });
    else expect(await promise).toBe('boom');
  });

  it('resolves to the body text, for a param object and for a string', async () => {
    stubProxy({ arrayBuffer: bytes('merhaba dünya') });
    expect(await request({ url: 'https://example.com' })).toBe('merhaba dünya');
    expect(await request('https://example.com')).toBe('merhaba dünya');
  });

  it('shares the throw rule', async () => {
    stubProxy({ status: 403, arrayBuffer: bytes('forbidden') });
    await expect(request('https://example.com')).rejects.toMatchObject({ status: 403 });
    expect(await request({ url: 'https://example.com', throw: false })).toBe('forbidden');
  });
});
