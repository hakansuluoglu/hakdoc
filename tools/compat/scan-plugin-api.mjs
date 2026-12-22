#!/usr/bin/env node
// scan-plugin-api.mjs — static survey of what an Obsidian community plugin / theme asks of its host.
//
// Plain Node ESM, no dependencies. Works on bundled, minified main.js files by
//   1. lexing the bundle (strings, templates, comments and regex literals are masked out,
//      function scopes and their declared names are tracked), then
//   2. running pattern heuristics over the masked code.
// It is a survey tool, not a parser: see "Known blind spots" in design/compat/plugin-surface.md.
//
// Usage:
//   node tools/compat/scan-plugin-api.mjs [options] <plugin-or-theme-dir>...
//     --out <dir>        where <id>.json and merged.json are written (default: .research/plugins/_scan)
//     --dts <file>       obsidian.d.ts used for the "is it in the public typings" cross-check
//                        (default: node_modules/obsidian/obsidian.d.ts)
//     --host-css <file>  optional stylesheet of the host app; used only to split class / variable
//                        names into "host-defined" and "plugin-own"
//     --samples          include short source contexts for unverified hits (keep the output private)
//     --quiet            no per-plugin summary on stdout
// A directory is a plugin when it has manifest.json + main.js, a theme when it has theme.css.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

// ───────────────────────────────────────────────────────────────────────────── constants

const KEYWORDS = new Set(('break case catch class const continue debugger default delete do else export extends ' +
  'finally for function if import in instanceof let new return super switch this throw try typeof var void ' +
  'while with yield await null true false').split(' '));
const REGEX_AFTER_KW = new Set('return typeof instanceof in new delete void throw case do else yield await'.split(' '));
const CONTROL_HEADS = new Set(['if', 'for', 'while', 'switch', 'with']);

const NODE_BUILTINS = new Set(('assert async_hooks buffer child_process cluster console constants crypto dgram ' +
  'diagnostics_channel dns domain events fs fs/promises http http2 https inspector module net os path path/posix ' +
  'path/win32 perf_hooks process punycode querystring readline repl stream stream/promises stream/web ' +
  'string_decoder sys timers timers/promises tls trace_events tty url util util/types v8 vm wasi worker_threads zlib').split(' '));

// Sub-objects of `app` that are matched on any receiver (`x.vault.read(...)`).
const APP_SUBOBJECTS = ['vault', 'workspace', 'metadataCache', 'fileManager', 'internalPlugins', 'customCss'];
// Sub-objects whose names are too common to match on any receiver; matched only behind `app.` or when the
// next member is one of the listed (undocumented, commonly used) names.
const APP_SUBOBJECTS_GUARDED = {
  plugins: ['plugins', 'getPlugin', 'enabledPlugins', 'manifests', 'enablePlugin', 'disablePlugin', 'enablePluginAndSave',
    'disablePluginAndSave', 'loadPlugin', 'unloadPlugin', 'loadManifests', 'installPlugin', 'uninstallPlugin', 'isEnabled',
    'checkForUpdates', 'updates', 'requestSaveConfig', 'getPluginFolder'],
  commands: ['commands', 'editorCommands', 'executeCommandById', 'executeCommand', 'findCommand', 'listCommands', 'removeCommand'],
  setting: ['open', 'close', 'openTabById', 'openTab', 'activeTab', 'pluginTabs', 'settingTabs', 'lastTabId', 'addSettingTab',
    'removeSettingTab', 'tabContentContainer'],
};
// d.ts class used to decide "public or not" for the first member after each sub-object.
const SUBOBJECT_CLASS = { app: "App", vault: "Vault", workspace: "Workspace", metadataCache: "MetadataCache",
  fileManager: "FileManager", "vault.adapter": "DataAdapter", "workspace.activeEditor": "MarkdownFileInfo", "workspace.activeLeaf": "WorkspaceLeaf" };

// Method names whose first string-literal argument is recorded (smoke tests and host tables are built from these).
const LITERAL_ARG_METHODS = ['registerMarkdownCodeBlockProcessor', 'registerView', 'registerExtensions', 'getLeavesOfType',
  'detachLeavesOfType', 'getConfig', 'setConfig', 'getPluginById', 'getEnabledPluginById', 'getPlugin', 'executeCommandById',
  'addRibbonIcon', 'registerObsidianProtocolHandler', 'loadLocalStorage', 'saveLocalStorage', 'openTabById',
  'registerHoverLinkSource', 'addIcon', 'getIcon', 'requireApiVersion', 'enablePlugin', 'disablePlugin', 'getViewsOfType',
  'registerBasesView', 'registerCliHandler'];

// Receiver-agnostic probes for well-known members that are NOT in the public typings.
const INTERNAL_NAME_PROBES = ['getConfig', 'setConfig', 'executeCommandById', 'getPluginById', 'getEnabledPluginById',
  'openTabById', 'showInFolder', 'openWithDefaultApp', 'getObsidianUrl', 'appId', 'viewRegistry', 'embedRegistry',
  'foldManager', 'hotkeyManager', 'dragManager', 'mobileToolbar', 'statusBar', 'emulateMobile', 'setTheme', 'getTheme',
  'enabledSnippets', 'requestLoadSnippets', 'requestLoadTheme', 'setCssEnabledStatus', 'rebuildView', 'sourceMode',
  'previewMode', 'currentMode', 'editMode', 'cmEditor', 'tabHeaderEl', 'tabHeaderInnerTitleEl', 'tabHeaderInnerIconEl',
  'registerCodeMirror', 'iterateCodeMirrors', 'getCodeMirror', 'openPopoutLeaf', 'getDropLocation', 'handleDrop',
  'editorSuggest', 'isAttached', 'updateOptions', 'getAvailablePath', 'getAvailablePathForAttachments', 'getMarkdownNewFileParent',
  'getFileCache', 'getCachedFiles', 'getTags', 'getBacklinksForFile', 'getLinkSuggestions', 'getLinks', 'uniqueFileLookup',
  'initialized', 'onCleanCache', 'fileCache', 'metadataCache_', 'workerResolve', 'computeFileMetadataAsync',
  'getTypeByExtension', 'getViewCreatorByType', 'viewByType', 'typeByExtension', 'registerViewWithExtensions',
  'unregisterView', 'unregisterExtensions', 'isExtensionRegistered', 'openLinkText', 'setViewData', 'getViewData',
  'reconcileFile', 'reconcileDeletion', 'reconcileFolderCreation', 'fsPromises', 'basePath', 'getBasePath', 'getFullPath',
  'getFullRealPath', 'getResourcePath', 'isMobile', 'loadLocalStorage', 'saveLocalStorage', 'openSettings', 'closeSettings',
  'newTab', 'activeLeaf', 'activeTabGroup', 'recordHistory', 'requestSaveLayout', 'pushUndoHistory', 'getAllPropertyInfos',
  'metadataTypeManager', 'getPropertyInfo', 'setType', 'getAssignedWidget', 'registeredTypeWidgets', 'dom', 'workspaceEl',
  'titlebarEl', 'ribbonCollapseButtonEl', 'leftRibbon', 'rightRibbon', 'floatingSplit', 'isShown', 'setCollapsed',
  'nativeMenus', 'setUseNativeMenu', 'dom_', 'items', 'cmView', 'lineWrapping', 'getClickableTokenAt', 'triggerOnKeyDown',
  'containerEl', 'titleEl', 'headerEl', 'actionsEl', 'inlineTitleEl', 'backButtonEl', 'forwardButtonEl', 'moreOptionsButtonEl',
  "allProperties", "canAcceptExtension", "onPaneMenu", "leaf", "app", "manifest", "cm", "_loaded", "_children", "_events"];

