// The ready-to-paste texts of "Connect your agents". Pure functions: the same code builds what is
// shown (token masked) and what is copied (token in place).
import { claudeCodeMcpCommand } from '../../server/agent-api';

export const TOKEN_MASK = '••••••••••••';

/** Name the endpoint gets in a client's configuration. */
export const SERVER_NAME = 'hakdoc';

export interface ConnectSnippets {
  /** One line for a terminal: adds the endpoint to Claude Code. */
  claudeCode: string;
  /** A JSON entry in the `mcpServers` form many clients read. */
  json: string;
  /** `claude_desktop_config.json` entry that starts the `mcp-remote` bridge. */
  claudeDesktop: string;
}

/**
 * The generic entry: the two facts every client needs are the address and the Authorization header
 * (design/server-api.md, "MCP endpoint"). The key names are the ones Claude Code's `.mcp.json` uses.
 */
function genericJson(url: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [SERVER_NAME]: {
          type: 'http',
          url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

/**
 * Claude Desktop starts local servers over stdio (`command`, `args`, `env` under `mcpServers`), so
 * the route to an HTTP endpoint is the `mcp-remote` bridge. The header goes through an environment
 * variable without a space after the colon: the bridge's documentation says some clients mangle
 * arguments that contain spaces. `--allow-http` is its switch for a plain-HTTP address on a private
 * network.
 */
function claudeDesktopJson(url: string, token: string): string {
  const args = ['mcp-remote', url, '--header', 'Authorization:${AUTH_HEADER}'];
  if (/^http:\/\//i.test(url)) args.push('--allow-http');
  return JSON.stringify(
    {
      mcpServers: {
        [SERVER_NAME]: {
          command: 'npx',
          args,
          env: { AUTH_HEADER: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

export function connectSnippets(url: string, token: string): ConnectSnippets {
  return {
    claudeCode: claudeCodeMcpCommand(url, token, SERVER_NAME),
    json: genericJson(url, token),
    claudeDesktop: claudeDesktopJson(url, token),
  };
}

/** The same texts with the token replaced by dots, for showing before the owner reveals it. */
export function maskedSnippets(url: string): ConnectSnippets {
  return connectSnippets(url, TOKEN_MASK);
}
