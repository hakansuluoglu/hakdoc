// Template variables of the core features (design/compat/vault-format.md §6.4). The server-side
// agent fills daily-note templates with the same two expressions (server/agent/tools/daily.ts);
// keep the two in step.
import { moment } from '@obsidian';

export const DEFAULT_DATE_FORMAT = 'YYYY-MM-DD';
export const DEFAULT_TIME_FORMAT = 'HH:mm';

type Moment = ReturnType<typeof moment>;

export interface TemplateContext {
  /** What `{{title}}` becomes. */
  title: string;
  /** The moment `{{date}}` and `{{time}}` show; the current one when omitted. */
  now?: Moment;
  /** Format of a bare `{{date}}`; daily and unique notes always use the default. */
  dateFormat?: string;
  /** Format of a bare `{{time}}`. */
  timeFormat?: string;
}

/**
 * Replaces `{{title}}`, `{{date}}`, `{{time}}` and the `{{date:FORMAT}}` / `{{time:FORMAT}}` forms,
 * without regard to case. `date` and `time` are interchangeable once a format is given. Any other
 * `{{...}}` text stays as it is.
 */
export function fillTemplate(template: string, context: TemplateContext): string {
  const now = context.now ?? moment();
  const dateFormat = context.dateFormat || DEFAULT_DATE_FORMAT;
  const timeFormat = context.timeFormat || DEFAULT_TIME_FORMAT;
  return template
    .replace(/\{\{title\}\}/gi, () => context.title)
    .replace(/\{\{(date|time)(?::([^}]*))?\}\}/gi, (_match, kind: string, format: string | undefined) =>
      now.format(format ?? (kind.toLowerCase() === 'date' ? dateFormat : timeFormat)),
    );
}

/** The vault path of a template setting: `.md` is appended when the path has no extension. */
export function templatePath(setting: string | undefined | null): string {
  const value = (setting ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (value === '') return '';
  return /\.[^./]+$/.test(value) ? value : `${value}.md`;
}
