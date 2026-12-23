# Server API

The server is the only way to the vault folder. Everything is under `/api`.
Implementation: `server/`; tests: `server/test/`.

## Conventions

- **Paths** are vault-relative with forward slashes and no leading slash; the
  vault root is the empty string. `.` and `..` segments are rejected, and so is
  any `\` (`EINVAL`): it is refused rather than read as a separator, because on
  Linux and macOS it is part of a file name. A file or folder whose name
  contains `\` is left out of `/fs/tree`, `/fs/list` and change events, since
  clients would read it as another path. Unicode is
  passed through untouched. Paths can never leave the vault (symlinks that point
  outside are refused unless `HAKDOC_FOLLOW_SYMLINKS=1`). A path that goes
  through a symlink whose target does not exist is refused too (`EACCES`),
  since writing through it would create the target wherever it points; so is
  trashing when `.trash` is a symlink that leads out of the vault.
- **Times** are epoch milliseconds (integers).
- **Stat** is `{ type: 'file' | 'folder', ctime, mtime, size }` (the plugin API's `Stat`).
- **Errors** are `{ error: { code, message, details? } }` with these codes:

  | code | HTTP | meaning |
  |---|---|---|
  | `EINVAL` | 400 | bad path or argument |
  | `EACCES` | 403 | outside the vault, cross-site request, or missing client header |
  | `ENOENT` | 404 | no such file or folder |
  | `EEXIST`, `EISDIR`, `ENOTDIR`, `ENOTEMPTY` | 409 | target is in the way |
  | `ECONFLICT` | 409 | `ifMtime` precondition failed; `details.stat` is the current stat (or null) |
  | `ETOOBIG` | 413 | body too large |

- **Request guard.** Every non-GET call must carry an `X-Hakdoc-Client: <id>`
  header (a random id the client generates once per tab). Requests that the
  browser marks as cross-site are refused. There is no login: the server is
  reachable only from the tailnet.
- **Host check (DNS rebinding).** The `Host` header must name an allowed host
  (see `HAKDOC_ALLOWED_HOSTS`), and so must `X-Forwarded-Host` when a reverse
  proxy sends it; otherwise `403`. `X-Forwarded-Host` never stands in for
  `Host`, because a page script can add it to its own requests. The same check
  applies to the `/api/events` WebSocket and to `/mcp`.

## Files — `/api/fs`

| Call | Request | Response |
|---|---|---|
| `GET /fs/tree` | — | `{ entries: Array<Stat & { path }> }` — every visible (non-dot) file and folder, parents before children. A symlink to a folder that encloses it is listed but not walked into, and so is a second symlink to a folder an earlier symlink already showed, so links between folders cannot make the listing endless |
| `GET /fs/list?path=` | — | `{ files: string[], folders: string[] }` — direct children as full vault paths, dot entries included |
| `GET /fs/stat?path=` | — | `{ stat: Stat \| null }` |
| `GET /fs/file?path=` | — | the bytes; headers `X-Hakdoc-Mtime`, `X-Hakdoc-Ctime`, `X-Hakdoc-Size`; supports `Range` |
| `PUT /fs/file?path=&mtime=&ctime=&ifMtime=` | raw bytes | `{ stat }` — atomic; creates parent folders; with `ifMtime` the write is refused (`ECONFLICT`) unless the file's current mtime equals it (`0` = must not exist) |
| `POST /fs/append?path=&mtime=` | raw bytes | `{ stat }` |
| `POST /fs/read-many` | `{ paths: string[] }` | `{ files: { [path]: { data, mtime, size } \| null } }` — UTF-8 text, for building the metadata index in few round trips |
| `POST /fs/mkdir` | `{ path }` | `{ stat }` — recursive |
| `POST /fs/rename` | `{ from, to }` | `{ stat }` — never overwrites (`EEXIST`). A change of case only is allowed when both spellings are the same entry (a case-insensitive disk); on a case-sensitive disk the other spelling may be another note, and it is refused like any other |
| `POST /fs/copy` | `{ from, to }` | `{ stat }` — never overwrites |
| `POST /fs/remove` | `{ path }` | `{ ok: true }` — one file, permanently |
| `POST /fs/rmdir` | `{ path, recursive }` | `{ ok: true }` |
| `POST /fs/trash` | `{ path }` | `{ trashedTo }` — moves into the vault's `.trash/`, never clobbering |
| `POST /fs/search` | `{ query, caseSensitive?, limit? }` | `{ results: Array<{ path, nameMatch, matches: Array<{ line, col, text }> }>, truncated }` — all space-separated terms must occur in a file |
| `POST /fs/search` | `{ terms: string[] }` (1 to 30 non-empty strings) | `{ files: Array<[path, mask]>, indexed, skipped: string[] }` — the search view's first pass: every note or canvas (`.md`, `.canvas`, up to 2 MB) whose text contains at least one term, with bit `i` of `mask` set when `terms[i]` occurs. Text and terms are compared case- and diacritic-insensitively (`shared/text/fold.ts`, the function the page matches with). Answered from an in-memory index of the folded text that follows the watcher and this API's own writes; `indexed` is the number of files it covers, `skipped` the notes and canvases it leaves out (over 2 MB, or unreadable), which the client has to read itself. File names are not looked at: the client has the tree |

`GET /fs/file` responses are sandboxed (`Content-Security-Policy: sandbox`) so a
vault file can be shown as an image, audio, video or PDF but never runs as a page
on the app's origin.

`GET /list` and `GET /file` accept `quiet=1`: a missing entry is then answered with `204` and the header
`X-Hakdoc-Missing: 1` instead of `404`, so routine probes do not print errors in the browser console.

Write safety: the `ifMtime` check and the write are one step per file, so of several conditional writes
that arrive together exactly one succeeds (the others get `409 ECONFLICT`). `POST /append` accepts
`ifMtime` too, which makes a retry after a lost answer safe. Every write moves the file's `mtime` forward
by at least one millisecond, unless the caller sets `mtime` itself.

## Change events — `WS /api/events`

Server → client JSON messages:

```ts
{ type: 'hello', version: string }
{ type: 'change', event: 'create' | 'modify' | 'delete', path: string, stat?: Stat, origin?: string }
```

`origin` is the `X-Hakdoc-Client` id of the client whose API call caused the
change, when known; a client uses it to skip the echo of its own writes. Events
cover hidden paths too (`.obsidian/…`), except `.git`, `node_modules` and temp
files. There is no replay: after a reconnect the client re-reads `/fs/tree`.
A rename arrives as a `delete` followed by a `create`. This is the only
WebSocket the server serves: an upgrade request to any other path is answered
`404` and the connection closed.

## Cross-origin HTTP for plugins — `POST /api/request`

Backs the plugin API's `requestUrl`.

Request: `{ url, method?, headers?, body? }` where `body` is base64.
Response: HTTP 200 with content type `application/vnd.hakdoc.proxied`; the body
is one JSON line `{ status, headers }`, a `\n`, then the upstream body bytes
(streamed, already decompressed). Transport failures are `502 EUPSTREAM`.
Redirects are followed (up to 5). On a redirect to another origin (host, port
or scheme) every header whose name suggests a credential (`auth`, `cookie`,
`key`, `token`, `secret`, `session`, e.g. `Authorization`, `Cookie`,
`X-Api-Key`) is dropped before the next hop.

Targets in private, loopback, link-local or tailnet address space are refused
(`403`) unless listed in `HAKDOC_PROXY_ALLOW` (comma-separated `host` or
`host:port`), which is how a local model server is made reachable. An IPv4
address written inside IPv6 (mapped `::ffff:…` in either notation, NAT64
`64:ff9b::/96`) is judged as that IPv4 address; the rest of `::/96` is refused.

## Other

- `GET /api/health` → `{ ok, name, version, vault, vaultName, appId }`. `appId` is a 16-digit hex id
  minted once per vault folder and kept in the data directory; `vaultName` is `HAKDOC_VAULT_NAME` or the
  folder name.

## Secrets — `/api/secrets`

Backs `app.secretStorage`. Stored in `<data dir>/secrets.json` (mode 0600), never in the vault. Ids are
lower-case letters, digits and dashes.

- `GET /api/secrets` → `{ secrets: { [id]: value } }` (`Cache-Control: no-store`).
- `PUT /api/secrets/:id` with `{ value }` (string, at most 16 KiB) → `{ ok: true }`.
- `DELETE /api/secrets/:id` → `{ ok: true }`.

## Agent — `/api/agent`

The built-in agent: a tool loop over the Claude API that runs on the server next to the vault. The
specification is [agent.md](agent.md) (sections 4 to 9 and 11); this section is the reference for the
routes as implemented (`server/agent/`, tests in `server/test/agent-*.test.ts`). The typed client is
`web/src/server/agent-api.ts` (`AgentApi`); the wire types both sides share are in
`shared/agent/protocol.ts`.

A turn runs to completion on the server whether or not a client is connected. Everything observable
about it is an event with a session-wide increasing `seq`; clients follow the event stream and
rebuild the transcript from it.

**Key.** The API key is read only from `ANTHROPIC_API_KEY` in the server's environment. No route
returns it, it is not written to settings, logs or the vault, and nothing else on the machine (an
auth token, a signed-in profile) is used in its place. Without it `GET /status` reports
`keyConfigured: false` with setup steps, turns answer `EAGENT_NO_KEY`, and the rest of the server is
unaffected.

Additional error codes:

| code | HTTP | meaning |
|---|---|---|
| `EAGENT_NO_KEY` | 503 | no API key in the server environment |
| `EAGENT_DISABLED` | 403 | `enabled` is false (settings or `HAKDOC_AGENT_ENABLED=0`) |
| `EAGENT_STORAGE` | 503 | the agent's data directory cannot be used |
| `EAGENT_BUSY` | 409 | a turn (or an undo) is running in this session, or the global limit is reached |
| `EAGENT_ARCHIVED` | 410 | the session was created with an older tool set |
| `EAGENT_CONTEXT_FULL` | 409 | the session is over `limits.maxContextTokens` |
| `EAGENT_NOT_PENDING` | 409 | the change was already decided (also: timed out, cancelled) |

### Status and settings

| Call | Request | Response |
|---|---|---|
| `GET /status` | — | `{ enabled, keyConfigured, storage: 'ok' \| 'unavailable', provider, model, providers, effort, writeMode, models, limits: { maxOutputTokensPerTurn, maxIterations }, setup? }`. `keyConfigured` is true when at least one provider is configured. `providers` lists both (`{ id, label, configured, model, baseUrl? }`, never a key). `setup` (`{ envVar, file, apply, options }`) is present only while none is configured; `options` describes each way to get an agent: the Claude API, a local or other OpenAI-compatible model, and connecting an own agent over MCP |
| `POST /status/verify` | — | `{ ok: true }` or `{ ok: false, reason: 'invalid_api_key' \| 'permission_denied' \| 'model_not_found' \| 'network' }`; one model lookup, no tokens spent |
| `GET /settings` | — | the settings object (agent.md section 6.3) as stored |
| `PUT /settings` | partial settings | merged, validated, saved, returned. Unknown fields are kept. There is no key field, and one is refused |

### Providers

The agent can talk to two kinds of model provider. Both are configured in the server environment
only; the API reports which are configured and lets the owner choose between configured ones.

| Provider | Configured by | Model |
|---|---|---|
| `anthropic` (Claude API) | `ANTHROPIC_API_KEY` | `settings.model`, one of `settings.models`; `HAKDOC_AGENT_MODEL` overrides |
| `openai` (OpenAI-compatible: OpenAI, OpenRouter, Groq, or a local server such as Ollama or LM Studio) | `OPENAI_BASE_URL` and/or `OPENAI_API_KEY` (a local server needs no key) | `settings.openaiModel`, any model name; default `HAKDOC_OPENAI_MODEL` |

Which one new chats use: `settings.provider` when that provider is configured, otherwise
`HAKDOC_AGENT_PROVIDER`, otherwise whichever is configured (Claude first). A chat keeps the provider
it was created with; `PATCH` cannot change it.

**Where a provider is reached is never taken from a request.** `OPENAI_BASE_URL` is read from the
environment (it may be a private address: the owner sets it); `PUT /settings` refuses anything that
looks like an address, and an address written into the settings file by hand is never read.
Otherwise any page that can reach the API could have the server send note text, and the key, to a
host of its choosing.

The OpenAI-compatible path uses the Chat Completions format with streaming and tool calls
(`server/agent/openai-backend.ts`). The session history is stored in one form for both providers and
translated per request. What only the Claude API has is absent there: stored reasoning, prompt
caching, the advisory task budget. Tolerated differences between servers: tool-call arguments in
fragments or whole, calls without an index or id, `finish_reason: "stop"` for a tool call, a stream
without usage (an estimate keeps the turn budget working) or without the end marker, and a server
that rejects optional request fields (`stream_options`, the token limit): the request is retried
without them, one step at a time, and the working form is remembered. A server that sends nothing
for ten minutes ends the turn with `error / timeout`; that is not retried.

Local models: point `OPENAI_BASE_URL` at the server (`http://<host>:11434/v1` for Ollama) and name
the model in `HAKDOC_OPENAI_MODEL`. The Chat Completions format cannot set the context size, so
give the model a large one on its own side (Ollama: `OLLAMA_CONTEXT_LENGTH=64000` or more); small
local models often do not use tools reliably.

