# Manual checklist: first run on a real iPhone and a real Mac

The app shell (installation, offline start, updates, touch behaviour, the keyboard) is tested
automatically in Chrome, on a desktop profile and a phone-sized touch profile
(`test/e2e/shell.spec.ts`). **Safari's engine could not be run in that environment**, and neither
could a browser's own shortcut handling or a truly installed app window. Everything below is what
those tests cannot see. Each item says what to do, what should happen, and where the code is if it
does not.

Deploy first (`deploy/pi.sh`), then use the `https://…ts.net:8443` address it prints.

## 1. Installing

| # | Do | Expect |
|---|---|---|
| 1.1 | iPhone: open the address in Safari → Share → **Add to Home Screen**. | The sheet proposes the name "HakDoc" and the dark tile with the two orange chevrons, with corners rounded by iOS and no black or white fringe. |
| 1.2 | Open it from the home screen. | No Safari toolbar. A dark launch screen with the icon, then "Starting…", then the app. No white flash in between. If the launch screen is white on a dark-theme phone, say so: iOS wants one launch image per screen size (`apple-touch-startup-image`), which is not shipped. |
| 1.3 | Mac, Safari: File → **Add to Dock**. Mac, Chrome: the install icon at the right end of the address bar. | An app window without address bar; title bar in the colour of the tab strip, in both themes. Dock icon is the same tile. |
| 1.4 | Mac, installed app: click the Dock icon while the app is open. | The existing window comes forward (Chrome honours `launch_handler: focus-existing`; Safari always does). |

Code: `web/index.html`, `web/public/manifest.webmanifest`, `tools/icons/render.mjs`.

## 2. iPhone: the status bar and the notch

The page asks for `black-translucent`: the app is drawn under the status bar and iOS draws the
clock and battery in **white**, whatever the theme.

| # | Do | Expect |
|---|---|---|
| 2.1 | Dark theme, portrait. | Clock readable; the header pills sit below the notch / Dynamic Island, not under it. |
| 2.2 | Light theme. | A dark strip exactly as tall as the status bar, so the white clock stays readable (`.hakdoc-statusbar-scrim`). If you would rather have a plain light status bar with black text, change the meta tag in `web/index.html` to `default`, reinstall, and tell us: the two cannot be switched at run time. |
| 2.3 | Landscape. | Nothing is hidden behind the notch on the left or right; the navigation pill clears the home indicator. |

## 3. iPhone: touch

| # | Do | Expect |
|---|---|---|
| 3.1 | Press and hold a file in the file list, a tab card, a link in the reading view, for about half a second. | The context menu comes up as a sheet while the finger is still down. Lifting the finger does **not** close it and does not activate what was pressed. No Safari callout, no magnifier. |
| 3.2 | Press and hold a word inside the editor, and inside a text field. | The system's own behaviour: caret loupe / word selection. No app menu. |
| 3.3 | Press, then move the finger more than a few millimetres. | Scrolling; no menu. |
| 3.4 | Double-tap on app chrome and on note text; pinch anywhere. | No page zoom. (The text size is a setting.) |
| 3.5 | Pull down at the top of a note, and drag on the header or the navigation pill. | The note bounces inside its own pane; the app frame does not move, and nothing reloads. |
| 3.6 | Tap into the quick switcher, the search field, a property value, a settings text field. | The page does not zoom in. |

Code: `web/src/shell/long-press.ts` (delay 500 ms, 10 px slop), `gestures.ts`,
`web/src/styles/core/shell.css`.

## 4. iPhone: the keyboard

| # | Do | Expect |
|---|---|---|
| 4.1 | Open a long note, tap near the bottom of the screen. | The keyboard comes up, the formatting toolbar sits directly on top of it, the caret is visible above the toolbar, and the header is still at the top of the screen (the page has not been pushed up). |
| 4.2 | Type until the caret reaches the toolbar. | The note scrolls; the caret never goes under the toolbar or the keyboard. |
| 4.3 | Dismiss the keyboard. | The layout returns to full height without a gap or a jump at the bottom. |
| 4.4 | Open the command palette or the quick switcher. | The input and the results are above the keyboard. |
| 4.5 | iPad with a hardware keyboard. | No toolbar gap at the bottom; shortcuts work. |

Code: `web/src/shell/keyboard.ts`, `web/src/obsidian/ui/viewport.ts`, `body.mod-soft-keyboard` in
`shell.css`. This is the item most likely to need a second pass: Safari's keyboard does not resize
the page, and the behaviour was built from the documented `visualViewport` model, not observed.

## 5. iPhone: going back

