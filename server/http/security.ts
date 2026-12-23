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

/**
 * DNS rebinding: a hostile page can point its own domain at 127.0.0.1 or a tailnet address, and its
 * requests are then "same-origin" under that foreign name. So only names this server is meant to be
 * reached by are served: loopback, bare IP addresses, tailnet names, and whatever the owner lists.
 */
export function isAllowedHost(hostHeader: string | undefined, extraHosts: readonly string[] = []): boolean {
  if (!hostHeader) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith('[')) return true;
  if (hostname.endsWith('.ts.net')) return true;
  // A single-label name is a machine on the local network or tailnet (MagicDNS short name).
  if (!hostname.includes('.')) return true;
  return extraHosts.includes(hostname);
}

/**
 * Host must be allowed, and so must X-Forwarded-Host when a reverse proxy (or anyone) sends it. A
 * page script can add X-Forwarded-Host to its own same-origin fetch, so it never replaces Host: a
 * rebound page cannot change the Host its browser sends, which is the name it was loaded from.
 */
export function isAllowedRequestHost(req: Pick<IncomingMessage, 'headers'>, extraHosts: readonly string[] = []): boolean {
  if (!isAllowedHost(req.headers.host, extraHosts)) return false;
  const forwarded = req.headers['x-forwarded-host'];
  return forwarded === undefined || (typeof forwarded === 'string' && isAllowedHost(forwarded, extraHosts));
}

export function hostGuard(extraHosts: readonly string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isAllowedRequestHost(req, extraHosts)) {
      res.status(403).json({ error: { code: 'EACCES', message: 'this host name is not allowed; add it to HAKDOC_ALLOWED_HOSTS' } });
      return;
    }
    next();
  };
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
