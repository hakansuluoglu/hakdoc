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

`GET /fs/file` responses are sandboxed (`Content-Security-Policy: sandbox`) so a
vault file can be shown as an image, audio, video or PDF but never runs as a page
on the app's origin.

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

## Configuration (environment)

| Variable | Default | Meaning |
|---|---|---|
| `HAKDOC_VAULT` | `~/Documents/hakdoc-vault` | vault folder |
| `HAKDOC_HOST` / `HAKDOC_PORT` | `127.0.0.1` / `14296` | bind address |
| `HAKDOC_WEB_DIR` | `dist/web` | built client |
| `HAKDOC_FOLLOW_SYMLINKS` | off | allow symlinks that leave the vault |
| `HAKDOC_PROXY_ALLOW` | empty | private hosts the request proxy may reach |
| `HAKDOC_VAULT_NAME` | folder name | name the client shows for the vault |
| `HAKDOC_ALLOWED_HOSTS` | empty | extra host names the API answers to (loopback, IP addresses, single-label names and `*.ts.net` are always allowed; anything else is refused to stop DNS rebinding) |