The app keeps one extra history entry so that "back" stays inside it.

| # | Do | Expect |
|---|---|---|
| 5.1 | Open settings (or any dialog), then swipe from the left screen edge. | The dialog closes. Again with a menu, the tab switcher, an open drawer: each swipe closes one layer. |
| 5.2 | With nothing open, after following a link from note A to note B: swipe back. | Note A. |
| 5.3 | Watch the swipe animation itself. | iOS slides in a snapshot of the "previous page" during the gesture. It may show a stale picture of the app for a moment; if that looks wrong, the alternative is to give up the back swipe in the installed app. |
| 5.4 | Swipe from the left edge to **open the left drawer**. | Conflict to check: the same edge now also means "back". With nothing to go back to the drawer should open; with history, iOS may take the gesture. Tell us which feels right; the drawer has its header button either way. |
| 5.5 | Safari tab (not installed): the toolbar's back button with nothing open and no note history. | Leaves the app, like any page. |

Code: `web/src/shell/history-back.ts`. Also unverified in **Chrome on a Mac with the real Back
button**: Chrome skips history entries that a page added without a user gesture. The guard entry
is added on the first click or key press for that reason; the test can only drive history through
the automation interface.

## 6. Offline, sync, updates

| # | Do | Expect |
|---|---|---|
| 6.1 | Turn Tailscale off, open the installed app. | "The HakDoc server cannot be reached", with **Try again**. Not a blank page and not Safari's error page. |
| 6.2 | Turn Tailscale on again and return to the app. | It opens by itself within a few seconds. |
| 6.3 | With a note open, turn on airplane mode and keep typing. | The header's cloud turns into a crossed cloud with a count. Tap it: the note is listed under "Changes on this device". |
| 6.4 | Airplane mode off. | The count goes away within seconds; the text is on the server. |
| 6.5 | Edit the same note offline on the phone and online on the Mac, then reconnect the phone. | A notice with **Open both**; the phone shows the note and "… (conflict date time)" as two tabs. On the Mac the same case opens them side by side. |
| 6.6 | Type, and within a second switch to another app. | The last words are on the server (the app saves when it goes to the background). |
| 6.7 | Deploy a change while the app is open on both devices. | "A new version of HakDoc is ready." appears without anything reloading. **Reload** switches over; unsaved text is saved first. |
| 6.8 | Leave the phone unused for a week or more, then open the app offline. | It should still open. iOS can evict the storage of rarely used web apps; if the app starts with Safari's error page instead, tell us. Queued offline changes live in the same storage. |

Code: `web/public/sw.js`, `web/src/shell/service-worker.ts`, `splash.ts`, `sync-status.ts`,
`sync-panel.ts`, `conflicts.ts`.

## 7. Mac: shortcuts the browser keeps for itself

Automation injects keys below the browser's own shortcut layer, so which keys a browser lets
through could not be observed. The table is what the browsers document; please confirm.

| Shortcut | Browser tab | Installed app | In-tab alternative |
|---|---|---|---|
| ⌘T new tab | browser's | expected to work in Chrome's app window; check in Safari's | ⌃⌥T |
| ⌘W close tab | browser's (closes the browser tab) | Chrome's app window is expected to pass it to the app; Safari's is expected to close the window | ⌃⌥W |
| ⌘N new note | browser's (new window) | same expectation as ⌘W | ⌃⌥N |
| ⌘⇧T reopen closed tab | browser's | expected to work | ⌃⌥⇧T |
| ⌘1 … ⌘9 go to tab | Chrome passes them to the page; Safari uses them for its own tabs | expected to work | ⌃⌥1 … ⌃⌥9 |
| ⌃Tab / ⌃⇧Tab next / previous tab | browser's | expected to work | ⌃⌥Page Down / ⌃⌥Page Up (on a laptop: fn with ⌃⌥↓ / ⌃⌥↑) |
| ⌘Q, ⌘H, ⌘M, ⌘Tab, ⌘Space | never reach any page | never | none |

In a tab the alternative is the shortcut shown in menus and in the command palette; in the
installed app the reference shortcut is shown. Both are always active, and both can be rebound in
Settings → Hotkeys. `⌃⌥` is VoiceOver's modifier: with VoiceOver on, rebind.

If ⌘W closes the installed app's window while a note has text typed in the last two seconds, that
text may not reach the server: the save starts when the window goes away, but a request that is
still in flight when a window closes is dropped unless it is sent with `keepalive`, which the
client's requests are not yet. Check: type a word, press ⌘W at once, reopen.

Code: `web/src/shell/hotkeys.ts`, `display-mode.ts`.
