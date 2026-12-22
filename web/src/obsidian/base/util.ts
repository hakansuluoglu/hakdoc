import type * as O from 'obsidian';

/**
 * Vault-path normalisation (vault-format §2.4). It deliberately does not trim spaces, resolve `.` or
 * `..`, or change case.
 */
export function normalizePath(path: string): string {
  let result = path.replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
  if (result === '') result = '/';
  return result.replace(/[  ]/g, ' ').normalize('NFC');
}

export function debounce<T extends unknown[], V>(cb: (...args: [...T]) => V, timeout: number = 0, resetTimer: boolean = false): O.Debouncer<T, V> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let context: unknown;
  let lastArgs: [...T] | null = null;

  const fire = (): V => {
    const thisArg = context;
    const args = lastArgs as [...T];
    timer = null;
    context = undefined;
    lastArgs = null;
    return cb.apply(thisArg, args);
  };

  const debounced = function (this: unknown, ...args: [...T]) {
    // The most recent arguments always win; only the deadline depends on `resetTimer`.
    context = this;
    lastArgs = args;
    if (timer === null) {
      timer = setTimeout(fire, timeout);
    } else if (resetTimer) {
      clearTimeout(timer);
      timer = setTimeout(fire, timeout);
    }
    return debounced;
  } as O.Debouncer<T, V>;

  debounced.cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
      context = undefined;
      lastArgs = null;
    }
    return debounced;
  };

  debounced.run = () => {
    if (timer === null) return;
    clearTimeout(timer);
    return fire();
  };

  return debounced;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // Chunked: spreading a large buffer into one fromCharCode call overflows the argument limit.
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export function arrayBufferToHex(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += HEX[bytes[i]!];
  return hex;
}

export function hexToArrayBuffer(hex: string): ArrayBuffer {
  const bytes = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  return bytes.buffer;
}

export function getBlobArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}
