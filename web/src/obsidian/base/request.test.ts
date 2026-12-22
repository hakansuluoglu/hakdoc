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

describe('request', () => {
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