### Sessions

| Call | Request | Response |
|---|---|---|
| `GET /sessions` | — | `{ sessions: Array<{ id, title, createdAt, updatedAt, model, running, archived, provider?, kind?, client? }> }`, newest first. `kind: 'external'` marks the record of an outside agent's writes over MCP (see below), `client` its name |
| `POST /sessions` | `{ provider?, model?, effort?, writeMode? }` | `{ session }` (as above plus `effort`, `writeMode`, `lastSeq`). The system prompt and the tool list are frozen here, and so is the provider |
| `GET /sessions/:id` | — | `{ session, turns, pendingChanges }`; no message text (clients replay events) |
| `PATCH /sessions/:id` | `{ title?, model?, effort?, writeMode? }` | `{ session }`; `EAGENT_BUSY` while a turn runs |
| `DELETE /sessions/:id` | — | `{ ok: true }`; removes the record, logs, change records and snapshots; `EAGENT_BUSY` while a turn runs |

### Turns, changes, undo

| Call | Request | Response |
|---|---|---|
| `POST /sessions/:id/turns` | `{ text, command?, context?: { activeFile?, selection?: { path, fromLine?, toLine?, text }, mentions?, localTime?, timeZone? } }` | `202 { turnId, seq }` where `seq` is the number of `turn.started`. `command`: `resume`, `summarize`, `continue`, `daily`, `links` |
| `POST /sessions/:id/turns/:turnId/cancel` | — | `{ ok: true }`; aborts the request to the model; the turn ends with `reason: 'cancelled'` |
| `GET /changes/:id` | — | `{ change, files: Array<{ path, before, after }> }` (full text, for a whole-file diff) |
| `POST /changes/:id/decision` | `{ decision: 'approve' \| 'reject', applyToTurn?, note? }` | `{ status: 'applied' \| 'rejected' \| 'stale' \| 'failed', error? }`, after the write was attempted |
| `POST /changes/:id/undo` | `{ force? }` | `{ restored, conflicts }`; reverts one applied change while its files are still as the change left them |
| `POST /turns/:turnId/undo` | `{ force? }` | `{ restored: string[], conflicts: Array<{ path, reason: 'modified_since' \| 'missing' \| 'exists' }> }`; only the latest turn that changed files |

