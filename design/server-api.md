# Server API

The server is the only way to the vault folder. Everything is under `/api`.
Implementation: `server/`; tests: `server/test/`.

## Conventions

- **Paths** are vault-relative with forward slashes and no leading slash; the
  vault root is the empty string. `.` and `..` segments are rejected. Unicode is
  passed through untouched. Paths can never leave the vault (symlinks that point
  outside are refused unless `HAKDOC_FOLLOW_SYMLINKS=1`).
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

## Files — `/api/fs`

| Call | Request | Response |
|---|---|---|
| `GET /fs/tree` | — | `{ entries: Array<Stat & { path }> }` — every visible (non-dot) file and folder, parents before children |
| `GET /fs/list?path=` | — | `{ files: string[], folders: string[] }` — direct children as full vault paths, dot entries included |
| `GET /fs/stat?path=` | — | `{ stat: Stat \| null }` |
| `GET /fs/file?path=` | — | the bytes; headers `X-Hakdoc-Mtime`, `X-Hakdoc-Ctime`, `X-Hakdoc-Size`; supports `Range` |
| `PUT /fs/file?path=&mtime=&ctime=&ifMtime=` | raw bytes | `{ stat }` — atomic; creates parent folders; with `ifMtime` the write is refused (`ECONFLICT`) unless the file's current mtime equals it (`0` = must not exist) |
| `POST /fs/append?path=&mtime=` | raw bytes | `{ stat }` |
| `POST /fs/read-many` | `{ paths: string[] }` | `{ files: { [path]: { data, mtime, size } \| null } }` — UTF-8 text, for building the metadata index in few round trips |
| `POST /fs/mkdir` | `{ path }` | `{ stat }` — recursive |
| `POST /fs/rename` | `{ from, to }` | `{ stat }` — never overwrites (`EEXIST`) |
| `POST /fs/copy` | `{ from, to }` | `{ stat }` — never overwrites |
| `POST /fs/remove` | `{ path }` | `{ ok: true }` — one file, permanently |
| `POST /fs/rmdir` | `{ path, recursive }` | `{ ok: true }` |
| `POST /fs/trash` | `{ path }` | `{ trashedTo }` — moves into the vault's `.trash/`, never clobbering |
| `POST /fs/search` | `{ query, caseSensitive?, limit? }` | `{ results: Array<{ path, nameMatch, matches: Array<{ line, col, text }> }>, truncated }` — all space-separated terms must occur in a file |
| `POST /fs/search` | `{ terms: string[] }` (1 to 30 non-empty strings) | `{ files: Array<[path, mask]>, indexed }` — the search view's first pass: every note or canvas (`.md`, `.canvas`, up to 2 MB) whose text contains at least one term, with bit `i` of `mask` set when `terms[i]` occurs. Text and terms are compared case- and diacritic-insensitively (`shared/text/fold.ts`, the function the page matches with). Answered from an in-memory index of the folded text that follows the watcher and this API's own writes; `indexed` is the number of files it covers. File names are not looked at: the client has the tree |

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
A rename arrives as a `delete` followed by a `create`.

## Cross-origin HTTP for plugins — `POST /api/request`

Backs the plugin API's `requestUrl`.

Request: `{ url, method?, headers?, body? }` where `body` is base64.
Response: HTTP 200 with content type `application/vnd.hakdoc.proxied`; the body
is one JSON line `{ status, headers }`, a `\n`, then the upstream body bytes
(streamed, already decompressed). Transport failures are `502 EUPSTREAM`.

Targets in private, loopback, link-local or tailnet address space are refused
(`403`) unless listed in `HAKDOC_PROXY_ALLOW` (comma-separated `host` or
`host:port`), which is how a local model server is made reachable.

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
| `GET /status` | — | `{ enabled, keyConfigured, storage: 'ok' \| 'unavailable', provider, model, effort, writeMode, models, limits: { maxOutputTokensPerTurn, maxIterations }, setup? }`; `setup` (`{ envVar, file, apply }`) only while no key is configured |
| `POST /status/verify` | — | `{ ok: true }` or `{ ok: false, reason: 'invalid_api_key' \| 'permission_denied' \| 'model_not_found' \| 'network' }`; one model lookup, no tokens spent |
| `GET /settings` | — | the settings object (agent.md section 6.3) as stored |
| `PUT /settings` | partial settings | merged, validated, saved, returned. Unknown fields are kept. There is no key field, and one is refused |

### Sessions

| Call | Request | Response |
|---|---|---|
| `GET /sessions` | — | `{ sessions: Array<{ id, title, createdAt, updatedAt, model, running, archived }> }`, newest first |
| `POST /sessions` | `{ model?, effort?, writeMode? }` | `{ session }` (as above plus `effort`, `writeMode`, `lastSeq`). The system prompt and the tool list are frozen here |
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
| `ANTHROPIC_BASE_URL` | the Claude API | where the agent reaches the API, for an owner who routes it through a gateway |
| `HAKDOC_AGENT_MODEL` | unset | overrides `model` from the agent settings |
| `HAKDOC_AGENT_ENABLED` | on | `0` turns the agent off, whatever the settings say |
| `HAKDOC_AGENT_SETUP_FILE` / `HAKDOC_AGENT_SETUP_APPLY` | `~/hakdoc/.env` / `docker compose up -d` | the file and the command that `GET /api/agent/status` names in its setup steps while no key is configured (for a deployment laid out differently) |
| `HAKDOC_ALLOWED_HOSTS` | empty | extra host names the API answers to (loopback, IP addresses, single-label names and `*.ts.net` are always allowed; anything else is refused to stop DNS rebinding) |
