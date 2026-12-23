import express, { type NextFunction, type Request, type RequestHandler, type Response, type Router } from 'express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server';
import type { McpInfo } from '../../shared/agent/protocol.ts';
import { SecretValue } from '../agent/config.ts';
import { AgentError, agentErrorHandler } from '../agent/errors.ts';
import { clientLabel } from '../agent/external.ts';
import type { AgentService } from '../agent/service.ts';
import { hostGuard, isSameOriginRequest } from '../http/security.ts';
import { McpToken } from './token.ts';
import { mcpTools, serverInstructions } from './tools.ts';

/** What the server process hands the MCP endpoint, from the environment. */
export interface McpOptions {
  /** `HAKDOC_MCP=off` turns the endpoint off entirely. */
  enabled: boolean;
  /** `HAKDOC_MCP_WRITES=off` makes it read-only: the write tools are not offered at all. */
  writes: boolean;
  /** `HAKDOC_MCP_TOKEN`. Unset: a token is minted once and kept in the data directory. */
  token?: SecretValue;
  /** Tests shrink these; production uses the defaults below. */
  limits?: Partial<McpLimits>;
}

export interface McpLimits {
  /** Largest request body accepted, in bytes. A note is at most 1 MiB; JSON escaping can double it. */
  maxRequestBytes: number;
  /** Requests a token may make in a burst, and how many are given back per second. */
  requestBurst: number;
  requestsPerSecond: number;
  /** The same for writes, which also cost disk space for undo data. */
  writeBurst: number;
  writesPerSecond: number;
  /** Requests served at the same time. An agent issues several tool calls at once; this only stops a flood. */
  concurrency: number;
}

export const MCP_LIMITS: McpLimits = {
  maxRequestBytes: 4 * 1024 * 1024,
  requestBurst: 300,
  requestsPerSecond: 10,
  writeBurst: 60,
  writesPerSecond: 1,
  concurrency: 32,
};

export function mcpOptionsFromEnv(env: NodeJS.ProcessEnv): McpOptions {
  const off = (value: string | undefined): boolean => ['off', '0', 'false', 'no'].includes((value ?? '').trim().toLowerCase());
  const token = env.HAKDOC_MCP_TOKEN?.trim();
  return { enabled: !off(env.HAKDOC_MCP), writes: !off(env.HAKDOC_MCP_WRITES), ...(token ? { token: new SecretValue(token) } : {}) };
}

export const MCP_PATH = '/mcp';

export interface McpHandle {
  /** Mount at `/mcp`, outside `/api`: MCP clients cannot send the API's client header. */
  handler: RequestHandler;
  /** Mount at `/api/agent/mcp`, behind the API guard: what the owner needs to connect a client. */
  info: Router;
  /** Answers the OAuth discovery probes a client makes after a 401 with a plain 404. */
  wellKnown: RequestHandler;
  close(): Promise<void>;
}

/** A token bucket: `burst` at once, refilled at `perSecond`. */
class Bucket {
  private tokens: number;
  private last = Date.now();
  private readonly burst: number;
  private readonly perSecond: number;

  constructor(burst: number, perSecond: number) {
    this.burst = burst;
    this.perSecond = perSecond;
    this.tokens = burst;
  }

  /** Takes one token. Returns 0, or the seconds to wait when there is none. */
  take(): number {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - this.tokens) / this.perSecond));
  }

  reset(): void {
    this.tokens = this.burst;
    this.last = Date.now();
  }
}

function rpcError(res: Response, status: number, message: string, headers: Record<string, string> = {}): void {
  // The transport specification allows a JSON-RPC error without an id as the body of an HTTP error.
  res.status(status).set({ 'Cache-Control': 'no-store', ...headers }).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text?.split(',')[0]?.trim() || undefined;
}

