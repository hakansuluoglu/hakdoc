// "Changes made by outside agents": the most recent writes that came in over MCP, each with its
// diff and an undo. Read over plain requests (no stream), so it can sit in the settings screen.
import type { Change, SessionSummary } from '@shared/agent/protocol.ts';
import { renderChangeCard, type ChangeCardUi } from './change-card';
import type { AgentHost } from './host';
import { toFailure, type AgentApiLike, type LoadState } from './store';
import { t } from './strings';
import { shortTime, textButton } from './ui';

const PAGE = 8;

interface ExternalChange {
  change: Change;
  client: string;
  at: number;
}

interface PendingRef {
  changeId: string;
  client: string;
  at: number;
}

export class ExternalChanges {
  readonly el: HTMLElement;
  state: LoadState = 'idle';
  items: ExternalChange[] = [];
  private readonly api: Pick<AgentApiLike, 'sessions' | 'session' | 'change' | 'undoChange'>;
  private readonly host: AgentHost;
  /** Changes known by id but not fetched yet, newest first. */
  private queue: PendingRef[] = [];
  private readonly ui = new Map<string, ChangeCardUi>();
  private generation = 0;

  constructor(parent: HTMLElement, api: Pick<AgentApiLike, 'sessions' | 'session' | 'change' | 'undoChange'>, host: AgentHost) {
    this.el = parent.createDiv('hakdoc-agent-external');
    this.api = api;
    this.host = host;
    this.render();
  }

  /** Stop: results of requests still in flight are dropped. */
  destroy(): void {
    this.generation++;
  }

  async load(): Promise<void> {
    const generation = ++this.generation;
    this.state = 'loading';
    this.items = [];
    this.queue = [];
    this.render();
    try {
      const sessions: SessionSummary[] = (await this.api.sessions()).filter((session) => session.kind === 'external');
      const refs: PendingRef[] = [];
      // Each record holds one client's writes of one day; the list is newest first.
      for (const session of sessions) {
        const { turns } = await this.api.session(session.id);
        if (generation !== this.generation) return;
        for (const turn of turns) {
          for (const changeId of turn.changeIds) {
            if (!turn.pruned) refs.push({ changeId, client: session.client ?? session.title, at: turn.startedAt });
          }
        }
      }
      refs.sort((a, b) => b.at - a.at);
      this.queue = refs;
      await this.fetchPage(generation);
      if (generation !== this.generation) return;
      this.state = 'ready';
    } catch {
      if (generation !== this.generation) return;
      this.state = 'error';
    }
    this.render();
  }

  private async fetchPage(generation: number): Promise<void> {
    const page = this.queue.splice(0, PAGE);
    const loaded = await Promise.all(
      page.map((ref) =>
        this.api.change(ref.changeId).then(
          (contents): ExternalChange => ({ change: contents.change, client: ref.client, at: ref.at }),
          // Removed by retention between the two requests.
          () => null,
        ),
      ),
    );
    if (generation !== this.generation) return;
    for (const item of loaded) if (item) this.items.push(item);
  }

  private async more(): Promise<void> {
    const generation = this.generation;
    await this.fetchPage(generation);
    if (generation === this.generation) this.render();
  }

  private async undo(change: Change, force: boolean): Promise<void> {
    this.ui.set(change.id, { busy: true });
    this.render();
    try {
      const result = await this.api.undoChange(change.id, force);
      const blocked = result.conflicts.length > 0;
      if (!blocked || result.restored.length > 0) {
        const item = this.items.find((entry) => entry.change.id === change.id);
        if (item) item.change = { ...item.change, status: 'undone' };
      }
      this.ui.set(change.id, {
        busy: false,
        conflict: blocked,
        message: blocked ? t('change.undo.conflict', { paths: result.conflicts.map((conflict) => conflict.path).join(', ') }) : '',
      });
    } catch (error) {
      this.ui.set(change.id, { busy: false, message: t('change.error', { message: toFailure(error).message }) });
    }
    this.render();
  }

  render(): void {
    const { el } = this;
    el.empty();
    const head = el.createDiv('hakdoc-agent-external-head');
    head.createEl('h3', { cls: 'hakdoc-agent-connect-heading', text: t('external.heading') });
    const refresh = textButton(head, t('external.refresh'), { icon: 'lucide-rotate-cw' });
    refresh.disabled = this.state === 'loading';
    refresh.addEventListener('click', () => void this.load());

    if (this.state === 'idle' || this.state === 'loading') {
      el.createEl('p', { cls: 'hakdoc-agent-muted', text: t('external.loading'), attr: { role: 'status' } });
      return;
    }
    if (this.state === 'error') {
      el.createEl('p', { cls: 'hakdoc-agent-inline-error', text: t('external.failed'), attr: { role: 'alert' } });
      return;
    }
    if (this.items.length === 0) {
      el.createEl('p', { cls: 'hakdoc-agent-muted', text: t('external.empty') });
      return;
    }
    const list = el.createEl('ul', { cls: 'hakdoc-agent-external-list' });
    for (const item of this.items) {
      const row = list.createEl('li', { cls: 'hakdoc-agent-external-item' });
      const meta = row.createDiv('hakdoc-agent-external-meta');
      meta.createSpan({ cls: 'hakdoc-agent-external-client', text: t('external.by', { client: item.client }), attr: { dir: 'auto' } });
      meta.createSpan({ cls: 'hakdoc-agent-turn-time', text: shortTime(item.at) });
      renderChangeCard(row, item.change, this.host, { undo: (change, force) => void this.undo(change, force) }, this.ui.get(item.change.id));
    }
    if (this.queue.length > 0) textButton(el, t('external.more'), { icon: 'lucide-chevron-down' }).addEventListener('click', () => void this.more());
  }
}
