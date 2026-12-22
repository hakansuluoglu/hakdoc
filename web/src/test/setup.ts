// Shared setup for web unit tests (happy-dom). Feature modules add their own helpers next to their tests.
import { installGlobals } from '../obsidian/base/globals';

// Every web test runs with the global helpers and prototype extensions in place, as plugin and app
// code does in the browser (`createEl`, `el.addClass`, `activeDocument`, `window.moment`, ...).
installGlobals(window);