/** The address a client was using to reach this server, as far as the request tells. */
function publicOrigin(req: Request): string {
  const proto = firstHeader(req.headers['x-forwarded-proto']) ?? ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http');
  const host = firstHeader(req.headers['x-forwarded-host']) ?? req.headers.host ?? 'localhost';
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

/**
 * The MCP endpoint: the vault for the owner's own agents (Claude Code and the like) on the tailnet.
 * Streamable HTTP, stateless: every request is served by a fresh server instance, so a restart or
 * the reverse proxy cannot strand a session.
 */
export function createMcp(options: {
  mcp: McpOptions;
  dataDir: string;
  version: string;
  allowedHosts: readonly string[];
  agent: AgentService;
}): McpHandle {
  const { mcp, agent } = options;
  const limits: McpLimits = { ...MCP_LIMITS, ...mcp.limits };
  const token = new McpToken(options.dataDir, mcp.token);
  const requests = new Bucket(limits.requestBurst, limits.requestsPerSecond);
  const writes = new Bucket(limits.writeBurst, limits.writesPerSecond);
  let inFlight = 0;

  const sdk = createMcpHandler(
    ({ requestInfo }) => {
      const server = new McpServer(
        { name: 'hakdoc', title: 'HakDoc notes', version: options.version },
        {
          instructions: serverInstructions(mcp.writes),
          // The tool list never changes while the server runs, so no client needs to hold a
          // stream open waiting for it to.
          capabilities: { tools: { listChanged: false } },
        },
      );
      // Who is calling, for the label on the changes it makes. The 2026 protocol carries the
      // client's name in every request; a 2025 client is only known by its User-Agent here.
      const userAgent = requestInfo?.headers.get('user-agent')?.split(/[/\s(]/)[0];
      for (const tool of mcpTools(mcp.writes)) {
        server.registerTool(
          tool.name,
          { title: tool.title, description: tool.description, inputSchema: fromJsonSchema(tool.inputSchema), annotations: tool.annotations },
          async (input, ctx) => {
            if (tool.write) {
              const wait = writes.take();
              if (wait > 0) {
                return { content: [{ type: 'text', text: `Too many changes in a short time. Nothing was changed; wait ${wait} seconds and try again.` }], isError: true };
              }
            }
            const envelope = (ctx.mcpReq as { envelope?: Record<string, unknown> }).envelope;
            const named = envelope?.['io.modelcontextprotocol/clientInfo'] as { title?: unknown; name?: unknown } | undefined;
            const client = clientLabel(named?.title ?? named?.name ?? userAgent);
            const result = await agent.external.callTool(client, tool.name, input, { writes: mcp.writes, signal: ctx.mcpReq.signal });
            return { content: [{ type: 'text', text: result.content }], isError: result.isError };
          },
        );
      }
      return server;
    },
    {
      maxRequestBodySize: limits.maxRequestBytes,
      // The SDK's diagnostics can quote request content; only the kind of failure is logged.
      logger: {},
      onerror: (error) => console.warn('[hakdoc] mcp:', error.name),
    },
  );
  const node = toNodeHandler(sdk, { maxRequestBodySize: limits.maxRequestBytes, onerror: (error) => console.warn('[hakdoc] mcp:', error.name) });
  const guardHost = hostGuard(options.allowedHosts);

  const handler: RequestHandler = (req: Request, res: Response, _next: NextFunction) => {
    // Failures stay in this handler: the app's default error page is not something an MCP client can read.
    const next = (error: unknown): void => {
      console.warn('[hakdoc] mcp:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      if (!res.headersSent) rpcError(res, 500, 'internal error');
      else res.end();
    };
    if (!mcp.enabled) {
      rpcError(res, 404, 'the MCP endpoint is switched off on this server');
      return;
    }
    guardHost(req, res, () => {
      // A page in a browser, on any other site, must not be able to drive this endpoint even with
      // a stolen token: browsers label such requests, and those are refused before the token is looked at.
      if (!isSameOriginRequest(req)) {
        rpcError(res, 403, 'cross-site requests are not allowed');
        return;
      }
      void authorize(req, res).then((ok) => {
        if (!ok) return;
        const wait = requests.take();
        if (wait > 0) {
          rpcError(res, 429, 'too many requests', { 'Retry-After': String(wait) });
          return;
        }
        if (inFlight >= limits.concurrency) {
          rpcError(res, 429, 'too many requests at the same time', { 'Retry-After': '1' });
          return;
        }
        inFlight++;
        let released = false;
        const release = (): void => {
          if (!released) inFlight--;
          released = true;
        };
        res.on('close', release);
        res.setHeader('Cache-Control', 'no-store');
        agent.ready
          .then(() => node(req, res))
          .catch(next)
          .finally(release);
      }, next);
    });
  };

  async function authorize(req: Request, res: Response): Promise<boolean> {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer +([^\s]+)\s*$/i.exec(header) : null;
    if (!match?.[1]) {
      rpcError(res, 401, 'a bearer token is required', { 'WWW-Authenticate': 'Bearer realm="hakdoc-mcp"' });
      return false;
    }
    if (!(await token.matches(match[1]))) {
      rpcError(res, 401, 'the bearer token is not valid', { 'WWW-Authenticate': 'Bearer realm="hakdoc-mcp", error="invalid_token"' });
      return false;
    }
    return true;
  }

  const info = express.Router();
  const describe = async (req: Request): Promise<McpInfo> => ({
    enabled: mcp.enabled,
    url: publicOrigin(req) + MCP_PATH,
    path: MCP_PATH,
    token: mcp.enabled ? await token.current() : '',
    writes: mcp.writes,
    tokenSource: token.source,
  });
  info.get('/', (req, res, next) => {
    describe(req).then((body) => res.set('Cache-Control', 'no-store').json(body), next);
  });
  info.post('/token', (req, res, next) => {
    (async () => {
      if (!mcp.enabled) throw new AgentError('EINVAL', 'the MCP endpoint is switched off on this server');
      if (token.source === 'env') {
        throw new AgentError('EINVAL', 'the token is set by HAKDOC_MCP_TOKEN in the server environment; change it there');
      }
      await token.rotate();
      requests.reset();
      writes.reset();
      res.set('Cache-Control', 'no-store').json(await describe(req));
    })().catch(next);
  });

  info.use(agentErrorHandler);

  const wellKnown: RequestHandler = (_req, res) => {
    // There is no OAuth server behind this endpoint: the token is handed over by the owner.
    res.status(404).set('Cache-Control', 'no-store').json({ error: 'not_found' });
  };

  return { handler, info, wellKnown, close: () => sdk.close() };
}