Mentioned notes of at most 20 000 bytes (60 000 in total) and the selection text (first 20 000
characters) travel in the user message, each as one JSON object inside a `<note>` or `<selection>`
block, so note text cannot pass for something the app or the user wrote.

`selection.path` and `mentions` must be visible to the agent (not in a dot-folder, not in
`excludedFolders`) or the request is `EINVAL`; an `activeFile` that is not is dropped silently.
`localTime` (ISO 8601 with the client's UTC offset) is the agent's clock for the turn: it decides
which day "today's daily note" is.

### Event stream — `GET /sessions/:id/events?after=<seq>`

`text/event-stream`. Stored events with `seq` greater than `after` are replayed first (the
`Last-Event-ID` request header wins over `after`), then live events follow. A comment line
(`: ping`) is sent every 15 seconds. Each event is

```
id: 125
event: block.delta
data: {"seq":125,"ts":1766474100123,"turnId":"t_…","type":"block.delta","blockId":"1.1","text":"Looking at"}
```

Event types: `turn.started`, `block.start`, `block.delta`, `block.stop`, `tool.started`,
`tool.input`, `change.proposed`, `change.applied`, `change.rejected`, `change.failed`,
`change.undone`, `tool.finished`, `usage`, `turn.retrying`, `turn.finished`, `turn.undone`,
`session.updated`; their fields are the `AgentEvent` union in `shared/agent/protocol.ts`.

Deltas are sent live, each with its own `seq`, but are not stored one by one: when a block closes
the log keeps a single `block.delta` with `full: true`, the block's whole text and the `seq` of its
last delta. A client that connects while a block is streaming gets that block's text so far as one
`full` delta. Reducer rules: a `full` delta replaces the block's text, any other is appended;
`turn.retrying` drops the blocks and tool chips of that `iteration`; on `turn.finished` a tool chip
without `tool.finished` did not run.

### Quick actions — `POST /quick`

`{ action: 'continue' | 'summarize' | 'rewrite', path, before?, after?, selection?, instruction? }`.
One model request without tools; the response to the POST itself is an event stream of
`data: {"type":"text","text":"…"}` records ending with `{"type":"done","reason":"end_turn"}` or
`{"type":"error","code":"…","message":"…"}`. Not stored and not resumable; dropping the connection
stops the model request. `path` must be visible to the agent (`EACCES` otherwise).

### Storage

Under `<data dir>/agent/`, never in the vault: `settings.json`; `sessions/<id>.json` (metadata, the
frozen system prompt and tool list), `sessions/<id>.messages.jsonl` and `sessions/<id>.events.jsonl`
(append-only, one JSON value per line); `changes/<id>.json`; `snapshots/<turnId>/` (`manifest.json`
and the bytes each write replaced). After a restart a turn that was running is closed with
`reason: 'error', detail: 'server_restarted'`.

### Where the implementation differs from agent.md

- Messages and events of a session are two append-only JSON-lines files beside a small metadata
  file, instead of one session record that holds the messages (section 6.1): a long session would
  otherwise be rewritten in full after every model request.
- `POST /changes/:id/undo` and the `change.undone` event are additions; section 9 has per-turn undo only.
- The snapshot manifest (section 8.3) is the ordered list of the turn's file operations (`write` and
  `move` entries) rather than one entry per path; consecutive writes to one path still share the
  first write's snapshot. Undo inverts the list backwards, which is what makes a move followed by an
  edit, or a moved folder, revert correctly.
