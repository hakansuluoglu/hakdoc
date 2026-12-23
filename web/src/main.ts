// Entry point. It carries only what the first screen needs: the stylesheet (the splash is already
// in index.html). Everything else — the global helpers, the app, the service worker registration —
// is in `start.ts` and the chunks it loads, which index.html preloads in parallel.
import './styles/index.css';
import.meta.glob('./styles/core/*.css', { eager: true });

void import('./start');
