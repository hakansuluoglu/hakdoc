import { describe, expect, it } from 'vitest';
import { diffTexts, parseUnifiedDiff, renderDiff } from './diff';
import { configuredProviders, hostOf, isOwnMachine, providerPrivacy, providersOf } from './privacy';
import { connectSnippets, maskedSnippets, TOKEN_MASK } from './snippets';
import { hasString, t } from './strings';
import { configuredStatus, unconfiguredStatus } from './testing';

const URL = 'https://pi.tail1234.ts.net:8443/mcp';
const TOKEN = 'tok-SECRET-0123456789';

describe('connection snippets', () => {
  it('builds the Claude Code command in the documented form', () => {
    expect(connectSnippets(URL, TOKEN).claudeCode).toBe(`claude mcp add --transport http hakdoc ${URL} --header "Authorization: Bearer ${TOKEN}"`);
  });

  it('builds a generic JSON entry from the address and the Authorization header', () => {
    expect(JSON.parse(connectSnippets(URL, TOKEN).json)).toEqual({
      mcpServers: { hakdoc: { type: 'http', url: URL, headers: { Authorization: `Bearer ${TOKEN}` } } },
    });
  });

  it('builds the Claude Desktop entry that starts the mcp-remote bridge, with the header passed through the environment', () => {
    expect(JSON.parse(connectSnippets(URL, TOKEN).claudeDesktop)).toEqual({
      mcpServers: {
        hakdoc: {
          command: 'npx',
          args: ['mcp-remote', URL, '--header', 'Authorization:${AUTH_HEADER}'],
          env: { AUTH_HEADER: `Bearer ${TOKEN}` },
        },
      },
    });
  });

  it('adds the bridge switch for a plain-HTTP address', () => {
    const args = JSON.parse(connectSnippets('http://pi:14296/mcp', TOKEN).claudeDesktop).mcpServers.hakdoc.args;
    expect(args).toEqual(['mcp-remote', 'http://pi:14296/mcp', '--header', 'Authorization:${AUTH_HEADER}', '--allow-http']);
  });

  it('never shows the token in the masked form', () => {
    const masked = maskedSnippets(URL);
    for (const text of Object.values(masked)) {
      expect(text).toContain(TOKEN_MASK);
      expect(text).not.toContain(TOKEN);
    }
    expect(masked.claudeCode).toContain(URL);
  });
});

describe('diff', () => {
  const DIFF = '--- Plan.md\n+++ Plan.md\n@@ -1,3 +1,3 @@\n # Plan\n \n-- [ ] first item\n+- [x] first item\n@@ -10,2 +10,3 @@\n tail\n+added line\n end\n\\ No newline at end of file\n';

  it('parses a unified diff into numbered rows and separates hunks', () => {
    const rows = parseUnifiedDiff(DIFF);
    expect(rows.map((row) => row.kind)).toEqual(['ctx', 'ctx', 'del', 'add', 'hunk', 'ctx', 'add', 'ctx']);
    expect(rows[2]).toEqual({ kind: 'del', text: '- [ ] first item', oldNo: 3 });
    expect(rows[3]).toEqual({ kind: 'add', text: '- [x] first item', newNo: 3 });
    expect(rows[6]).toEqual({ kind: 'add', text: 'added line', newNo: 11 });
    expect(rows[7]).toMatchObject({ kind: 'ctx', text: 'end', oldNo: 11, newNo: 12 });
  });

  it('returns nothing for an empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });

  it('computes the rows between two texts', () => {
    const rows = diffTexts('one\ntwo\nthree\n', 'one\n2\nthree\nfour\n');
    expect(rows.filter((row) => row.kind === 'del').map((row) => row.text)).toEqual(['two']);
    expect(rows.filter((row) => row.kind === 'add').map((row) => row.text)).toEqual(['2', 'four']);
    expect(diffTexts('same', 'same')).toEqual([]);
  });

  it('draws rows whose meaning does not depend on colour, and keeps each line\'s own direction', () => {
    const el = renderDiff(document.body.createDiv(), parseUnifiedDiff(DIFF), 'Changes in Plan.md');
    expect(el.getAttribute('aria-label')).toBe('Changes in Plan.md');
    const added = el.querySelector('.hakdoc-agent-diff-line.mod-add')!;
    expect(added.querySelector('.hakdoc-agent-diff-mark')!.textContent).toBe('+');
    expect(added.querySelector('.hakdoc-agent-sr')!.textContent).toBe('added: ');
    expect(added.querySelector('.hakdoc-agent-diff-text')!.getAttribute('dir')).toBe('auto');
    expect(el.querySelector('.hakdoc-agent-diff-line.mod-del .hakdoc-agent-sr')!.textContent).toBe('removed: ');
  });
});

describe('where notes go', () => {
  it('tells the owner\'s own machines from a hosted provider', () => {
    for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://192.168.1.20:11434/v1', 'http://10.0.0.5/v1', 'http://100.101.102.103:11434/v1', 'http://pi:11434/v1', 'http://mac.tail1234.ts.net:11434/v1', 'http://box.local/v1', 'http://[::1]:11434/v1']) {
      expect(isOwnMachine(url), url).toBe(true);
    }
    for (const url of ['https://api.openai.com/v1', 'https://openrouter.ai/api/v1', 'http://8.8.8.8/v1', 'http://100.200.1.1/v1', undefined, 'not a url']) {
      expect(isOwnMachine(url), String(url)).toBe(false);
    }
    expect(hostOf('http://pi:11434/v1')).toBe('pi:11434');
  });

  it('says exactly where note text goes for each kind of provider', () => {
    expect(providerPrivacy({ id: 'anthropic', label: 'Claude API', configured: true, model: 'm' }, 'settings')).toBe(t('settings.privacy.cloud', { provider: 'Claude API' }));
    expect(providerPrivacy({ id: 'openai', label: 'OpenAI-compatible', configured: true, model: 'llama', baseUrl: 'http://pi:11434/v1' }, 'settings')).toBe(t('settings.privacy.local', { host: 'pi:11434' }));
    expect(providerPrivacy({ id: 'openai', label: 'OpenAI-compatible', configured: true, model: 'gpt', baseUrl: 'https://api.openai.com/v1' }, 'welcome')).toBe(t('welcome.privacy.openai', { host: 'api.openai.com' }));
    expect(providerPrivacy(undefined, 'settings')).toBe(t('settings.privacy.none'));
    expect(providerPrivacy(undefined, 'welcome')).toBe('');
  });

  it('lists the providers of a status, also from a server that does not send the list', () => {
    expect(configuredProviders(unconfiguredStatus())).toEqual([]);
    expect(configuredProviders(configuredStatus()).map((provider) => provider.id)).toEqual(['anthropic']);
    const { providers: _providers, ...old } = configuredStatus();
    expect(providersOf(old)).toEqual([{ id: 'anthropic', label: 'Claude API', configured: true, model: 'claude-opus-5-6' }]);
    expect(providersOf(null)).toEqual([]);
  });
});

describe('strings', () => {
  it('fills placeholders and leaves unknown ones alone', () => {
    expect(t('ctx.lines', { from: 12, to: 18 })).toBe('lines 12–18');
    expect(t('ctx.lines', { from: 12 })).toBe('lines 12–{to}');
    expect(hasString('end.error.rate_limited')).toBe(true);
    expect(hasString('end.error.nope')).toBe(false);
  });
});
