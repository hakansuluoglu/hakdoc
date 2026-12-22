import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';

/**
 * The server has no login: it is reachable only from the owner's tailnet. The
 * remaining risk is a web page in the owner's browser making requests to it
 * (cross-site request forgery). Browsers label such requests, so we refuse any
 * request whose labels say it did not come from our own pages, and we require a
 * custom header on every state-changing call, which a cross-site page cannot
 * send without a CORS preflight that we never approve.
 */
export const CLIENT_HEADER = 'x-hakdoc-client';

export function isSameOriginRequest(req: Pick<IncomingMessage, 'headers'>): boolean {
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false;

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin !== 'null') {
    const host = req.headers['x-forwarded-host'] ?? req.headers.host;
    try {
      if (new URL(origin).host !== host) return false;
    } catch {
      return false;
    }
  } else if (origin === 'null') {
    return false;
  }
  return true;
}

export function apiGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isSameOriginRequest(req)) {
    res.status(403).json({ error: { code: 'EACCES', message: 'cross-site requests are not allowed' } });
    return;
  }
  const safeMethod = req.method === 'GET' || req.method === 'HEAD';
  if (!safeMethod && !req.headers[CLIENT_HEADER]) {
    res.status(403).json({ error: { code: 'EACCES', message: `missing ${CLIENT_HEADER} header` } });
    return;
  }
  next();
}

export function clientIdOf(req: Request): string | undefined {
  const value = req.headers[CLIENT_HEADER];
  return typeof value === 'string' && value.length <= 64 ? value : undefined;
}