const BROWSER_API_PATTERNS = [
  ['localStorage', /(?<![\w$])localStorage\b/g],
  ['sessionStorage', /(?<![\w$])sessionStorage\b/g],
  ['indexedDB', /(?<![\w$])indexedDB\b/g],
  ['caches (Cache Storage)', /(?<![\w$.])caches\s*\.\s*(?:open|match|delete|keys)\b/g],
  ['navigator.clipboard', /navigator\s*\.\s*clipboard\b/g],
  ['navigator.mediaDevices', /navigator\s*\.\s*mediaDevices\b/g],
  ['navigator.mediaSession', /navigator\s*\.\s*mediaSession\b/g],
  ['navigator.serviceWorker', /navigator\s*\.\s*serviceWorker\b/g],
  ['navigator.userAgent', /navigator\s*\.\s*userAgent\b/g],
  ['navigator.platform', /navigator\s*\.\s*platform\b/g],
  ['navigator.language(s)', /navigator\s*\.\s*languages?\b/g],
  ['navigator.onLine', /navigator\s*\.\s*onLine\b/g],
  ['navigator.wakeLock', /navigator\s*\.\s*wakeLock\b/g],
  ['navigator.share', /navigator\s*\.\s*share\b/g],
  ['fetch()', /(?<![\w$.])fetch\s*\(/g],
  ['window.fetch / globalThis.fetch', /(?:window|globalThis|self)\s*\.\s*fetch\b/g],
  ['XMLHttpRequest', /(?<![\w$])XMLHttpRequest\b/g],
  ['WebSocket', /(?<![\w$])WebSocket\b/g],
  ['EventSource', /(?<![\w$])EventSource\b/g],
  ['Notification', /(?<![\w$.])Notification\s*[.(]|new\s+Notification\b/g],
  ['AudioContext', /(?<![\w$])(?:webkit)?AudioContext\b/g],
  ['MediaSource', /(?<![\w$])(?:Managed)?MediaSource\b/g],
  ['MediaRecorder', /(?<![\w$])MediaRecorder\b/g],
  ['new Audio() / HTMLAudioElement', /new\s+Audio\b|(?<![\w$])HTMLAudioElement\b/g],
  ['speechSynthesis', /(?<![\w$])speechSynthesis\b|(?<![\w$])SpeechSynthesisUtterance\b/g],
  ['SpeechRecognition', /(?<![\w$])(?:webkit)?SpeechRecognition\b/g],
  ['crypto.subtle', /crypto\s*\.\s*subtle\b/g],
  ['crypto.getRandomValues', /crypto\s*\.\s*getRandomValues\b/g],
  ['crypto.randomUUID', /crypto\s*\.\s*randomUUID\b/g],
  ['Worker', /new\s+Worker\b/g],
  ['SharedWorker', /new\s+SharedWorker\b/g],
  ['WebAssembly', /(?<![\w$])WebAssembly\b/g],
  ['URL.createObjectURL', /URL\s*\.\s*createObjectURL\b/g],
  ['Blob', /new\s+Blob\b/g],
  ['FileReader', /(?<![\w$])FileReader\b/g],
  ['showOpenFilePicker / showSaveFilePicker', /(?<![\w$])show(?:Open|Save)FilePicker\b|showDirectoryPicker\b/g],
  ['IntersectionObserver', /(?<![\w$])IntersectionObserver\b/g],
  ['ResizeObserver', /(?<![\w$])ResizeObserver\b/g],
  ['MutationObserver', /(?<![\w$])MutationObserver\b/g],
  ['requestAnimationFrame', /(?<![\w$])requestAnimationFrame\b/g],
  ['requestIdleCallback', /(?<![\w$])requestIdleCallback\b/g],
  ['structuredClone', /(?<![\w$.])structuredClone\s*\(/g],
  ['BroadcastChannel', /(?<![\w$])BroadcastChannel\b/g],
  ['MessageChannel', /(?<![\w$])MessageChannel\b/g],
  ['OffscreenCanvas', /(?<![\w$])OffscreenCanvas\b/g],
  ['document.execCommand', /\.\s*execCommand\s*\(/g],
  ['window.open', /(?:window|activeWindow)\s*\.\s*open\s*\(/g],
  ['history.pushState/replaceState', /history\s*\.\s*(?:push|replace)State\b/g],
  ['matchMedia', /(?<![\w$])matchMedia\b/g],
  ['getComputedStyle', /(?<![\w$])getComputedStyle\b/g],
  ['document.styleSheets', /\.\s*styleSheets\b/g],
  ['CSSStyleSheet / adoptedStyleSheets', /(?<![\w$])CSSStyleSheet\b|adoptedStyleSheets\b/g],
  ['customElements', /(?<![\w$])customElements\b/g],
  ['attachShadow (Shadow DOM)', /\.\s*attachShadow\s*\(/g],
  ['DOMParser', /(?<![\w$])DOMParser\b/g],
  ['XMLSerializer', /(?<![\w$])XMLSerializer\b/g],
  ['TextDecoder/TextEncoder', /(?<![\w$])Text(?:De|En)coder\b/g],
  ['AbortController', /(?<![\w$])AbortController\b/g],
  ['ReadableStream', /(?<![\w$])ReadableStream\b/g],
  ['CompressionStream', /(?<![\w$])(?:De)?[Cc]ompressionStream\b/g],
  ['performance.now', /performance\s*\.\s*now\b/g],
  ['document.fonts / FontFace', /document\s*\.\s*fonts\b|(?<![\w$])FontFace\b/g],
  ['eval()', /(?<![\w$.])eval\s*\(/g],
  ['new Function()', /new\s+Function\s*\(|(?<![\w$.])Function\s*\(\s*["'`]/g],
  ['AsyncFunction constructor', /Object\s*\.\s*getPrototypeOf\s*\(\s*async\s+function/g],
  ['document.createElement("script")', /createElement\s*\(\s*["']script["']/g],
  ['document.createElement("style")', /createElement\s*\(\s*["']style["']/g],
  ['document.createElement("iframe")', /createElement\s*\(\s*["']iframe["']/g],
  ['document.createElement("webview")', /createElement\s*\(\s*["']webview["']/g],
  ['process.* (Node global)', /(?<![\w$.])process\s*\.\s*(?:platform|env|versions|cwd|argv|nextTick|arch|pid|stdout|stderr|stdin|hrtime|on|exit|kill)\b/g],
  ['Buffer (Node global)', /(?<![\w$.])Buffer\s*\.\s*(?:from|alloc|concat|isBuffer|byteLength)\b/g],
  ['__dirname / __filename', /(?<![\w$.])__(?:dirname|filename)\b/g],
  ['global.* (Node global)', /(?<![\w$.])global\s*\.\s*[A-Za-z_$]/g],
  ['window.require / globalThis.require', /(?:window|globalThis|self)\s*\.\s*require\b/g],
  ['window.electron / electronWindow', /(?<![\w$])electronWindow\b|window\s*\.\s*electron\b/g],
];

// Names from the typings' prototype extensions that also exist natively or are too generic to trust on a name match.
const AMBIGUOUS_PROTO_NAMES = new Set(["find", "contains", "remove", "on", "off", "trigger", "toggle", "show", "hide",
  "first", "last", "format", "doc", "win", "targetNode", "instanceOf", "findLastIndex", "unique", "shuffle", "indexOf", "startsWith",
  "endsWith", "innerWidth", "innerHeight", "touchType", "insertAfter", "_EVENTS"]);
// Interfaces in the typings' `declare global` block that extend built-in prototypes (the rest are option bags).
const PROTO_INTERFACES = new Set(["Node", "Element", "HTMLElement", "SVGElement", "Document", "DocumentFragment", "Array", "String",
  "Event", "UIEvent", "Touch", "ObjectConstructor", "ArrayConstructor", "StringConstructor", "NumberConstructor", "Math"]);
const GENERIC_MEMBER_NAMES = new Set(('get set on off add remove has delete clear open close load unload show hide focus blur ' +
  'name path type id parent children value text start end from to line ch file view state app data key keys values ' +
  'length size map filter find forEach push pop then catch finally toString constructor register update render ' +
  'equals compare match test read write create copy rename exists list stat mkdir trash process append modify ' +
  'position offset title icon scope vault source target range result results query items item content display ' +
  'callback handler error message code status headers body url method json arrayBuffer extension basename ' +
  'mode active disabled checked selected visible width height top left right bottom x y index count limit ' +
  'containerEl contentEl el dom isEmpty toggle select onClick onChange click change input submit reset cut paste ' +
  'undo redo exec init destroy dispose reload refresh save restore plugin plugins settings manifest version author ' +
  'description hotkeys modifiers editor leaf root trigger tryTrigger frontmatter headings links embeds tags sections ' +
  'blocks lists heading level link original displayText alias task original prefix query score matches cursor anchor ' +
  'head selection selections changes origin setValue getValue setDisabled setPlaceholder onload onunload getState setState ' +
  'onOpen onClose getName detach attach collapse expand hover clientX clientY subpath hash info group direction ' +
  'ctime mtime day inline replace insert print total loaded sort getText setText lang label min max step tooltip ' +
  'href src side then tab space move tap pinned working isSelf parse stringify duration date time number string ' +
  'renderTo isTruthy looseEquals getType onRender entries properties formulas order filters views setTitle setIcon ' +
  'setChecked setSection setSubmenu setWarning setDisabled setIsLabel getSelection setSelection hasFocus getLine ' +
  'lineCount lastLine getRange somethingSelected wordAt offsetToPos posToOffset refresh then scrollTo getCursor setCursor').split(/\s+/));

// ───────────────────────────────────────────────────────────────────────────── small helpers

const D = () => Object.create(null); // dictionaries are keyed by names found in plugins ("constructor", "toString", ...)
const inc = (map, key, by = 1) => { map[key] = (map[key] || 0) + by; };
const fromPairs = (pairs) => { const o = D(); for (const [k, v] of pairs) o[k] = v; return o; };
const sortObj = (o) => fromPairs(Object.entries(o).sort((a, b) =>
  (typeof b[1] === "number" ? b[1] - a[1] : (b[1].count ?? 0) - (a[1].count ?? 0)) || (a[0] < b[0] ? -1 : 1)));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isIdStart = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36 || c === 92 || c > 127;
const isIdPart = (c) => isIdStart(c) || (c >= 48 && c <= 57);
const isWs = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 11 || c === 12 || c === 0xfeff || c === 0xa0 || c === 0x2028 || c === 0x2029;

// ───────────────────────────────────────────────────────────────────────────── JS lexer

/**
 * Lex a JS bundle.
 * kind[i]: 0 code (string/template delimiters stay code), 1 comment, 2 string body, 3 template text, 4 regex literal.
 * fns: function-like scopes in source order { start, end, parent, decl:Set, name, cls, exprStart, kind, iife }.
 */
export function lexJs(src, watch = null) {
  const n = src.length;
  const kind = new Uint8Array(n);
  const fns = [];
  const classes = [];
  const stack = [];              // open scopes: { t:'brace'|'arrow', k, fn, mark, cls }
  const parens = [];
  const ternary = [];            // nest levels of open `?`
  const pendingClass = [];       // { nest, pos, name }
  const topDecl = new Set();
  const idCounts = new Map();
  const propCounts = new Map();
  const requires = [];           // { pos, argPos, fn, via, inTry, inTrySameFn, dynamicImport }
  const zcalls = [];             // zero-argument calls of plain identifiers: [name, fn]
  const watchHits = [];          // occurrences of watched identifiers (candidate globals): [name, pos]
  const strTokens = new Map();   // class-like tokens seen inside string literals
  const cssVarRefs = new Map();  // var(--x) inside string literals / templates
  const cssVarDefs = new Map();  // --x: inside string literals / templates (CSS-in-JS)
  const cssVarBare = new Map();  // string literal that is exactly "--x"
  const health = { unbalancedClose: 0, openAtEof: 0, regexFallback: 0, unterminated: 0 };

  let curFn = -1, nest = 0, lastParen = null, prev = null, prev2 = null, decl = null, i = 0;

  const declare = (name, fn = curFn) => { (fn < 0 ? topDecl : fns[fn].decl).add(name); };
  const enclosingBrace = () => { for (let s = stack.length - 1; s >= 0; s--) if (stack[s].t === 'brace') return stack[s]; return null; };
  const peekNonWs = (j) => { while (j < n && isWs(src.charCodeAt(j))) j++; return j; };

  function tok(t, s, pos) {
    const tk = { t, s, pos, closedKind: null, afterTry: false, ternaryColon: false };
    if (decl) trackDecl(tk);
    prev2 = prev; prev = tk;
    return tk;
  }
  function trackDecl(tk) {
    if (tk.t === 'punc') {
      if (nest === decl.nest) {
        if (tk.s === ';') decl = null;
        else if (tk.s === ',') { decl.expect = true; decl.pat = false; }
        else if (tk.s === '=') { decl.expect = false; decl.pat = false; }
      }
    } else if (tk.t === 'id') {
      if (nest === decl.nest) {
        if (decl.expect) { declare(tk.s, decl.fn); decl.expect = false; }
        else if (tk.s === 'of') decl = null;
      } else if (decl.pat && nest > decl.nest) {
        if (src.charCodeAt(peekNonWs(tk.pos + tk.s.length)) !== 58) declare(tk.s, decl.fn);
      }
    } else if (tk.t === 'kw' && tk.s === 'in' && nest === decl.nest) decl = null;
  }
  function closeArrows(endPos) {
    while (stack.length && stack[stack.length - 1].t === 'arrow' && stack[stack.length - 1].mark === nest) {
      const a = stack.pop(); fns[a.fn].end = endPos; curFn = fns[a.fn].parent;
    }
  }
  function onString(a, b) { // content range [a,b)
    const len = b - a;
    if (len < 3) return;
    const s = src.slice(a, b);
    if (s.charCodeAt(0) === 45 && /^--[A-Za-z][\w-]*$/.test(s)) { cssVarBare.set(s, (cssVarBare.get(s) || 0) + 1); return; }
    if (s.includes('--')) {
      for (const m of s.matchAll(/var\(\s*(--[A-Za-z_][\w-]*)/g)) cssVarRefs.set(m[1], (cssVarRefs.get(m[1]) || 0) + 1);
      for (const m of s.matchAll(/(?:^|[;{\s"'])(--[A-Za-z_][\w-]*)\s*:/g)) cssVarDefs.set(m[1], (cssVarDefs.get(m[1]) || 0) + 1);
    }
    if (len <= 160) {
      for (const m of s.matchAll(/[a-z][a-z0-9_]*(?:-[a-z0-9_]+)*/g)) {
        const pre = m.index > 0 ? s.charCodeAt(m.index - 1) : 32;
        if (isIdPart(pre) || pre === 45) continue;
        strTokens.set(m[0], (strTokens.get(m[0]) || 0) + 1);
      }
    }
  }
  function readTemplate(j) { // returns index after closing backtick, or after `${` (and pushes a tpl scope)
    const a = j;
    while (j < n) {
      const ch = src.charCodeAt(j);
      if (ch === 92) { kind[j] = 3; if (j + 1 < n) kind[j + 1] = 3; j += 2; continue; }
      if (ch === 96) { onString(a, j); tok('tpl', '', j); return j + 1; }
      if (ch === 36 && src.charCodeAt(j + 1) === 123) {
        onString(a, j);
        stack.push({ t: 'brace', k: 'tpl', fn: -1 }); nest++;
        prev = { t: 'punc', s: '${', pos: j }; return j + 2;
      }
      kind[j] = 3; j++;
    }
    health.unterminated++; return j;
  }
  function regexAllowed() {
    const p = prev; if (!p) return true;
    if (p.t === 'kw') return REGEX_AFTER_KW.has(p.s);
    if (p.t !== 'punc') return false;
    if (p.s === ')' || p.s === ']' || p.s === '++' || p.s === '--') return false;
    if (p.s === '}') return p.closedKind !== 'object';
    return true;
  }
  function paramNames(text) {
    const out = []; let depth = 0, piece = '';
    const flush = () => {
      let d = 0, cut = piece.length;
      for (let q = 0; q < piece.length; q++) {
        const ch = piece[q];
        if (ch === '(' || ch === '[' || ch === '{') d++; else if (ch === ')' || ch === ']' || ch === '}') d--;
        else if (ch === '=' && d === 0 && piece[q + 1] !== '>') { cut = q; break; }
      }
      for (const m of piece.slice(0, cut).matchAll(/([A-Za-z_$][\w$]*)\s*(:)?/g)) if (!m[2]) out.push(m[1]);
      piece = '';
    };
    for (const ch of text) {
      if (ch === '(' || ch === '[' || ch === '{') depth++; else if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (ch === ',' && depth === 0) flush(); else piece += ch;
    }
    flush();
    return out;
  }
  function openFunction(pos, k, info) {
    const idx = fns.length;
    const encl = enclosingBrace();
    const f = { start: pos, end: n, parent: curFn, decl: new Set(), name: info.name || null, kind: k,
      cls: encl && encl.k === 'class' && stack[stack.length - 1] === encl ? encl.cls : -1,
      exprStart: info.exprStart ?? pos, headIsString: !!info.headIsString, iife: false, wrapper: null };
    if (info.params) for (const p of paramNames(info.params)) f.decl.add(p);
    fns.push(f);
    curFn = idx;
    return idx;
  }
  function openBrace(pos) {
    const p = prev; let k;
    const encl = enclosingBrace();
    const pc = pendingClass.length ? pendingClass[pendingClass.length - 1] : null;
    if (pc && pc.nest === nest) {
      pendingClass.pop();
      const head = src.slice(pc.pos, pos);
      const m = /\bextends\b([\s\S]*)$/.exec(head);
      classes.push({ pos: pc.pos, name: pc.name, extendsText: m ? m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim() : null,
        bodyStart: pos, bodyEnd: n, fn: curFn });
      stack.push({ t: 'brace', k: 'class', fn: -1, cls: classes.length - 1 });
      nest++; tok('punc', '{', pos); return;
    }
    let fnInfo = null;
    if (!p) k = 'block';
    else if (p.t === 'punc') {
      if (p.s === ')' && lastParen) {
        const h = lastParen.head, hp = lastParen.headPrev;
        if (h && h.t === 'kw' && CONTROL_HEADS.has(h.s)) k = 'block';
        else if (h && h.t === 'kw' && h.s === 'await' && hp && hp.s === 'for') k = 'block';
        else if (h && h.t === 'kw' && h.s === 'catch' && h.afterTry) k = 'catch';
        else {
          k = 'function';
          const params = src.slice(lastParen.pos + 1, lastParen.end);
          if (h && h.t === 'kw' && h.s === 'function') fnInfo = { params, exprStart: h.pos };
          else if (h && hp && hp.t === 'kw' && hp.s === 'function') { fnInfo = { params, name: h.s, exprStart: hp.pos }; declare(h.s); }
          else if (h && hp && hp.t === 'punc' && hp.s === '*' && h.t !== 'punc') fnInfo = { params, name: h.s, exprStart: h.pos };
          else if (h && (h.t === 'id' || h.t === 'kw' || h.t === 'prop' || h.t === 'str' || h.t === 'num')) fnInfo = { params, name: h.t === 'str' ? null : h.s, exprStart: h.pos, headIsString: h.t === 'str' };
          else fnInfo = { params, exprStart: lastParen.pos };
        }
      } else if (p.s === '=>') {
        k = 'function';
        if (prev2 && prev2.t === 'punc' && prev2.s === ')' && lastParen) fnInfo = { params: src.slice(lastParen.pos + 1, lastParen.end), exprStart: lastParen.pos };
        else if (prev2 && prev2.t === 'id') fnInfo = { params: prev2.s, exprStart: prev2.pos };
        else fnInfo = { exprStart: p.pos };
      } else if (p.s === ';' || p.s === '{' || p.s === '}') k = 'block';
      else if (p.s === ':') k = (p.ternaryColon || (encl && encl.k === 'object')) ? 'object' : 'block';
      else k = 'object';
    } else if (p.t === 'kw') {
      if (p.s === 'try') k = 'try';
      else if (p.s === 'finally' || p.s === 'else' || p.s === 'do') k = 'block';
      else if (p.s === 'catch') k = 'catch';
      else k = 'object';
    } else if (p.t === 'id') k = 'block';   // `static {`, label, etc.
    else k = 'block';
    const entry = { t: 'brace', k, fn: -1 };
    if (k === 'function') entry.fn = openFunction(pos, 'function', fnInfo || {});
    stack.push(entry);
    nest++;
    tok('punc', '{', pos);
  }
  function closeBrace(pos) {
    closeArrows(pos);
    const e = stack.pop();
    if (!e || e.t !== 'brace') { health.unbalancedClose++; if (e) stack.push(e); tok('punc', '}', pos); return pos + 1; }
    nest--;
    while (ternary.length && ternary[ternary.length - 1] > nest) ternary.pop();
    if (decl && nest < decl.nest) decl = null;
    if (e.k === 'tpl') return readTemplate(pos + 1);
    if (e.k === 'function') {
      const f = fns[e.fn]; f.end = pos + 1; curFn = f.parent;
      let j = peekNonWs(pos + 1);
      if (src[j] === '(') f.iife = true;
      else if (src[j] === ')') {
        j = peekNonWs(j + 1);
        if (src[j] === '(' || src.startsWith('.call(', j) || src.startsWith('.apply(', j)) f.iife = true;
      } else if (src.startsWith('.call(', j) || src.startsWith('.apply(', j)) f.iife = true;
    } else if (e.k === 'class') classes[e.cls].bodyEnd = pos + 1;
    const tk = tok('punc', '}', pos); tk.closedKind = e.k;
    return pos + 1;
  }

  while (i < n) {
    const c = src.charCodeAt(i);
    if (isWs(c)) { i++; continue; }
    // comments / regex / division
    if (c === 47) {
      const d = src.charCodeAt(i + 1);
      if (d === 47) { let j = src.indexOf('\n', i); if (j < 0) j = n; kind.fill(1, i, j); i = j; continue; }
      if (d === 42) { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; kind.fill(1, i, j); i = j; continue; }
      if (regexAllowed()) {
        let j = i + 1, inClass = false, ok = false;
        while (j < n) {
          const ch = src.charCodeAt(j);
          if (ch === 10 || ch === 13) break;
          if (ch === 92) { j += 2; continue; }
          if (ch === 91) inClass = true; else if (ch === 93) inClass = false;
          else if (ch === 47 && !inClass) { ok = true; break; }
          j++;
        }
        if (ok) {
          j++; while (j < n && isIdPart(src.charCodeAt(j))) j++;
          kind.fill(4, i, j); tok('re', '', i); i = j; continue;
        }
        health.regexFallback++;
      }
      tok('punc', '/', i); i++; continue;
    }
    // strings
    if (c === 34 || c === 39) {
      let j = i + 1;
      while (j < n) {
        const ch = src.charCodeAt(j);
        if (ch === 92) { j += 2; continue; }
        if (ch === c) break;
        if (ch === 10) { health.unterminated++; break; }
        j++;
      }
      if (j > n) j = n;
      kind.fill(2, i + 1, j);
      onString(i + 1, j);
      const tk = tok('str', '', i); tk.end = j + 1;
      i = j + 1; continue;
    }
    if (c === 96) { i = readTemplate(i + 1); continue; }
    // numbers
    if ((c >= 48 && c <= 57) || (c === 46 && src.charCodeAt(i + 1) >= 48 && src.charCodeAt(i + 1) <= 57)) {
      let j = i + 1;
      const hex = c === 48 && (src[j] === 'x' || src[j] === 'X');
      while (j < n) {
        const ch = src.charCodeAt(j);
        if ((ch >= 48 && ch <= 57) || (ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) || ch === 95) { j++; continue; }
        if (ch === 46 && src.charCodeAt(j + 1) !== 46 && !isIdStart(src.charCodeAt(j + 1))) { j++; continue; }
        if ((ch === 43 || ch === 45) && !hex && (src[j - 1] === 'e' || src[j - 1] === 'E')) { j++; continue; }
        break;
      }
      tok('num', '', i); i = j; continue;
    }
    // identifiers / keywords
    if (isIdStart(c)) {
      let j = i + 1;
      while (j < n && isIdPart(src.charCodeAt(j))) j++;
      const s = src.slice(i, j);
      const isProp = prev && prev.t === 'punc' && (prev.s === '.' || prev.s === '?.');
      if (isProp) {
        propCounts.set(s, (propCounts.get(s) || 0) + 1);
        if (s === 'require') { const q = peekNonWs(j); if (src[q] === '(') pushRequire(i, q, 'member'); }
        tok('prop', s, i);
      } else if (KEYWORDS.has(s)) {
        const tk = tok('kw', s, i);
        if (s === 'catch' || s === 'finally') tk.afterTry = !!(prev2 && prev2.t === 'punc' && prev2.s === '}' && (prev2.closedKind === 'try' || prev2.closedKind === 'catch'));
        else if (s === 'var' || s === 'let' || s === 'const') decl = { nest, expect: true, pat: false, fn: curFn };
        else if (s === 'class') pendingClass.push({ nest, pos: i, name: null });
        else if (s === "import") { // dynamic import(), not a method named `import`
          const q = peekNonWs(j);
          if (src[q] === "(") {
            const a = src[peekNonWs(q + 1)], pp = prev2;
            const exprPos = pp && ((pp.t === "kw" && pp.s !== "this" && pp.s !== "super") || (pp.t === "punc" && "=(,:?[!&|".includes(pp.s[0]) ) || (pp.t === "punc" && pp.s === "=>"));
            if (a === "\"" || a === "'" || a === "`" || exprPos) pushRequire(i, q, "import()");
          }
        }
      } else {
        idCounts.set(s, (idCounts.get(s) || 0) + 1);
        const tk = tok('id', s, i);
        const q = peekNonWs(j);
        if (watch && watch.has(s)) { // skip object-literal keys `{ app: … }`
          const isKey = src.charCodeAt(q) === 58 && prev2 && prev2.t === "punc" && (prev2.s === "{" || prev2.s === ",");
          const top = stack[stack.length - 1];
          // a name that starts a class member (`app;`, `process(x) {…}`) or an object-literal method is a definition
          const startsMember = prev2 && ((prev2.t === "punc" && (prev2.s === "{" || prev2.s === ";" || prev2.s === "}" || prev2.s === "," || prev2.s === "*")) || (prev2.t === "id" && (prev2.s === "static" || prev2.s === "async" || prev2.s === "get" || prev2.s === "set")));
          const isMemberDef = top && top.t === "brace" && startsMember && (top.k === "class" ? prev2.s !== "," : (top.k === "object" && src.charCodeAt(q) === 40));
          if (!isKey && !isMemberDef) watchHits.push(s, i);
        }
        if (src[q] === "(") {
          if (s === "require") pushRequire(i, q, "bare");
          else if (src[peekNonWs(q + 1)] === ')') zcalls.push(s, curFn);
        }
        if (prev2 && prev2.t === 'kw' && prev2.s === 'class') {
          const pc = pendingClass[pendingClass.length - 1];
          if (pc && pc.name === null) { pc.name = s; declare(s); }
        }
        void tk;
      }
      i = j; continue;
    }
    // punctuation
    switch (c) {
      case 123: openBrace(i); if (decl && decl.expect && nest - 1 === decl.nest) { decl.pat = true; decl.expect = false; } i++; continue;
      case 125: i = closeBrace(i); continue;
      case 40: {
        parens.push({ pos: i, head: prev, headPrev: prev2 });
        nest++; tok('punc', '(', i); i++; continue;
      }
      case 41: {
        closeArrows(i);
        const pr = parens.pop();
        nest--; if (nest < 0) { nest = 0; health.unbalancedClose++; }
        while (ternary.length && ternary[ternary.length - 1] > nest) ternary.pop();
        if (decl && nest < decl.nest) decl = null;
        if (pr) lastParen = { pos: pr.pos, end: i, head: pr.head, headPrev: pr.headPrev };
        tok('punc', ')', i); i++; continue;
      }
      case 91: {
        const wasExpect = decl && decl.expect && nest === decl.nest;
        nest++; tok('punc', '[', i); if (wasExpect) { decl.pat = true; decl.expect = false; } i++; continue;
      }
      case 93: {
        closeArrows(i); nest--; if (nest < 0) { nest = 0; health.unbalancedClose++; }
        while (ternary.length && ternary[ternary.length - 1] > nest) ternary.pop();
        if (decl && nest < decl.nest) decl = null;
        tok('punc', ']', i); i++; continue;
      }
      case 44: closeArrows(i); tok('punc', ',', i); i++; continue;
      case 59: closeArrows(i); tok('punc', ';', i); i++; continue;
      case 61: // = or =>
        if (src.charCodeAt(i + 1) === 62) {
          const arrowTok = tok('punc', '=>', i);
          const q = peekNonWs(i + 2);
          if (src[q] !== '{') {
            let info;
            if (prev2 && prev2.t === 'punc' && prev2.s === ')' && lastParen) info = { params: src.slice(lastParen.pos + 1, lastParen.end), exprStart: lastParen.pos };
            else if (prev2 && prev2.t === 'id') info = { params: prev2.s, exprStart: prev2.pos };
            else info = { exprStart: i };
            const idx = openFunction(i, 'arrowExpr', info);
            stack.push({ t: 'arrow', mark: nest, fn: idx });
          }
          void arrowTok; i += 2; continue;
        }
        tok('punc', '=', i); i++; continue;
      case 63: // ? ?. ??
        if (src.charCodeAt(i + 1) === 46 && !(src.charCodeAt(i + 2) >= 48 && src.charCodeAt(i + 2) <= 57)) { tok('punc', '?.', i); i += 2; continue; }
        if (src.charCodeAt(i + 1) === 63) { tok('punc', '??', i); i += 2; continue; }
        ternary.push(nest); tok('punc', '?', i); i++; continue;
      case 58: {
        const tk = tok('punc', ':', i);
        if (ternary.length && ternary[ternary.length - 1] === nest) { ternary.pop(); tk.ternaryColon = true; }
        i++; continue;
      }
      case 43: case 45:
        if (src.charCodeAt(i + 1) === c) { tok('punc', c === 43 ? '++' : '--', i); i += 2; continue; }
        tok('punc', src[i], i); i++; continue;
      case 46:
        if (src.charCodeAt(i + 1) === 46 && src.charCodeAt(i + 2) === 46) { tok('punc', '...', i); i += 3; continue; }
        tok('punc', '.', i); i++; continue;
      default:
        tok('punc', src[i], i); i++; continue;
    }
  }
  nest = -1; // force-close anything left
  while (stack.length) {
    const e = stack.pop();
    if (e.t === 'arrow') { fns[e.fn].end = n; } else health.openAtEof++;
  }

  function pushRequire(pos, parenPos, via) {
    let inTry = false, inTrySameFn = false, sawFn = false;
    for (let s = stack.length - 1; s >= 0; s--) {
      const e = stack[s];
      if (e.t === 'arrow' || e.k === 'function') sawFn = true;
      else if (e.k === 'try') { inTry = true; if (!sawFn) inTrySameFn = true; }
    }
    requires.push({ pos, argPos: peekNonWs(parenPos + 1), fn: curFn, via, inTry, inTrySameFn });
  }

  return { kind, fns, classes, topDecl, idCounts, propCounts, requires, zcalls, watchHits, strTokens, cssVarRefs, cssVarDefs, cssVarBare, health };
}

function maskCode(src, kind) {
  const n = src.length, parts = [];
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n && kind[j] === 0) j++;
    if (j > i) parts.push(src.slice(i, j));
    i = j;
    while (j < n && kind[j] !== 0) j++;
    if (j > i) parts.push(' '.repeat(j - i));
    i = j;
  }
  return parts.join('');
}

// ───────────────────────────────────────────────────────────────────────────── obsidian.d.ts reader

export function parseDts(text) {
  const t = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
  const matchBrace = (open) => { let d = 0; for (let i = open; i < t.length; i++) { const c = t[i]; if (c === '{') d++; else if (c === '}') { d--; if (d === 0) return i; } } return t.length - 1; };
  const members = (a, b) => { // names declared at depth 0 of body text t[a..b)
    const out = { inst: new Set(), stat: new Set(), events: new Set() };
    let d = 0, start = a;
    const flush = (end) => {
      const stmt = t.slice(start, end).trim(); start = end + 1;
      if (!stmt) return;
      const m = /^((?:(?:public|private|protected|static|readonly|abstract|declare|get|set|async)\s+)*)([A-Za-z_$][\w$]*)\s*[?!]?\s*[(:<;]?/.exec(stmt);
      if (!m || m[2] === 'constructor') return;
      (/\bstatic\b/.test(m[1]) ? out.stat : out.inst).add(m[2]);
      const ev = /^on\s*\(\s*name\s*:\s*((?:'[^']*'\s*\|?\s*)+)/.exec(stmt);
      if (ev) for (const e of ev[1].matchAll(/'([^']*)'/g)) out.events.add(e[1]);
    };
    for (let i = a; i < b; i++) {
      const c = t[i];
      if (c === '{' || c === '(' || c === '[') d++;
      else if (c === '}' || c === ')' || c === ']') { d--; if (d === 0 && c === '}') flush(i + 1); }
      else if (c === ';' && d === 0) flush(i);
    }
    flush(b);
    return out;
  };
  const dts = { runtimeExports: new Set(), typeExports: new Set(), classes: new Map(), globals: { values: new Set(), interfaces: new Map() } };
  const addClass = (map, name, kindName, ext, mem) => {
    const cur = map.get(name) || { kind: kindName, extends: [], inst: new Set(), stat: new Set(), events: new Set() };
    for (const e of ext) if (!cur.extends.includes(e)) cur.extends.push(e);
    for (const k of ['inst', 'stat', 'events']) for (const x of mem[k]) cur[k].add(x);
    map.set(name, cur);
  };
  const gm = /declare\s+global\s*\{/.exec(t);
  let gStart = -1, gEnd = -1;
  if (gm) {
    gStart = gm.index + gm[0].length - 1; gEnd = matchBrace(gStart);
    const g = t.slice(gStart + 1, gEnd);
    for (const m of g.matchAll(/^\s{4}(?:function|let|var|const)\s+([A-Za-z_$][\w$]*)/gm)) dts.globals.values.add(m[1]);
    const re = /^\s{4}interface\s+([A-Za-z_$][\w$]*)[^{]*\{/gm; let m;
    while ((m = re.exec(g))) {
      const open = gStart + 1 + m.index + m[0].length - 1, close = matchBrace(open);
      addClass(dts.globals.interfaces, m[1], 'interface', [], members(open + 1, close));
    }
  }
  const re = /^export\s+(?:declare\s+)?(abstract\s+)?(class|interface|function|const|let|var|type|enum|namespace)\s+([A-Za-z_$][\w$]*)([^{;=]*)/gm; let m;
  while ((m = re.exec(t))) {
    if (m.index > gStart && m.index < gEnd) continue;
    const [, , k, name, head] = m;
    if (k === 'interface' || k === 'type') dts.typeExports.add(name); else dts.runtimeExports.add(name);
    const after = m.index + m[0].length;
    if (k === 'class' || k === 'interface') {
      if (t[after] !== '{') continue;
      const close = matchBrace(after);
      const ext = [];
      for (const part of head.split(/\bextends\b|\bimplements\b/).slice(1)) for (const e of part.split(',')) { const nm = /[A-Za-z_$][\w$]*/.exec(e); if (nm) ext.push(nm[0]); }
      addClass(dts.classes, name, k, ext, members(after + 1, close));
    } else if (k === 'const' && /:\s*$/.test(head) && t[after] === '{') {
      const close = matchBrace(after);
      addClass(dts.classes, name, 'const', [], members(after + 1, close));
    } else if (k === 'enum' && t[after] === '{') {
      const close = matchBrace(after);
      const mem = { inst: new Set(), stat: new Set(), events: new Set() };
      for (const e of t.slice(after + 1, close).matchAll(/([A-Za-z_$][\w$]*)\s*(?:=|,|$)/gm)) mem.stat.add(e[1]);
      addClass(dts.classes, name, 'enum', [], mem);
    }
  }
  dts.allMembers = (name, seen = new Set()) => {
    const out = new Set(); const c = dts.classes.get(name);
    if (!c || seen.has(name)) return out; seen.add(name);
    for (const x of c.inst) out.add(x); for (const x of c.stat) out.add(x);
    for (const e of c.extends) for (const x of dts.allMembers(e, seen)) out.add(x);
    return out;
  };
  dts.allEvents = (name, seen = new Set()) => {
    const out = new Set(); const c = dts.classes.get(name);
    if (!c || seen.has(name)) return out; seen.add(name);
    for (const x of c.events) out.add(x);
    for (const e of c.extends) for (const x of dts.allEvents(e, seen)) out.add(x);
    return out;
  };
  // member name -> classes declaring it (used for receiver-agnostic name matches)
  dts.memberOwners = new Map();
  for (const [name, c] of dts.classes) for (const x of [...c.inst, ...c.stat]) {
    if (!dts.memberOwners.has(x)) dts.memberOwners.set(x, []);
    dts.memberOwners.get(x).push(name);
  }
  dts.eventOwners = new Map();
  for (const [name, c] of dts.classes) for (const x of c.events) {
    if (!dts.eventOwners.has(x)) dts.eventOwners.set(x, []);
    dts.eventOwners.get(x).push(name);
  }
  return dts;
}

// ───────────────────────────────────────────────────────────────────────────── CSS scanner

export function scanCss(text, host) {
  const out = { bytes: text.length, rules: 0, classes: D(), rootClasses: D(), ids: D(), attributes: D(), attributeValues: D(),
    varsDefined: D(), varsRead: D(), atRules: D(), styleSettings: null };
  // Style Settings blocks live in comments: /* @settings ... */
  const ss = [...text.matchAll(/\/\*!?\s*@settings\b([\s\S]*?)\*\//g)];
  if (ss.length) {
    const ids = D(); const types = D(); let n = 0; const names = [];
    for (const blk of ss) {
      const nm = /^\s*name\s*:\s*(.+)$/m.exec(blk[1]); if (nm) names.push(nm[1].trim());
      let lastId = null;
      for (const line of blk[1].split('\n')) {
        let m;
        if ((m = /^\s*-?\s*id\s*:\s*(\S+)/.exec(line))) { lastId = m[1].replace(/^["']|["']$/g, ''); ids[lastId] = ids[lastId] || '?'; n++; }
        else if ((m = /^\s*type\s*:\s*(\S+)/.exec(line)) && lastId) { ids[lastId] = m[1]; inc(types, m[1]); lastId = null; }
      }
    }
    out.styleSettings = { blocks: ss.length, names, settingCount: n, byType: sortObj(types), ids };
  }
  const t = text.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  const n = t.length;
  let segStart = 0, i = 0;
  const kf = []; // stack: true when inside @keyframes / @font-face style block (preludes are not selectors)
  const handleDecl = (s) => {
    const c = s.indexOf(':'); if (c < 0) return;
    const prop = s.slice(0, c).trim();
    if (/^--[\w-]+$/.test(prop)) inc(out.varsDefined, prop);
    for (const m of s.slice(c + 1).matchAll(/var\(\s*(--[\w-]+)/g)) inc(out.varsRead, m[1]);
  };
  const handlePrelude = (s) => {
    s = s.trim(); if (!s) return false;
    if (s[0] === '@') {
      const name = /^@[\w-]+/.exec(s)[0]; inc(out.atRules, name);
      for (const m of s.matchAll(/var\(\s*(--[\w-]+)/g)) inc(out.varsRead, m[1]);
      return name === '@keyframes' || name === '@-webkit-keyframes' || name === '@font-face' || name === '@property' || name === '@page';
    }
    if (kf.length && kf[kf.length - 1]) return true;
    out.rules++;
    s = s.replace(/\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*("[^"]*"|'[^']*'|[^\]\s]+))?\s*[is]?\s*\]/g, (_, name, op, val) => {
      inc(out.attributes, name);
      if (val !== undefined && /^(data-type|data-mode|data-callout|data-task|data-tag-name|data-language|data-property-key|data-property-type|data-layout|type)$/.test(name)) inc(out.attributeValues, `${name}${op}${val.replace(/^["']|["']$/g, '')}`);
      return ' ';
    });
    s = s.replace(/"[^"]*"|'[^']*'/g, ' ');
    for (const m of s.matchAll(/(?:^|[\s,>+~(])(?:body|html|:root)((?:\.-?[_a-zA-Z][\w-]*|:not\((?:\.-?[_a-zA-Z][\w-]*,?\s*)+\)|:is\([^()]*\)|:where\([^()]*\))+)/g)) {
      for (const c of m[1].matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) inc(out.rootClasses, c[1]);
    }
    for (const m of s.matchAll(/\.(-?[_a-zA-Z](?:[\w-]|\\.)*)/g)) inc(out.classes, m[1]);
    for (const m of s.matchAll(/#(-?[_a-zA-Z][\w-]*)/g)) inc(out.ids, m[1]);
    return false;
  };
  while (i < n) {
    const c = t[i];
    if (c === '"' || c === "'") { i++; while (i < n && t[i] !== c) { if (t[i] === '\\') i++; i++; } i++; continue; }
    if (c === 'u' && t.startsWith('url(', i)) {
      let j = i + 4; while (j < n && /\s/.test(t[j])) j++;
      if (t[j] !== '"' && t[j] !== "'") { const e = t.indexOf(')', j); i = e < 0 ? n : e + 1; continue; }
      i = j; continue;
    }
    if (c === '{') { kf.push(handlePrelude(t.slice(segStart, i))); segStart = i + 1; }
    else if (c === ';') { handleDecl(t.slice(segStart, i)); segStart = i + 1; }
    else if (c === '}') { handleDecl(t.slice(segStart, i)); kf.pop(); segStart = i + 1; }
    i++;
  }
  for (const k of ['classes', 'rootClasses', 'ids', 'attributes', 'attributeValues', 'varsDefined', 'varsRead', 'atRules']) out[k] = sortObj(out[k]);
  if (host) {
    const split = (names, set) => { const a = D(), b = D(); for (const [k, v] of Object.entries(names)) (set.has(k) ? a : b)[k] = v; return [a, b]; };
    [out.classesHostDefined, out.classesNotInHost] = split(out.classes, host.classes);
    const readNotOwn = fromPairs(Object.entries(out.varsRead).filter(([k]) => !(k in out.varsDefined)));
    [out.varsReadHostDefined, out.varsReadUnresolved] = split(readNotOwn, host.vars);
    [out.varsOverridingHost] = split(out.varsDefined, host.vars);
  }
  return out;
}

function loadHostCss(file) {
  const css = scanCss(fs.readFileSync(file, 'utf8'), null);
  return { classes: new Set(Object.keys(css.classes)), vars: new Set(Object.keys(css.varsDefined)), rootClasses: new Set(Object.keys(css.rootClasses)) };
}

// ───────────────────────────────────────────────────────────────────────────── main.js scanner

export function scanJs(src, { dts = null, host = null, samples = false } = {}) {
  const GLOBAL_VALUE_NAMES = new Set([...(dts ? dts.globals.values : ["createEl", "createDiv", "createSpan", "createSvg", "createFragment", "activeWindow", "activeDocument", "sleep", "fish", "fishAll", "ajax", "ajaxPromise", "ready", "nextFrame", "isBoolean"]),
    "app", "moment", "i18next", "DOMPurify", "CodeMirror", "CodeMirrorAdapter", "electron", "electronWindow", "process", "Buffer", "global", "module", "exports",
    "pdfjsLib", "PIXI", "mermaid", "MathJax", "Prism", "TurndownService", "OBS_ACT", "Capacitor", "CapacitorPlatforms", "localStorage", "sessionStorage"]);
  const lex = lexJs(src, GLOBAL_VALUE_NAMES);
  const { kind, fns, classes } = lex;
  const code = maskCode(src, kind);
  const n = src.length;

  // --- position helpers
  const fnStarts = fns.map((f) => f.start);
  const fnAt = (pos) => {
    let lo = 0, hi = fnStarts.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (fnStarts[mid] <= pos) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    while (ans >= 0 && pos >= fns[ans].end) ans = fns[ans].parent;
    return ans;
  };
  const lineStarts = [0]; for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  const lineCol = (pos) => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1; } return `${lo + 1}:${pos - lineStarts[lo] + 1}`; };
  const ctx = (pos, before = 60, after = 80) => src.slice(Math.max(0, pos - before), Math.min(n, pos + after)).replace(/\s+/g, ' ');
  const skipWs = (p) => { while (p < n && isWs(code.charCodeAt(p))) p++; return p; };
  const strAt = (p) => { // string literal starting at p (quote char in code) -> its raw text, else null
    const q = src[p];
    if ((q !== '"' && q !== "'" && q !== '`') || kind[p] !== 0) return null;
    let e = p + 1; while (e < n && kind[e] !== 0) e++;
    return src[e] === q ? src.slice(p + 1, e) : null;
  };
  const strEnd = (p) => { let e = p + 1; while (e < n && kind[e] !== 0) e++; return e + 1; };
  const identAt = (p) => { const m = /^[A-Za-z_$][\w$]*/.exec(code.slice(p, p + 80)); return m ? m[0] : null; };
  const identCache = new Map();
  const resolveIdent = (name) => { // module-level `name = "literal"` (heuristic for constants; results are prefixed with ~)
    if (identCache.has(name)) return identCache.get(name);
    const re = new RegExp(`(?<![\\w$.])${escRe(name)}\\s*=\\s*(?=["'\`])`, "g"); let m, val = null;
    while (lex.topDecl.has(name) && (m = re.exec(code))) {
      const fi = fnAt(m.index);
      if (fi >= 0 && !(fns[fi].wrapper && fns[fi].parent < 0)) continue; // only top-level or directly inside a lazy-init wrapper
      const s = strAt(re.lastIndex); if (s !== null && /^[=;,)\s}]/.test(code[strEnd(re.lastIndex)] ?? ";")) { val = s; break; }
    }
    identCache.set(name, val); return val;
  };
  const argValue = (p) => { // p at first non-ws char of an argument
    const s = strAt(p); if (s !== null) return s;
    const id = identAt(p);
    if (id && !KEYWORDS.has(id)) { const after = code[skipWs(p + id.length)]; if (after === ',' || after === ')') { const v = resolveIdent(id); if (v !== null) return '~' + v; } }
    return null;
  };

  // --- lazy-init wrappers and eagerness
  const wrappers = new Map(); // name -> fn index
  for (let idx = 0; idx < fns.length; idx++) {
    const f = fns[idx];
    const before = src.slice(Math.max(0, f.exprStart - 160), f.exprStart);
    let m = f.headIsString
      ? /([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\(\s*\{\s*$/.exec(before)
      : /([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\(\s*$/.exec(before);
    if (m && m[2] !== 'require') { f.wrapper = m[1]; f.wrapperCallee = m[2]; wrappers.set(m[1], idx); }
  }
  const reachable = new Set();
  const eagerMemo = new Map();
  const isEager = (fi) => {
    if (fi < 0) return true;
    const f = fns[fi];
    if (f.iife) return isEager(f.parent);
    if (f.wrapper && reachable.has(f.wrapper)) return true;
    return false;
  };
  for (let changed = true, guard = 0; changed && guard < 200; guard++) {
    changed = false;
    for (let z = 0; z < lex.zcalls.length; z += 2) {
      const name = lex.zcalls[z];
      if (reachable.has(name) || !wrappers.has(name)) continue;
      if (isEager(lex.zcalls[z + 1])) { reachable.add(name); changed = true; }
    }
  }
  const eagerAt = (pos) => { const fi = fnAt(pos); if (eagerMemo.has(fi)) return eagerMemo.get(fi); const v = isEager(fi); eagerMemo.set(fi, v); return v; };
  const isAncestor = (anc, fi) => { if (anc < 0) return true; while (fi >= 0) { if (fi === anc) return true; fi = fns[fi].parent; } return false; };

  // --- (a) require() calls
  const modules = D();
  const classifyModule = (m) => m === 'obsidian' ? 'obsidian' : m === 'electron' || m.startsWith('electron/') || m === '@electron/remote' ? 'electron'
    : m.startsWith('@codemirror/') ? 'codemirror' : m.startsWith('@lezer/') ? 'lezer'
    : m.startsWith('node:') || NODE_BUILTINS.has(m) ? 'node-builtin' : m.startsWith('.') || m.startsWith('/') ? 'relative' : 'unbundled-package';
  const requireSites = [];
  for (const r of lex.requires) {
    const lit = strAt(r.argPos);
    const mod = lit !== null ? lit : '<dynamic>';
    const eager = eagerAt(r.pos);
    const fi = fnAt(r.pos);
    const near = code.slice(Math.max(fi >= 0 ? fns[fi].start : 0, r.pos - 400), r.pos);
    const guardHint = /Platform\s*\.\s*is\w+|isDesktop\w*|isMobile\w*|typeof\s+require|typeof\s+process|typeof\s+window|window\s*\.\s*require|process\s*\.\s*versions/.test(near);
    const e = modules[mod] || (modules[mod] = { kind: lit !== null ? classifyModule(lit) : 'dynamic', count: 0, eager: 0, deferred: 0, inTry: 0, guardHint: 0, via: D(), sites: [] });
    e.count++; if (eager) e.eager++; else e.deferred++;
    if (r.inTry) e.inTry++; if (guardHint) e.guardHint++;
    inc(e.via, r.via);
    if (e.sites.length < 6) e.sites.push({ at: lineCol(r.pos), eager, inTry: r.inTry, inTrySameFn: r.inTrySameFn, guardHint, ...(samples ? { ctx: ctx(r.pos, 80, 60) } : {}) });
    requireSites.push({ ...r, mod, eager });
  }
  // require() hidden behind a helper: `function need(name) { ...; return require(name); }` + `need("fs")`.
  // Only literals that name a Node builtin / electron / host-provided package are accepted, because in minified
  // code the helper's short name can be reused for unrelated functions.
  const requireHelpers = [];
  for (const r of lex.requires) {
    if (strAt(r.argPos) !== null) continue;
    const param = identAt(r.argPos); if (!param) continue;
    let fi = fnAt(r.pos);
    while (fi >= 0 && !fns[fi].decl.has(param)) fi = fns[fi].parent;
    if (fi < 0 || !fns[fi].name || fns[fi].name.length < 2 || fns[fi].cls >= 0) continue;
    const helper = fns[fi].name; requireHelpers.push(helper);
    const re = new RegExp(`(?<![\\w$.])${escRe(helper)}\\s*\\(\\s*(?=["'\`])`, 'g'); let m;
    while ((m = re.exec(code))) {
      const lit = strAt(re.lastIndex); if (lit === null) continue;
      const k = classifyModule(lit); if (k === 'relative' || k === 'unbundled-package') continue;
      const eager = eagerAt(m.index);
      const e = modules[lit] || (modules[lit] = { kind: k, count: 0, eager: 0, deferred: 0, inTry: 0, guardHint: 0, via: D(), sites: [] });
      e.count++; if (eager) e.eager++; else e.deferred++;
      inc(e.via, `helper:${helper}`);
      if (e.sites.length < 6) e.sites.push({ at: lineCol(m.index), eager, viaHelper: helper, ...(samples ? { ctx: ctx(m.index, 80, 60) } : {}) });
    }
  }
  for (const e of Object.values(modules)) {
    e.verdict =e.eager === 0 ? 'deferred-only' : (e.eager === e.inTry && e.eager > 0 ? 'eager-but-in-try' : 'eager');
  }

  // --- (b) module aliases and members
  const aliasMap = new Map(); // local name -> [{ module, scope, interop }]
  const addAlias = (name, module, pos, interop) => {
    let scope = fnAt(pos);
    while (scope >= 0 && !fns[scope].decl.has(name)) scope = fns[scope].parent;
    if (!aliasMap.has(name)) aliasMap.set(name, []);
    const list = aliasMap.get(name);
    if (!list.some((a) => a.module === module && a.scope === scope)) list.push({ module, scope, interop });
  };
  const destructured = D(); // module -> export -> { count, locals }
  const addDestructured = (module, body) => {
    for (const part of body.split(',')) {
      const m = /^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*))?\s*(?:=.*)?$/.exec(part);
      if (!m) continue;
      const d = (destructured[module] ||= D());
      const e = (d[m[1]] ||= { count: 0, locals: [] });
      e.count++; const local = m[2] || m[1]; if (!e.locals.includes(local)) e.locals.push(local);
    }
  };
  { // X = require("m") and X = wrap(require("m"))
    const re = /([A-Za-z_$][\w$]*)\s*=\s*(?:([A-Za-z_$][\w$]*)\s*\(\s*)?require\s*\(\s*(?=["'`])/g; let m;
    while ((m = re.exec(code))) { const lit = strAt(re.lastIndex); if (lit !== null) addAlias(m[1], lit, m.index, !!m[2]); }
    const rd = /\{([^{}]*)\}\s*=\s*(?:[A-Za-z_$][\w$]*\s*\(\s*)?require\s*\(\s*(?=["'`])/g;
    while ((m = rd.exec(code))) { const lit = strAt(rd.lastIndex); if (lit !== null) addDestructured(lit, m[1]); }
  }
  const resolveAlias = (name, pos) => {
    const list = aliasMap.get(name); if (!list) return null;
    const fi = fnAt(pos); let best = null;
    for (const a of list) if (isAncestor(a.scope, fi) && (!best || a.scope > best.scope)) best = a;
    if (!best) return null;
    for (let f = fi; f >= 0 && f !== best.scope; f = fns[f].parent) if (fns[f].decl.has(name)) return { shadowed: true };
    return best;
  };
  for (let pass = 0; pass < 2; pass++) { // second-level aliases: Y = interop(X), const {A} = X
    const re = /([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)\s*(?:,\s*[\w$!]+\s*)?\)/g; let m;
    while ((m = re.exec(code))) {
      if (m[2] === 'require' || !aliasMap.has(m[3]) || m[1] === m[3]) continue;
      if (code[m.index - 1] === '.') continue;
      const a = resolveAlias(m[3], m.index); if (!a || a.shadowed) continue;
      if (!/interop|toESM|importStar|importDefault|^_{0,2}[A-Za-z$]{1,3}$/.test(m[2])) continue;
      addAlias(m[1], a.module, m.index, true);
    }
  }
  {
    const re = /\{([^{}]*)\}\s*=\s*([A-Za-z_$][\w$]*)\s*(?=[;,\n)]|$)/g; let m;
    while ((m = re.exec(code))) {
      if (!aliasMap.has(m[2])) continue;
      const a = resolveAlias(m[2], m.index + m[0].length - 1); if (!a || a.shadowed) continue;
      addDestructured(a.module, m[1]);
    }
  }
  const moduleMembers = D(); // module -> member -> stats
  let shadowedSkipped = 0;
  const memberSites = []; // { module, member, pos }
  {
    const re = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*((?:\?\.|\.)\s*([A-Za-z_$][\w$]*)|\[\s*(?=["']))/g; let m;
    while ((m = re.exec(code))) {
      if (!aliasMap.has(m[1])) continue;
      const a = resolveAlias(m[1], m.index);
      if (!a) continue;
      if (a.shadowed) { shadowedSkipped++; continue; }
      let member = m[3], end = re.lastIndex, viaDefault = false;
      if (!member) { const lit = strAt(re.lastIndex); if (lit === null) continue; member = lit; end = skipWs(strEnd(re.lastIndex)); if (code[end] !== ']') continue; end++; }
      if (member === 'default') {
        const p = skipWs(end);
        if (code[p] === '.') { const id = identAt(skipWs(p + 1)); if (id) { member = id; end = skipWs(p + 1) + id.length; viaDefault = true; } }
      }
      const mm = (moduleMembers[a.module] ||= D());
      const e = (mm[member] ||= { count: 0, extends: 0, new: 0, instanceof: 0, call: 0, eager: 0, statics: D() });
      e.count++;
      const before = code.slice(Math.max(0, m.index - 14), m.index);
      if (/extends\s*\(?\s*$/.test(before)) e.extends++;
      else if (/new\s+$/.test(before)) e.new++;
      else if (/instanceof\s+$/.test(before)) e.instanceof++;
      let p = skipWs(end);
      if (code[p] === ')') p = skipWs(p + 1); // (0, alias.fn)(...)
      if (code[p] === '(') e.call++;
      else if (code[p] === '.' && code[p + 1] !== '.') { const id = identAt(skipWs(p + 1)); if (id) inc(e.statics, id); }
      if (eagerAt(m.index)) e.eager++;
      if (viaDefault) e.viaDefault = (e.viaDefault || 0) + 1;
      memberSites.push({ module: a.module, member, pos: m.index });
    }
  }
  for (const [module, d] of Object.entries(destructured)) { // fold destructured names in, counting local identifier uses
    const mm = (moduleMembers[module] ||= D());
    for (const [name, info] of Object.entries(d)) {
      const trusted = info.locals.filter((l) => l.length >= 4); // short locals are minifier names reused everywhere
      const uses = trusted.reduce((s, l) => s + (lex.idCounts.get(l) || 0), 0);
      const e = (mm[name] ||= { count: 0, extends: 0, new: 0, instanceof: 0, call: 0, eager: 0, statics: D() });
      e.count += Math.max(info.count, uses - info.count); e.destructured = true;
      for (const l of trusted) {
        for (const x of code.matchAll(new RegExp(`(?<![\\w$.])${escRe(l)}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) inc(e.statics, x[1]);
        e.extends += [...code.matchAll(new RegExp(`extends\\s+${escRe(l)}(?![\\w$])`, 'g'))].length;
        e.instanceof += [...code.matchAll(new RegExp(`instanceof\\s+${escRe(l)}(?![\\w$])`, 'g'))].length;
        e.new += [...code.matchAll(new RegExp(`new\\s+${escRe(l)}(?![\\w$])`, 'g'))].length;
      }
    }
  }

  // --- plugin class and what its onload reaches (same-class `this.method()` closure, callbacks included)
  const obsidianAliases = new Set([...aliasMap].filter(([, l]) => l.some((a) => a.module === 'obsidian')).map(([k]) => k));
  const pluginLocals = new Set(destructured.obsidian?.Plugin?.locals || []);
  const pluginClasses = [];
  const classDirect = (cls) => fns.map((f, i) => [f, i]).filter(([f]) => f.cls === cls && f.name);
  for (let ci = 0; ci < classes.length; ci++) {
    const c = classes[ci]; if (!c.extendsText) continue;
    const m = /^\(?\s*(?:([A-Za-z_$][\w$]*)\s*\.\s*(?:default\s*\.\s*)?)?([A-Za-z_$][\w$]*)\s*\)?$/.exec(c.extendsText);
    if (!m) continue;
    const isPlugin = m[2] === 'Plugin' && (m[1] ? obsidianAliases.has(m[1]) : pluginLocals.has('Plugin'));
    if (!isPlugin) continue;
    const methods = new Map(); for (const [f, i] of classDirect(ci)) if (!methods.has(f.name)) methods.set(f.name, i);
    const spans = []; const seen = new Set(); const queue = methods.has('onload') ? ['onload'] : [];
    const baseCalls = D();
    while (queue.length) {
      const name = queue.shift(); if (seen.has(name)) continue; seen.add(name);
      const f = fns[methods.get(name)]; spans.push([f.start, f.end]);
      for (const x of code.slice(f.start, f.end).matchAll(/this\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (methods.has(x[1])) queue.push(x[1]); else inc(baseCalls, x[1]);
      }
    }
    pluginClasses.push({ name: c.name, at: lineCol(c.pos), extends: c.extendsText, methods: [...methods.keys()], onloadFound: methods.has('onload'),
      onloadReachesMethods: [...seen], inheritedCallsFromOnload: sortObj(baseCalls), spans });
  }
  // --- instance members reached through `this` in classes that directly extend an obsidian export.
  // "typed" = declared on the base class (or its ancestors) in the typings; "untyped" = neither typed nor defined or
  // assigned by the subclass itself, i.e. a host instance internal (or something set from outside the class).
  const subclassThis = D();
  for (let ci = 0; ci < classes.length; ci++) {
    const c = classes[ci]; if (!c.extendsText) continue;
    const m = /^\(?\s*(?:([A-Za-z_$][\w$]*)\s*\.\s*(?:default\s*\.\s*)?)?([A-Za-z_$][\w$]*)\s*\)?$/.exec(c.extendsText);
    if (!m) continue;
    let base = null;
    if (m[1]) { if (obsidianAliases.has(m[1])) base = m[2]; }
    else for (const [exp, info] of Object.entries(destructured.obsidian || {})) if (info.locals.includes(m[2])) base = exp;
    if (!base) continue;
    const body = code.slice(c.bodyStart, c.bodyEnd);
    const own = new Set(classDirect(ci).map(([f]) => f.name));
    for (const x of body.matchAll(/this\s*\.\s*([A-Za-z_$][\w$]*)\s*=(?!=)/g)) own.add(x[1]);
    for (let p = 1, d = 1, last = '{'; p < body.length; p++) { // class fields: `name = …;` / `name;` directly in the class body
      const ch = body[p];
      if (ch === '{' || ch === '(' || ch === '[') { d++; last = ch; }
      else if (ch === '}' || ch === ')' || ch === ']') { d--; last = ch; }
      else if (d === 1 && (last === '{' || last === ';' || last === '}') && /[A-Za-z_$]/.test(ch)) {
        const id = /^[A-Za-z_$][\w$]*/.exec(body.slice(p, p + 80))[0];
        p += id.length - 1;
        if (id === 'static' || id === 'async' || id === 'get' || id === 'set') continue;
        const nx = body[skipWs(c.bodyStart + p + 1) - c.bodyStart];
        if (nx === '=' || nx === ';') own.add(id);
        last = 'x';
      } else if (ch !== ' ' && ch !== '\n' && ch !== '\t' && ch !== '\r') last = ch;
    }
    const known = dts ? dts.allMembers(base) : new Set();
    const rec = (subclassThis[base] ||= { classes: 0, typed: D(), untyped: D() }); rec.classes++;
    for (const x of body.matchAll(/this\s*\.\s*([A-Za-z_$][\w$]*)/g)) { if (own.has(x[1])) continue; inc(known.has(x[1]) ? rec.typed : rec.untyped, x[1]); }
  }
  for (const rec of Object.values(subclassThis)) { rec.typed = sortObj(rec.typed); rec.untyped = sortObj(rec.untyped); }
  const inOnload = (pos) => pluginClasses.some((pc) => pc.spans.some(([a, b]) => pos >= a && pos < b));
  for (const s of memberSites) if (inOnload(s.pos)) { const e = moduleMembers[s.module][s.member]; e.onload = (e.onload || 0) + 1; }

  // --- (c) app.* chains
  const appMembers = D(); // sub -> member -> { count, call, onload, args }
  const appChains = D();
  const readChain = (p, max) => {
    const segs = []; let isCall = false, arg = null;
    for (;;) {
      let q = skipWs(p);
      if (segs.length >= max) { p = q; break; }
      if (code[q] === '?' && code[q + 1] === '.') q += 2;
      else if (code[q] === '.' && code[q + 1] !== '.') q += 1;
      else if (code[q] === '[') {
        const r = skipWs(q + 1); const lit = strAt(r);
        if (lit === null) break;
        const e = skipWs(strEnd(r)); if (code[e] !== ']') break;
        segs.push(`["${lit}"]`); p = e + 1; continue;
      } else break;
      q = skipWs(q);
      if (code[q] === '[') { p = q; continue; }
      const id = identAt(q); if (!id) break;
      segs.push(id); p = q + id.length;
    }
    const q = skipWs(p);
    if (code[q] === '(') { isCall = true; arg = argValue(skipWs(q + 1)); }
    return { segs, isCall, arg };
  };
  const recordChain = (sub, rest, isCall, arg, pos) => {
    const first = rest[0] ?? '(ref)';
    const e = ((appMembers[sub] ||= D())[first] ||= { count: 0, call: 0 });
    e.count++; if (isCall && rest.length === 1) { e.call++; if (arg !== null && arg[0] !== "~") inc((e.args ||= D()), arg); }
    if (inOnload(pos)) e.onload = (e.onload || 0) + 1;
    if (rest.length) inc(appChains, sub + rest.slice(0, 3).map((s) => (s[0] === '[' ? s : '.' + s)).join(''));
    if (rest.length >= 2 && sub !== 'app') {
      const key = `${sub}.${rest[0]}`;
      if (key === 'vault.adapter' || key === 'workspace.activeLeaf' || key === 'internalPlugins.plugins' || key === 'workspace.activeEditor') {
        const e2 = ((appMembers[key] ||= D())[rest[1]] ||= { count: 0, call: 0 });
        e2.count++; if (isCall && rest.length === 2) { e2.call++; if (arg !== null && arg[0] !== "~") inc((e2.args ||= D()), arg); }
      }
    }
  };
  {
    const guarded = Object.keys(APP_SUBOBJECTS_GUARDED);
    const re = new RegExp(`(?<![\\w$])(app|${APP_SUBOBJECTS.join('|')}|${guarded.join('|')})(?=\\s*(?:\\?\\.|\\.(?!\\.)|\\[))`, 'g'); let m;
    while ((m = re.exec(code))) {
      const anchor = m[1]; const end = m.index + anchor.length;
      const pre = code.slice(Math.max(0, m.index - 8), m.index);
      const afterDot = /\.\s*$/.test(pre);
      if (anchor !== 'app' && /(?<![\w$])app\s*\??\.\s*$/.test(pre)) continue; // covered by the `app` anchor
      const { segs, isCall, arg } = readChain(end, 5);
      if (!segs.length) continue;
      if (anchor === 'app') {
        if (APP_SUBOBJECTS.includes(segs[0]) || guarded.includes(segs[0])) {
          inc(((appMembers.app ||= D())[segs[0]] ||= { count: 0, call: 0 }), 'count');
          recordChain(segs[0], segs.slice(1), isCall, arg, m.index);
        } else recordChain('app', segs, isCall, arg, m.index);
      } else if (guarded.includes(anchor)) {
        if (!afterDot || !APP_SUBOBJECTS_GUARDED[anchor].includes(segs[0])) continue;
        recordChain(anchor, segs, isCall, arg, m.index);
      } else recordChain(anchor, segs, isCall, arg, m.index);
    }
  }
  if (dts) {
    for (const [sub, mem] of Object.entries(appMembers)) {
      const cls = SUBOBJECT_CLASS[sub];
      const known = cls ? dts.allMembers(cls) : null;
      for (const [name, e] of Object.entries(mem)) {
        if (name === "(ref)") continue;
        e.public = known ? known.has(name) : false;
        if (sub === "vault.adapter" && !e.public) { // typed only on a concrete adapter class
          for (const concrete of ["FileSystemAdapter", "CapacitorAdapter"]) if (dts.allMembers(concrete).has(name)) { e.public = true; e.typedOnlyOn = concrete; break; }
        }
      }
    }
  }

  // --- events and literal-argument facts
  const events = { on: D(), trigger: D() };
  {
    const re = /([A-Za-z_$][\w$]*|\))\s*(?:\?\.|\.)\s*(on|trigger|tryTrigger)\s*\(\s*(?=["'`])/g; let m;
    while ((m = re.exec(code))) {
      const lit = strAt(re.lastIndex); if (lit === null) continue;
      const recv = ['workspace', 'vault', 'metadataCache'].includes(m[1]) ? m[1] : '?';
      const bucket = events[m[2] === 'on' ? 'on' : 'trigger'];
      inc((bucket[recv] ||= D()), lit);
    }
  }
  const literalArgs = D();
  {
    const re = new RegExp(`(?<![\\w$])(${LITERAL_ARG_METHODS.join('|')})\\s*\\)?\\s*\\(\\s*`, 'g'); let m;
    while ((m = re.exec(code))) {
      const v = argValue(re.lastIndex);
      inc((literalArgs[m[1]] ||= D()), v === null ? '<expr>' : v);
    }
  }
  const commands = D(); let commandsNonLiteral = 0;
  for (const m of code.matchAll(/addCommand\s*\(\s*\{/g)) {
    const from = m.index + m[0].length; const window = code.slice(from, from + 400);
    const im = /(?:^|[,{\s])id\s*:\s*/.exec(window);
    const v = im ? argValueLoose(from + im.index + im[0].length) : null;
    if (v === null) commandsNonLiteral++; else inc(commands, v);
  }
  function argValueLoose(p) { const s = strAt(p); if (s !== null) return s; const id = identAt(p); if (id) { const v = resolveIdent(id); if (v !== null) return '~' + v; } return null; }
  const viewTypes = D();
  for (const m of code.matchAll(/getViewType\s*\(\s*\)\s*\{\s*return\s*/g)) { const v = argValueLoose(m.index + m[0].length); inc(viewTypes, v === null ? '<expr>' : v); }
  const icons = D();
  for (const re of [/\.\s*setIcon\s*\(\s*(?=["'`])/g, /setIcon\s*\)?\s*\(\s*[^,()"'`]+,\s*(?=["'`])/g, /addRibbonIcon\s*\(\s*(?=["'`])/g,
    /getIcon\s*\(\s*\)\s*\{\s*return\s*(?=["'`])/g, /(?<![\w$])icon\s*:\s*(?=["'`])/g, /setIcon\s*\)?\s*\(\s*(?=["'`])/g]) {
    let m; while ((m = re.exec(code))) { const s = strAt(re.lastIndex); if (s !== null && /^[a-z0-9][\w-]*$/i.test(s)) inc(icons, s); }
  }

  // --- (d) globals
  // A watched identifier counts as a global reference only when no enclosing function (and not the bundle top level)
  // declares that name; parameters are recognised by position inside the header of the next function scope.
  const globalsUsed = D();
  const firstFnAfter = (pos) => { let lo = 0, hi = fnStarts.length - 1, ans = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (fnStarts[mid] > pos) { ans = mid; hi = mid - 1; } else lo = mid + 1; } return ans; };
  for (let h = 0; h < lex.watchHits.length; h += 2) {
    const name = lex.watchHits[h], pos = lex.watchHits[h + 1];
    let local = lex.topDecl.has(name);
    for (let f = fnAt(pos); f >= 0 && !local; f = fns[f].parent) if (fns[f].decl.has(name)) local = true;
    if (!local) { const nf = firstFnAfter(pos); if (nf >= 0 && fns[nf].exprStart <= pos && fns[nf].decl.has(name)) local = true; }
    const e = (globalsUsed[name] ||= { count: 0, localRefs: 0 });
    if (local) e.localRefs++; else e.count++;
  }
  for (const k of Object.keys(globalsUsed)) if (!globalsUsed[k].count) delete globalsUsed[k];
  const windowMembers = D();
  for (const m of code.matchAll(/(?<![\w$])(window|globalThis|self|activeWindow)\s*\.\s*([A-Za-z_$][\w$]*)/g)) inc(windowMembers, `${m[1] === 'activeWindow' ? 'activeWindow' : 'window'}.${m[2]}`);
  const protoHelpers = D();
  if (dts) {
    for (const [iface, c] of dts.globals.interfaces) {
      if (!PROTO_INTERFACES.has(iface)) continue;
      const isCtor = /Constructor$/.test(iface) || iface === 'Math';
      const recv = iface === 'Math' ? 'Math' : iface.replace(/Constructor$/, '');
      for (const name of c.inst) {
        let count;
        if (isCtor) count = [...code.matchAll(new RegExp(`(?<![\\w$.])${recv}\\s*\\.\\s*${escRe(name)}(?![\\w$])`, 'g'))].length;
        else count = lex.propCounts.get(name) || 0;
        if (!count) continue;
        const key = isCtor ? `${recv}.${name}` : name;
        const e = (protoHelpers[key] ||= { count, on: [], ambiguous: !isCtor && AMBIGUOUS_PROTO_NAMES.has(name) });
        if (!e.on.includes(iface)) e.on.push(iface);
      }
    }
  }
  const obsidianStatics = D();
  for (const [member, e] of Object.entries(moduleMembers.obsidian || {})) for (const [s, c] of Object.entries(e.statics)) {
    if (/^[A-Z]/.test(member) || member === 'moment') inc(obsidianStatics, `${member}.${s}`, c);
  }
  const browserApis = D();
  for (const [label, re] of BROWSER_API_PATTERNS) { re.lastIndex = 0; let c = 0; while (re.exec(code)) c++; if (c) browserApis[label] = c; }
  const requestApis = {
    'obsidian.requestUrl': moduleMembers.obsidian?.requestUrl?.count || 0,
    'obsidian.request': moduleMembers.obsidian?.request?.count || 0,
    'fetch()': browserApis['fetch()'] || 0,
    'XMLHttpRequest': browserApis.XMLHttpRequest || 0,
  };
  const bodyClassOps = D();
  for (const m of code.matchAll(/body\s*\.\s*(?:classList\s*\.\s*(add|remove|toggle|contains)|(addClass|removeClass|toggleClass|hasClass|addClasses|removeClasses))\s*\(\s*(?=["'`])/g)) {
    const s = strAt(m.index + m[0].length); if (s !== null) inc(bodyClassOps, `${m[1] || m[2]}:${s}`);
  }

  // --- receiver-agnostic name matches against the typings (instance methods survive minification as property names)
  const apiMemberNames = D();
  if (dts) {
    for (const [name, owners] of dts.memberOwners) {
      const c = lex.propCounts.get(name); if (!c) continue;
      apiMemberNames[name] = { count: c, owners: owners.slice(0, 6), generic: GENERIC_MEMBER_NAMES.has(name) || name.length <= 3 };
    }
  }
  const internalProbes = D();
  for (const name of INTERNAL_NAME_PROBES) {
    const c = lex.propCounts.get(name); if (!c) continue;
    internalProbes[name] = { count: c, inTypings: dts ? dts.memberOwners.has(name) : null };
  }

  // --- CSS facts carried inside main.js
  const jsCss = {
    varsRead: sortObj(fromPairs(lex.cssVarRefs)), varsDefined: sortObj(fromPairs(lex.cssVarDefs)),
    varsBareStrings: sortObj(fromPairs(lex.cssVarBare)),
  };
  if (host) {
    const hc = D(), weak = D();
    for (const [tk, c] of lex.strTokens) if (host.classes.has(tk)) (tk.includes('-') ? hc : weak)[tk] = c;
    jsCss.hostClassesInStrings = sortObj(hc);
    jsCss.hostClassesInStringsSingleWord = sortObj(weak);
    jsCss.varsReadHostDefined = Object.keys(jsCss.varsRead).filter((v) => host.vars.has(v));
  }

  // --- obsidian member verdicts against the typings
  const obsidianMembers = moduleMembers.obsidian || {};
  const notInTypings = D(), typeOnly = D();
  if (dts) {
    for (const [name, e] of Object.entries(obsidianMembers)) {
      e.inTypings = dts.runtimeExports.has(name);
      if (!e.inTypings) {
        const rec = { count: e.count, ...(samples ? { samples: memberSites.filter((s) => s.module === 'obsidian' && s.member === name).slice(0, 3).map((s) => `${lineCol(s.pos)} ${ctx(s.pos, 30, 70)}`) } : {}) };
        if (dts.typeExports.has(name)) typeOnly[name] = rec; else notInTypings[name] = rec;
      }
    }
  }
  for (const mm of Object.values(moduleMembers)) for (const e of Object.values(mm)) { if (!Object.keys(e.statics).length) delete e.statics; else e.statics = sortObj(e.statics); for (const k of ['extends', 'new', 'instanceof', 'call', 'eager']) if (!e[k]) delete e[k]; }

  const tier0 = {
    extendsAtLoad: Object.entries(obsidianMembers).filter(([, e]) => e.extends).map(([k]) => k).sort(),
    referencedEagerly: Object.entries(obsidianMembers).filter(([, e]) => e.eager).map(([k]) => k).sort(),
    referencedFromOnload: Object.entries(obsidianMembers).filter(([, e]) => e.onload).map(([k]) => k).sort(),
    appMembersFromOnload: Object.entries(appMembers).flatMap(([sub, mem]) => Object.entries(mem).filter(([, e]) => e.onload).map(([k]) => `${sub}.${k}`)).sort(),
    inheritedCallsFromOnload: pluginClasses.map((p) => p.inheritedCallsFromOnload),
  };

  return {
    lexer: { bytes: n, lines: lineStarts.length, functions: fns.length, classes: classes.length, health: lex.health,
      healthy: !lex.health.unbalancedClose && !lex.health.openAtEof && !lex.health.unterminated,
      minified: n / lineStarts.length > 400, lazyInitWrappers: wrappers.size, lazyInitWrappersReachedAtLoad: reachable.size,
      shadowedAliasHitsSkipped: shadowedSkipped },
    requires: fromPairs(Object.entries(modules).sort((a, b) => b[1].count - a[1].count)),
    moduleAliases: fromPairs([...aliasMap].reduce((acc, [name, list]) => { for (const a of list) { (acc.get(a.module) || acc.set(a.module, []).get(a.module)).push(name); } return acc; }, new Map())),
    obsidianMembers: sortObj(obsidianMembers),
    obsidianMembersNotInTypings: sortObj(notInTypings),
    obsidianTypeOnlyNamesUsedAsValues: sortObj(typeOnly),
    obsidianStatics: sortObj(obsidianStatics),
    otherModuleMembers: fromPairs(Object.entries(moduleMembers).filter(([k]) => k !== 'obsidian').map(([k, v]) => [k, sortObj(v)])),
    pluginClasses: pluginClasses.map(({ spans, ...rest }) => rest),
    subclassThisMembers: subclassThis,
    tier0Static: tier0,
    appMembers: fromPairs(Object.entries(appMembers).map(([k, v]) => [k, sortObj(v)])),
    appChains: sortObj(appChains),
    events,
    literalArgs: fromPairs(Object.entries(literalArgs).map(([k, v]) => [k, sortObj(v)])),
    commands: { ids: sortObj(commands), nonLiteral: commandsNonLiteral },
    viewTypes: sortObj(viewTypes),
    icons: sortObj(icons),
    globals: sortObj(globalsUsed),
    windowMembers: sortObj(windowMembers),
    protoHelpers: sortObj(protoHelpers),
    browserApis: sortObj(browserApis),
    requestApis,
    bodyClassOps: sortObj(bodyClassOps),
    apiMemberNames: sortObj(apiMemberNames),
    internalNameProbes: sortObj(internalProbes),
    jsCss,
  };
}

// ───────────────────────────────────────────────────────────────────────────── directory scan, merge, CLI

export function scanDir(dir, opts = {}) {
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  const manifestText = read('manifest.json');
  const manifest = manifestText ? JSON.parse(manifestText) : {};
  const main = read('main.js'), styles = read('styles.css'), theme = read('theme.css');
  const out = {
    id: manifest.id || manifest.name || path.basename(dir),
    type: main ? 'plugin' : 'theme',
    manifest: { id: manifest.id, name: manifest.name, version: manifest.version, minAppVersion: manifest.minAppVersion, isDesktopOnly: manifest.isDesktopOnly },
    files: { 'main.js': main ? main.length : null, 'styles.css': styles ? styles.length : null, 'theme.css': theme ? theme.length : null },
  };
  if (main) out.js = scanJs(main, opts);
  if (styles) out.css = scanCss(styles, opts.host);
  if (theme) out.css = scanCss(theme, opts.host);
  return out;
}

export function merge(results) {
  const acc = D();
  const add = (section, name, id, count) => {
    const e = ((acc[section] ||= D())[name] ||= { n: 0, total: 0, by: D() });
    if (!(id in e.by)) e.n++;
    e.by[id] = (e.by[id] || 0) + count; e.total += count;
  };
  const countOf = (v) => (typeof v === 'number' ? v : v.count ?? 1);
  for (const r of results) {
    const id = r.id;
    if (r.js) {
      const j = r.js;
      for (const [m, e] of Object.entries(j.requires)) { add('requires', m, id, e.count); if (e.eager) add('requiresEager', m, id, e.eager); }
      for (const [m, e] of Object.entries(j.obsidianMembers)) {
        add('obsidianMembers', m, id, e.count);
        if (e.extends) add('obsidianExtends', m, id, e.extends);
        if (e.instanceof) add('obsidianInstanceof', m, id, e.instanceof);
        if (e.new) add('obsidianNew', m, id, e.new);
      }
      for (const m of new Set([...j.tier0Static.extendsAtLoad, ...j.tier0Static.referencedEagerly, ...j.tier0Static.referencedFromOnload])) add('obsidianTier0Static', m, id, 1);
      for (const [m, e] of Object.entries(j.obsidianMembersNotInTypings)) add('obsidianMembersNotInTypings', m, id, e.count);
      for (const [m, c] of Object.entries(j.obsidianStatics)) add('obsidianStatics', m, id, c);
      for (const [mod, mm] of Object.entries(j.otherModuleMembers)) for (const [m, e] of Object.entries(mm)) add('otherModuleMembers', `${mod}#${m}`, id, e.count);
      for (const [sub, mem] of Object.entries(j.appMembers)) for (const [m, e] of Object.entries(mem)) {
        add('appMembers', `${sub}.${m}`, id, e.count);
        if (e.public === false) add('appMembersNotInTypings', `${sub}.${m}`, id, e.count);
        if (e.args) for (const [a, c] of Object.entries(e.args)) add('appCallArgs', `${sub}.${m}(${a})`, id, c);
      }
      for (const [m, c] of Object.entries(j.appChains)) add('appChains', m, id, c);
      for (const kindName of ['on', 'trigger']) for (const [recv, evs] of Object.entries(j.events[kindName])) for (const [ev, c] of Object.entries(evs)) add(kindName === 'on' ? 'eventsOn' : 'eventsTrigger', `${recv}:${ev}`, id, c);
      for (const [meth, vals] of Object.entries(j.literalArgs)) for (const [v, c] of Object.entries(vals)) add('literalArgs', `${meth}(${v})`, id, c);
      for (const [v, c] of Object.entries(j.icons)) add('icons', v, id, c);
      for (const [v, e] of Object.entries(j.globals)) add("globals", v, id, e.count);
      for (const [base, rec] of Object.entries(j.subclassThisMembers)) {
        for (const [n, k] of Object.entries(rec.typed)) add("subclassThisTyped", `${base}#${n}`, id, k);
        for (const [n, k] of Object.entries(rec.untyped)) add("subclassThisUntyped", `${base}#${n}`, id, k);
      }
      for (const [v, c] of Object.entries(j.windowMembers)) add('windowMembers', v, id, c);
      for (const [v, e] of Object.entries(j.protoHelpers)) add(e.ambiguous ? 'protoHelpersAmbiguous' : 'protoHelpers', v, id, e.count);
      for (const [v, c] of Object.entries(j.browserApis)) add('browserApis', v, id, c);
      for (const [v, c] of Object.entries(j.bodyClassOps)) add('bodyClassOps', v, id, c);
      for (const [v, e] of Object.entries(j.apiMemberNames)) add(e.generic ? 'apiMemberNamesGeneric' : 'apiMemberNames', v, id, e.count);
      for (const [v, e] of Object.entries(j.internalNameProbes)) if (e.inTypings === false) add('internalNameProbes', v, id, e.count);
      for (const pc of j.pluginClasses) for (const [v, c] of Object.entries(pc.inheritedCallsFromOnload)) add('pluginInheritedCallsFromOnload', v, id, c);
      for (const [v, c] of Object.entries(j.jsCss.varsRead)) add('cssVarsRead', v, id, c);
      for (const [v, c] of Object.entries(j.jsCss.varsBareStrings)) add('cssVarsBareInJs', v, id, c);
      for (const [v, c] of Object.entries(j.jsCss.hostClassesInStrings || {})) add('hostClassesInJs', v, id, c);
    }
    if (r.css) {
      const c = r.css;
      for (const [v, k] of Object.entries(c.varsRead)) if (!(v in c.varsDefined)) add('cssVarsRead', v, id, k);
      for (const [v, k] of Object.entries(c.varsDefined)) add('cssVarsDefined', v, id, k);
      for (const [v, k] of Object.entries(c.rootClasses)) add('cssRootClasses', v, id, k);
      for (const [v, k] of Object.entries(c.classesHostDefined || {})) add('cssHostClasses', v, id, k);
      for (const [v, k] of Object.entries(c.varsOverridingHost || {})) add('cssVarsOverridingHost', v, id, k);
      for (const [v, k] of Object.entries(c.attributes)) add('cssAttributes', v, id, k);
      for (const [v, k] of Object.entries(c.attributeValues)) add('cssAttributeValues', v, id, k);
    }
  }
  const out = D();
  for (const [section, entries] of Object.entries(acc)) {
    out[section] = fromPairs(Object.entries(entries).sort((a, b) => b[1].n - a[1].n || b[1].total - a[1].total || (a[0] < b[0] ? -1 : 1)));
  }
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const opt = { out: path.join(REPO, '.research', 'plugins', '_scan'), dts: path.join(REPO, 'node_modules', 'obsidian', 'obsidian.d.ts'), hostCss: null, samples: false, quiet: false };
  const dirs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') opt.out = path.resolve(args[++i]);
    else if (a === '--dts') opt.dts = path.resolve(args[++i]);
    else if (a === '--host-css') opt.hostCss = path.resolve(args[++i]);
    else if (a === '--samples') opt.samples = true;
    else if (a === '--quiet') opt.quiet = true;
    else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n')); return; }
    else dirs.push(path.resolve(a));
  }
  if (!dirs.length) { console.error('usage: scan-plugin-api.mjs [--out dir] [--dts file] [--host-css file] [--samples] <plugin-or-theme-dir>...'); process.exit(2); }
  const dts = fs.existsSync(opt.dts) ? parseDts(fs.readFileSync(opt.dts, 'utf8')) : null;
  if (!dts) console.error(`warning: typings not found at ${opt.dts}; "in typings" checks are skipped`);
  const host = opt.hostCss ? loadHostCss(opt.hostCss) : null;
  fs.mkdirSync(opt.out, { recursive: true });
  const results = [];
  for (const dir of dirs) {
    const t0 = Date.now();
    const r = scanDir(dir, { dts, host, samples: opt.samples });
    r.scannedFrom = dir;
    results.push(r);
    fs.writeFileSync(path.join(opt.out, `${r.id}.json`), JSON.stringify(r, null, 1));
    if (!opt.quiet) {
      const j = r.js;
      console.log(`${r.id} ${r.manifest.version ?? ''} (${r.type}) ${Date.now() - t0}ms` + (j ? ` — lexer ${j.lexer.healthy ? 'ok' : 'UNHEALTHY ' + JSON.stringify(j.lexer.health)}; ` +
        `${Object.keys(j.requires).length} modules, ${Object.keys(j.obsidianMembers).length} obsidian members (${Object.keys(j.obsidianMembersNotInTypings).length} not in typings)` : '') +
        (r.css ? `; css: ${Object.keys(r.css.classes).length} classes, ${Object.keys(r.css.varsRead).length} vars read, ${Object.keys(r.css.varsDefined).length} defined` : ''));
    }
  }
  const merged = { generatedBy: 'tools/compat/scan-plugin-api.mjs', inputs: results.map((r) => ({ id: r.id, type: r.type, ...r.manifest })), merged: merge(results) };
  fs.writeFileSync(path.join(opt.out, 'merged.json'), JSON.stringify(merged, null, 1));
  if (!opt.quiet) console.log(`wrote ${results.length} scans + merged.json to ${opt.out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
