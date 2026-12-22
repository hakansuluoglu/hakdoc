async function boot(): Promise<void> {
  const el = document.createElement('pre');
  el.style.cssText = 'font: 14px/1.5 ui-monospace, monospace; padding: 24px; color: #ddd; background: #1e1e1e; margin: 0; min-height: 100vh;';
  document.body.style.margin = '0';
  document.body.appendChild(el);
  try {
    const health = await (await fetch('/api/health')).json();
    el.textContent = `HakDoc ${health.version}\nserver: ok\nvault: ${health.vault}`;
  } catch (error) {
    el.textContent = `HakDoc\nserver unreachable: ${String(error)}`;
  }
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // Offline shell is an enhancement; the app works without it.
  });
}

void boot();
