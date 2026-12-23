# HakDoc

Your Markdown notes on your own server, opened from every device you own.

HakDoc is a small server that keeps a folder of Markdown files (a vault) and a web app that reads
and edits it. You run the server at home, reach it over your private network, and install the app
on a Mac, an iPhone or an iPad from the browser. There is no account, no cloud and no app store.

**Status: 2.0 alpha.** It runs and is tested in Chrome on a desktop-sized and a phone-sized
profile. It has not yet been run in Safari or on a real iPhone; see [What is not verified](#what-is-not-verified).

## What you get

- **One vault, every device.** The server is the only thing that touches the files. Changes made
  on one device, or directly in the folder, appear on the others. Edits made without a connection
  are queued and sent later; a conflict keeps both versions.
- **A full notes app.** Editor with live preview, reading view, file tree, bookmarks, quick
  switcher, command palette, search across the vault, backlinks, outline, tags, properties, graph,
  daily notes, templates, page previews, file recovery, themes and CSS snippets.
- **Community plugins.** The app implements the plugin interface that Obsidian plugins are written
  against, so plugins that are not marked desktop-only can be installed from the community list.
  The vault format is the same, so an existing vault opens as it is. What is tested is listed in
  [Plugins](#plugins).
- **Agents.** Your own agents (Claude Code or any MCP client) can read and edit the vault through
  a built-in MCP endpoint, with every change recorded and undoable in the app. A chat pane inside
  the app can use the Claude API or any provider that speaks the OpenAI chat format, including a
  local model.
- **Installable.** "Add to Home Screen" on iPhone and iPad, "Add to Dock" or "Install" on a Mac.
  The app starts from its cache and updates itself after a deploy.

HakDoc is an independent project. It is not affiliated with or endorsed by Obsidian, and contains
none of its code.

## Install on a home server

You need a machine that is always on (a Raspberry Pi 4 or 5 is enough) with Docker, and
[Tailscale](https://tailscale.com) on that machine and on your devices. HTTPS comes from Tailscale;
the server is never exposed to the internet.

From a checkout of this repository on your computer:

```sh
HAKDOC_SSH=<ssh name of the server> deploy/pi.sh
```

The script copies the source to `~/hakdoc/app` on the server, builds the image there, starts the
container on a loopback-only port and publishes it on your tailnet with `tailscale serve`. It
prints the address, which looks like `https://<machine>.<tailnet>.ts.net:8443`. Run the same
command again to update.

Everything lives in one folder on the server:

| Path | What it is |
|---|---|
| `~/hakdoc/vault/` | Your notes. Put an existing vault here. A deploy never overwrites it. |
| `~/hakdoc/data/` | Server state kept out of the vault: agent sessions, snapshots, the MCP token. |
| `~/hakdoc/.env` | Optional settings and keys. [deploy/env.example](deploy/env.example) lists every variable. |

Then open the address on each device and install the app:

- **iPhone, iPad:** Safari → Share → Add to Home Screen.
- **Mac:** Safari → File → Add to Dock, or Chrome → the install icon in the address bar.

## Security model

There is no login. Access control is your tailnet: whoever can reach the address can read and
change the vault, so do not publish it with Tailscale Funnel or a public reverse proxy. Within
that model the server still refuses requests from other web pages, confines every path to the
vault, and keeps plugin network requests away from private addresses unless you allow a host.
Details are in [design/server-api.md](design/server-api.md).

## Agents

**Your own agents, over MCP.** No API key is needed. The app's settings (Agent → Connect your
agents) show the endpoint address, the access token and the command that adds it to Claude Code.
The agent works with its own model and subscription. It can list, read, search, create and edit
notes; it cannot delete, run commands or reach the network through HakDoc. Set
`HAKDOC_MCP_WRITES=off` to make it read-only, or `HAKDOC_MCP=off` to turn the endpoint off.

**The built-in chat pane.** Put one of these in `~/hakdoc/.env` on the server and restart:

```sh
# Claude API
ANTHROPIC_API_KEY=...

# or any OpenAI-compatible provider, including a local model
OPENAI_BASE_URL=http://<host>:11434/v1
HAKDOC_OPENAI_MODEL=<model name>
```

Keys stay on the server; the browser never sees them. In "ask" mode every change is shown as a
diff and waits for you; in "auto" mode changes apply at once. Either way each turn can be undone.

## Plugins

Plugins and themes are installed from Settings → Community plugins / Appearance, as usual. The
app presents itself to plugins as a mobile device on every platform, because a browser has no
Node.js or Electron; plugins marked desktop-only are not offered.

These are run in the built app in real Chrome on both profiles by the conformance suite. The full
tables, with what was not checked, are in
[design/compat/conformance-report.md](design/compat/conformance-report.md).

| Plugin or theme | Tested |
|---|---|
| Dataview | Queries render and follow changes; tasks in results can be ticked. |
| Templater | Template insertion, prompts, create from template. No system commands (desktop-only). |
| Tasks | Queries, ticking, recurrence, the edit dialog. |
| Kanban | Boards open, cards are added and moved, the file follows. |
| Calendar | Month view, opening and creating daily notes. |
| Style Settings | Settings list, live changes, saved and restored. One known failure, in the report. |
| Copilot | Starts and its chat view works as a view. No model was called. |
| Voice | Commands, settings and player pane. Reading aloud needs a provider account. |
| Minimal (theme) | Restyles the app in dark and light. |

## What is not verified

- **Safari and real iPhones.** Everything was tested in Chrome, including the phone-sized profile.
  The on-screen keyboard, long press, the back swipe and the installed app window on iOS are built
  from documentation. [design/manual-checklist.md](design/manual-checklist.md) is the list to go
  through on a first real run.
- **Real model calls.** The agent is tested against recorded and fake providers only.
- **A real MCP client.** The endpoint was exercised with raw requests through the tailnet address
  (initialize and the tool list). Claude Code or another client has not been connected to it yet.
- **One security review.** The rule that keeps maths in a model's answer from loading remote
  content has tests of its own, but the independent adversarial review of it did not run.
- **Large vaults on a Pi.** Start-up with 3,000 notes was measured on a development machine.

## Development

Node 22 or newer.

```sh
npm install
npm run dev          # server on :14296 and the Vite dev server
npm run typecheck
npm test             # unit and integration tests (Vitest)
npm run test:e2e     # builds, then browser tests in Chrome (Playwright)
npm run conformance  # community plugins in the built app; needs the plugin files, see the report
```

| Folder | Contents |
|---|---|
| `server/` | Express server: vault files, change events, request proxy, agent, MCP endpoint. |
| `web/` | The app. `web/src/obsidian/` implements the plugin interface, `web/src/core/` the built-in features as internal plugins, `web/src/styles/` the stylesheet. |
| `shared/` | Code used by both: the Markdown parser, link resolution, the agent protocol. |
| `design/` | Architecture, server API, the agent, and the compatibility specifications. |
| `deploy/` | Docker Compose file, the deploy script, the environment template. |
| `test/` | Integration, browser, visual and conformance suites. |

Start with [design/architecture.md](design/architecture.md) and [design/seams.md](design/seams.md).

HakDoc 1.x was a macOS-only desktop app. It remains on the `main` branch and in the releases.

## License

MIT. See [LICENSE](LICENSE).