- A turn is `undoable` when it has file operations left to revert, which is also true after a crash
  in the middle of a write.
- A tool input that fails validation is answered with `{"INVALID_JSON": "<input>", "reason": "<what failed>"}`:
  the documented shape plus the reason, so the model can correct an out-of-range value.
- Besides the stale check at apply time (section 8.2), `write_note` with `if_exists: "overwrite"` is
  refused when the note changed since the session last read it.
- `append_to_daily_note` follows [compat/vault-format.md](compat/vault-format.md) section 6 (folder
  falls back to the vault's new-note location; `{{title}}` is the whole formatted name; `{{date}}`
  and `{{time}}` are the current moment), with one difference: a missing daily folder is created
  instead of failing.
- Path rule 5 goes further than the text: a symlink inside the vault that leads into a dot-folder
  or an excluded folder is refused too, for arguments and for results.
- Server-side refusal fallback is not requested (section 5.5 keeps it out of v1).
- A second provider exists (see Providers above); `settings.provider` is `null` by default and a
  session records its provider. A request that timed out ends the turn with detail `timeout` and is
  not retried, on both providers.
- The MCP endpoint of section 12 exists, with these differences from that sketch: it is on by
  default with a minted token (not disabled until a token is set), writable by default
  (`HAKDOC_MCP_WRITES=off` for read-only, instead of `HAKDOC_MCP_WRITE=1` to allow writes), and
  each write is its own turn of an external session.

