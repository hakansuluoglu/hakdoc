import moment from 'moment';
import { normalizeVaultPath } from '../../vault/paths.ts';
import { ToolFailure } from '../errors.ts';
import { checkContentSize, type ToolChange, type ToolContext } from './common.ts';
import { appendMarkdown, createPlan, existingFile, modifyPlan } from './write.ts';

const CONFIG_DIR = '.obsidian';

/** A JSON file of the vault's config folder. The server reads it itself; it is not the agent's to see. */
async function readConfig(ctx: ToolContext, name: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse((await ctx.vault.read(`${CONFIG_DIR}/${name}`)).toString('utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function asFolder(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    return normalizeVaultPath(value);
  } catch {
    return '';
  }
}

/**
 * The user's clock for this turn, with the UTC offset their client reported. The server's own clock
 * is not used: it runs in UTC in the container, and near midnight that is another day.
 */
function userNow(ctx: ToolContext): moment.Moment {
  const reported = moment.parseZone(ctx.localTime, moment.ISO_8601, true);
  return reported.isValid() ? reported : moment();
}

/**
 * Template variables of the core daily-notes feature (design/compat/vault-format.md section 6.4):
 * `{{title}}`, `{{date}}`, `{{time}}` and the `{{date:FORMAT}}` / `{{time:FORMAT}}` forms, matched
 * without regard to case. `date` and `time` are the current moment, not the note's date.
 */
export function fillTemplate(template: string, title: string, now: moment.Moment): string {
  return template
    .replace(/\{\{title\}\}/gi, () => title)
    .replace(/\{\{(date|time)(?::([^}]*))?\}\}/gi, (_match, kind: string, format: string | undefined) =>
      now.format(format ?? (kind.toLowerCase() === 'date' ? 'YYYY-MM-DD' : 'HH:mm')),
    );
}

export async function appendToDailyNote(
  ctx: ToolContext,
  input: { content: string; date?: string; heading?: string },
): Promise<ToolChange> {
  if (input.content.trim() === '') throw new ToolFailure('content must not be empty.');
  const now = userNow(ctx);
  const day = input.date === undefined ? now.clone() : moment(input.date, 'YYYY-MM-DD', true);
  if (!day.isValid()) throw new ToolFailure(`date "${input.date}" is not a calendar date in the form YYYY-MM-DD.`);

  const settings = await readConfig(ctx, 'daily-notes.json');
  const format = typeof settings.format === 'string' && settings.format.trim() !== '' ? settings.format : 'YYYY-MM-DD';
  let folder = asFolder(settings.folder);
  if (folder === '') {
    // No daily-notes folder: the vault's location for new notes applies (vault-format.md section 2.6).
    const app = await readConfig(ctx, 'app.json');
    const configured = asFolder(app.newFileFolderPath);
    if (app.newFileLocation === 'folder' && configured !== '' && (await ctx.vault.stat(configured))?.type === 'folder') {
      folder = configured;
    }
  }
  const name = day.format(format).trim();
  const wanted = (folder === '' ? '' : folder + '/') + name + '.md';

  // An existing daily note is found without regard to case, as the app does.
  let target = wanted;
  const lowered = wanted.toLowerCase();
  for (const entry of await ctx.vault.tree()) {
    if (entry.type === 'file' && entry.path.toLowerCase() === lowered) {
      target = entry.path;
      break;
    }
  }
  let vaultPath: string;
  try {
    vaultPath = await ctx.paths.resolve(target, 'write');
  } catch (error) {
    if (error instanceof ToolFailure) {
      throw new ToolFailure(`The daily note for ${day.format('YYYY-MM-DD')} cannot be written by the agent: ${error.message}`);
    }
    throw error;
  }

  const file = await existingFile(ctx, vaultPath);
  if (file) {
    const after = appendMarkdown(file.text, input.content, input.heading);
    checkContentSize(after, vaultPath);
    return modifyPlan(file, after, { created: false });
  }

  let base = '';
  const templateSetting = typeof settings.template === 'string' ? settings.template.trim() : '';
  if (templateSetting !== '') {
    const templatePath = asFolder(/\.[^./]+$/.test(templateSetting) ? templateSetting : templateSetting + '.md');
    const template = templatePath === '' ? null : await ctx.vault.read(templatePath).catch(() => null);
    if (template) base = fillTemplate(template.toString('utf8'), name, now);
  }
  const after = appendMarkdown(base, input.content, input.heading);
  checkContentSize(after, vaultPath);
  return createPlan(vaultPath, after, { created: true });
}
