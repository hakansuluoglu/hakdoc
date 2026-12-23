# Core plugins

A core feature (file explorer, search, quick switcher, daily notes, …) is an *internal plugin*: an
ordinary `Plugin` subclass written against the same public API community plugins use. If a feature
needs something the API does not offer, fix the API layer; do not reach around it.

## The file

`web/src/core/<id>/index.ts` default-exports one `InternalPluginDefinition`:

```ts
import { Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';

class OutlinePlugin extends Plugin {
  async onload(): Promise<void> {
    this.registerView('outline', (leaf) => new OutlineView(leaf));
    this.addCommand({ id: 'open', name: 'Show outline', callback: () => this.reveal() });
    this.app.workspace.onLayoutReady(() => this.ensureLeaf());
  }
}

const definition: InternalPluginDefinition = {
  id: 'outline',
  name: 'Outline',
  description: 'Shows the headings of the current note.',
  defaultOn: true,
  create: (app, manifest) => new OutlinePlugin(app, manifest),
};
export default definition;
```

Nothing else has to be edited: the composition module collects the definitions with
`import.meta.glob('./core/*/index.ts', { eager: true })`, sorted by id.

## Rules

- **`id` is one of the reference ids** (`CorePluginId` in `obsidian/internal.ts`), so
  `core-plugins.json` stays interchangeable and plugins that look a core plugin up by id find it.
  `defaultOn` must match `CorePluginDefaultOnId`.
- **HakDoc's own core plugins.** A feature the reference app does not have (the agent) is still a
  core plugin, with an id from `HakdocCorePluginId`: always prefixed `hakdoc-`, so it cannot collide
  with a reference id or a community plugin, and on by default. Its switch is one more key in
  `core-plugins.json` and its options are `<configDir>/<id>.json`; if another app drops the key,
  the plugin is simply on again (seams Decision 30). Everything else in this file applies
  unchanged.
- **`create` runs once at start-up, whether or not the plugin is enabled.** It only constructs the
  instance: no DOM, no requests, no workspace, no file tree. `onload` runs when the plugin is
  switched on, `onunload` when it is switched off; both can happen many times in one session.
- **`onload` runs before the vault is populated and before the layout exists**, exactly as for a
  community plugin: `vault.getFiles()` is `[]`, `workspace.layoutReady` is `false`, the splits are
  `null`. Register views, commands and events in `onload`; do everything that needs files or
  leaves inside `workspace.onLayoutReady(...)`. Every enabled core plugin has finished `onload`
  before the first community plugin is evaluated.
- **Use the registration methods** (`registerView`, `addCommand`, `addRibbonIcon`,
  `addStatusBarItem`, `addSettingTab`, `registerEvent`, `registerObsidianProtocolHandler`, …) so
  that switching the plugin off undoes everything. Do not register a view type or file extension
  an acceptance-set community plugin registers; a duplicate makes that plugin's `onload` throw.
- **Command ids**: `addCommand({ id: 'open' })` becomes `<core id>:open` and the name gets the
  plugin name as a prefix, like for any plugin. Where the reference uses another id (for example
  `daily-notes` for "Open today's daily note"), register that command through
  `this.app.commands.addCommand(...)` and remove it with `this.register(() =>
  this.app.commands.removeCommand(id))`.

## Settings

Options live in `<configDir>/<id>.json` (same shape as the reference, see
`design/compat/vault-format.md` §1.7 and §6).

- `this.options` on the instance is always an object. The manager assigns `{}` at registration and
  replaces it with the parsed file right before `onload` (seams decisions 11 and 24). Third-party
  plugins read it as `app.internalPlugins.plugins[id].instance.options`, so keep it up to date:
  after changing a value, assign into `this.options` and call `this.saveData(this.options)`.
- `loadData()` / `saveData(data)` read and write that same file (the manifest has no `dir`).
- When another client changes the file, the manager replaces `options` and calls the instance's
  optional `onExternalSettingsChange()`.
- A settings tab is a `PluginSettingTab`; `this.addSettingTab(new MyTab(this.app, this))` files it
  under "Core plugins" in the settings sidebar. Prefer `getSettingDefinitions()` over a hand-written
  `display()`: declared settings are searchable. Override `getControlValue` / `setControlValue` to
  bind the controls to `this.plugin.options`.

## Members other plugins rely on

Third-party plugins call methods on some core plugin instances and read their fields
(`CorePluginInstanceMembers` in `obsidian/internal.ts`): `daily-notes` and `templates` options,
`global-search.openGlobalSearch(query)`, `bookmarks.items`, `bases.registerView(id, registration)`.
A core plugin that exists must provide its row of that table.

## Tests

Unit tests sit next to the code. `web/src/obsidian/plugin/testing/harness.ts` boots a whole `App`
on fakes: pass the definition as `corePlugins: [definition]` to `createTestApp` and assert on what
the plugin registered.