## MCP endpoint — `/mcp`

For the owner's own agents: an MCP client that runs elsewhere on the tailnet (Claude Code on a
laptop, any other agent) connects here and works on the notes with the same nine tools, validators
and path rules as the built-in agent (`server/mcp/`, tests in `server/test/mcp.test.ts`). It needs
no model key on this server and works with the built-in agent turned off: the model is the
client's.

- **Transport.** MCP over Streamable HTTP at `POST /mcp`, served by the official TypeScript SDK
  (`@modelcontextprotocol/server` 2.x). Stateless: every request is answered by a fresh server
  instance, so a restart or the reverse proxy cannot strand a session. Both protocol generations
  are served: the 2026-07-28 revision and, for clients that still open with `initialize`, the
  2025 ones (also without sessions; their `GET` and `DELETE` answer 405).
- **Outside `/api`.** MCP clients cannot send the API's client header. The endpoint has its own
  guards, in this order: off switch (404), host name check (the same DNS-rebinding guard as the
  API), refusal of any request a browser marks as coming from another site (`Origin` of another
  host, `Origin: null`, `Sec-Fetch-Site: cross-site`; 403), bearer token, rate limit and
  concurrency cap (429 with `Retry-After`), body size (413 over 4 MiB).
- **Token.** `Authorization: Bearer <token>`. The token is `HAKDOC_MCP_TOKEN` when that is set (at
  least 16 characters), otherwise 32 random bytes minted on first use and kept in
  `<data dir>/mcp-token` (mode 0600). Compared in constant time. Missing: `401` with
  `WWW-Authenticate: Bearer realm="hakdoc-mcp"`; wrong: the same with `error="invalid_token"`.
  There is no OAuth server behind it, so the challenge names no resource metadata and
  `/.well-known/oauth-*` answers 404. A token in the URL is not accepted.
- **Tools.** `list_files`, `read_note`, `search_vault`, `get_note_info`, `write_note`, `edit_note`,
  `append_to_note`, `append_to_daily_note`, `move_path`: the built-in agent's input schemas and
  executors, with descriptions written for a model that has none of the built-in agent's prompt
  (what the vault is, vault-relative paths, the link syntax, what each tool cannot do), and server
  `instructions` saying the same. One difference: `append_to_daily_note` requires `date`, because
  this path has no user clock (the container runs in UTC). Results are JSON text, capped at 80 000
  characters, and say when they were cut. A failure is a tool result with `isError`, written for
  the calling model.
- **Writes.** There is nobody to approve a change here, so every write is handled like an auto-mode
  write: recorded as a change with its diff, snapshotted, applied through the vault layer with
  origin `mcp:<turnId>` (open clients update live). Each write is one turn of an **external
  session** (one per client name and day, title `<client> · <date>`), which `GET /api/agent/sessions`
  lists with `kind: 'external'`; its event stream, `GET /changes/:id`, `POST /turns/:turnId/undo`
  and `POST /changes/:id/undo` work as for any session, so the pane can show "changed by an outside
  agent" with diff and undo. Reads leave no record. An external session cannot be continued
  (`POST …/turns` is `EINVAL`) and only its title can be patched. Concurrent writes are serialised;
  undo takes the same lock.
- **Stale base.** `edit_note` replaces exact text or fails. Replacing a whole note that changed
  since the same client last read it is refused. "The same client" is the name the client gives
  (the 2026 protocol sends it with every request; a 2025 client is known by its `User-Agent`), kept
  in memory per name: it is a label for bookkeeping, not a security boundary.
- **Read-only mode.** `HAKDOC_MCP_WRITES=off`: the write tools are not listed at all.
- **Limits.** 300 requests in a burst and 10 per second after that, 60 writes in a burst and one
  per second after that, 32 requests at a time, 4 MiB per request. Undo data for outside agents is
  bounded: at most 500 undoable writes and 256 MiB of change records and snapshots, 200 writes per
  external session and 30 external sessions. At a cap the oldest records go (first undo data, then
  whole external sessions from the list); the notes themselves are never touched. Without usable
  storage for undo data, writes are refused and reads still work.

**Who can use it.** Anyone who has the token and can reach the server. The token is shown by
`GET /api/agent/mcp`, which every device on the tailnet can call, exactly as it can call the file
API: the token is not a boundary inside the tailnet. It is what lets the owner hand access to one
program, and rotating it is how that access is taken away.

### Connection details — `/api/agent/mcp`

| Call | Request | Response |
|---|---|---|
| `GET /api/agent/mcp` | — | `{ enabled, url, path: '/mcp', token, writes, tokenSource: 'env' \| 'file' }`, `Cache-Control: no-store`. `url` is built from the request's forwarded protocol and host; a reverse proxy may leave the port out, so a page should prefer its own `location.origin + path` |
| `POST /api/agent/mcp/token` | — | the same object with a new token; the old one stops working at once. `EINVAL` when the token is set by `HAKDOC_MCP_TOKEN` |

### Connecting a client

Claude Code, with the address and token from the agent settings:

```
claude mcp add --transport http hakdoc https://<your-host>:8443/mcp --header "Authorization: Bearer <token>"
```

This is the form Claude Code's documentation gives for a remote HTTP server with an authorization
header. It has not been run against this server: the tests drive the endpoint with the MCP SDK's
own client, in both protocol generations.

Claude Desktop (and claude.ai) connect to remote MCP servers from Anthropic's cloud, not from the
owner's machine, and need a public HTTPS address; a server that is reachable only on a tailnet
cannot be added there as a remote connector. Claude Desktop's local servers
(`claude_desktop_config.json`) run on the owner's machine and can reach the tailnet, but they are
programs started over stdio, so that route needs a small stdio-to-HTTP bridge, which HakDoc does
not ship.

The agent settings in the app show two more ready-to-paste texts next to the Claude Code command
(`web/src/core/hakdoc-agent/snippets.ts`). Neither has been run against a real client.

Other MCP clients: the two facts every client needs are the address and the `Authorization` header.
The entry below uses the key names of Claude Code's `.mcp.json`; other clients name them
differently.

```json
{ "mcpServers": { "hakdoc": { "type": "http", "url": "https://<your-host>:8443/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

Claude Desktop, through the `mcp-remote` bridge (needs Node.js), in `claude_desktop_config.json`.
The header goes through an environment variable without a space after the colon, because the
bridge's documentation says some clients mangle arguments that contain spaces; for a plain-HTTP
address on a private network the bridge wants `--allow-http` as a further argument.

```json
{ "mcpServers": { "hakdoc": { "command": "npx", "args": ["mcp-remote", "https://<your-host>:8443/mcp", "--header", "Authorization:${AUTH_HEADER}"], "env": { "AUTH_HEADER": "Bearer <token>" } } } }
```

## Configuration (environment)

| Variable | Default | Meaning |
|---|---|---|
| `HAKDOC_VAULT` | `~/Documents/hakdoc-vault` | vault folder |
| `HAKDOC_HOST` / `HAKDOC_PORT` | `127.0.0.1` / `14296` | bind address |
| `HAKDOC_WEB_DIR` | `dist/web` | built client |
| `HAKDOC_FOLLOW_SYMLINKS` | off | allow symlinks that leave the vault |
| `HAKDOC_PROXY_ALLOW` | empty | private hosts the request proxy may reach |
| `HAKDOC_VAULT_NAME` | folder name | name the client shows for the vault |
| `HAKDOC_DATA_DIR` | `~/.local/share/hakdoc` (`/data` in the container) | server-side state that must not be in the vault: agent sessions and snapshots, stored secrets, the vault id |
| `ANTHROPIC_API_KEY` | unset | API key of the built-in agent; unset means the agent is "not configured". Never sent to a client |
| `HAKDOC_AGENT_PROVIDER` | unset | `anthropic` or `openai`: the provider new chats use when the owner has not chosen one in settings |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` when only a key is set | base URL of an OpenAI-compatible provider (for a local Ollama: `http://<host>:11434/v1`). Setting it, or `OPENAI_API_KEY`, configures the second provider. Read from the environment only |
| `OPENAI_API_KEY` | unset | key for that provider; a local server needs none. Never sent to a client |
| `HAKDOC_OPENAI_MODEL` | unset | the model to use with that provider when settings name none |
| `HAKDOC_MCP` | on | `off` removes the MCP endpoint |
| `HAKDOC_MCP_WRITES` | on | `off` makes the MCP endpoint read-only |
| `HAKDOC_MCP_TOKEN` | unset | fixed bearer token for the MCP endpoint (at least 16 characters); unset means one is minted and kept in the data directory |
| `TZ` | the container's (UTC) | the server's time zone; decides the day an external session is filed under |
| `ANTHROPIC_BASE_URL` | the Claude API | where the agent reaches the API, for an owner who routes it through a gateway |
| `HAKDOC_AGENT_MODEL` | unset | overrides `model` from the agent settings |
| `HAKDOC_AGENT_ENABLED` | on | `0` turns the agent off, whatever the settings say |
| `HAKDOC_AGENT_SETUP_FILE` / `HAKDOC_AGENT_SETUP_APPLY` | `~/hakdoc/.env` / `docker compose up -d` | the file and the command that `GET /api/agent/status` names in its setup steps while no key is configured (for a deployment laid out differently) |
| `HAKDOC_ALLOWED_HOSTS` | empty | extra host names the API answers to (loopback, IP addresses, single-label names and `*.ts.net` are always allowed; anything else is refused to stop DNS rebinding) |
