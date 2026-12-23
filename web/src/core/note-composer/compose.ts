// The text operations of the note composer: what the source note keeps, what the target note gets.
import { getFrontMatterInfo, parseYaml, stringifyYaml } from '@obsidian';
import { fillTemplate } from '../templates/variables';

export type ReplacementText = 'link' | 'embed' | 'none';

/** What a new note's name may not hold, as the notice lists it: `/` separates folders. */
export const UNSAFE_NAME_CHARS = '* " \\ < > : | ? # ^ [ ]';

/** A heading as the name of the note it moves to: characters a name may not hold become spaces. */
export function noteNameFromHeading(heading: string): string {
  return heading
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether the note `name` (folders before a `/` allowed) cannot be created: a file system the vault
 * is synced with refuses the name, or a link to the note would break, as `[[C# tips]]` points at "C".
 */
export function isUnsafeNoteName(name: string): boolean {
  return /[\\:*?"<>|#^[\]]/.test(name.slice(name.lastIndexOf('/') + 1));
}

/** What takes the place of an extracted range. `link` is the plain link to the target note. */
export function replacementFor(kind: ReplacementText, link: string, removed: string, block: boolean): string {
  // The blank lines that separated the range from what follows stay where they are.
  const tail = block ? (/\s*$/.exec(removed)?.[0] ?? '') : '';
  if (kind === 'none') return '';
  const text = kind === 'embed' ? `!${link}` : link;
  if (!block) return text;
  return text + (tail === '' ? '' : tail.includes('\n') ? tail : '\n');
}

/** Extracted content as the body of a note: no blank lines around it, one newline at the end. */
export function tidyContent(content: string): string {
  const trimmed = content.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '');
  return trimmed === '' ? '' : `${trimmed}\n`;
}

/** `addition` after `existing`, separated by one blank line. */
export function appendContent(existing: string, addition: string): string {
  if (addition.trim() === '') return existing;
  if (existing.trim() === '') return addition;
  return `${existing.replace(/\s+$/, '')}\n\n${addition.replace(/^(?:[ \t]*\r?\n)+/, '')}`;
}

export interface ComposerTemplateContext {
  content: string;
  fromTitle: string;
  newTitle: string;
}

/**
 * The new note's text from the composer template: `{{content}}`, `{{fromTitle}}`, `{{newTitle}}`
 * plus the date and time variables of every template. A template without `{{content}}` gets the
 * content after it.
 */
export function applyComposerTemplate(template: string, context: ComposerTemplateContext): string {
  const hasContent = /\{\{content\}\}/i.test(template);
  // The content goes in last, so braces inside the user's own text are never read as variables.
  const marker = '\u0000composer-content\u0000';
  let text = template.replace(/\{\{content\}\}/gi, () => marker);
  text = text.replace(/\{\{fromTitle\}\}/gi, () => context.fromTitle).replace(/\{\{newTitle\}\}/gi, () => context.newTitle);
  text = fillTemplate(text, { title: context.newTitle });
  if (!hasContent) return appendContent(text, context.content);
  return text.split(marker).join(context.content.replace(/\n$/, ''));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function union(a: unknown[], b: unknown[]): unknown[] {
  const out = a.slice();
  for (const item of b) if (!out.some((existing) => JSON.stringify(existing) === JSON.stringify(item))) out.push(item);
  return out;
}

/** Properties of a merged note: the target's values win, lists are joined, new keys are added. */
export function mergeNoteProperties(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const current = out[key];
    if (!Object.prototype.hasOwnProperty.call(out, key) || current === null || current === undefined || current === '') out[key] = value;
    else if (Array.isArray(current)) out[key] = value === null || value === undefined ? current : union(current, Array.isArray(value) ? value : [value]);
    else if (Array.isArray(value)) out[key] = union([current], value);
    else if (isPlainObject(current) && isPlainObject(value)) out[key] = mergeNoteProperties(current, value);
  }
  return out;
}

function propertiesOf(yaml: string): Record<string, unknown> | null {
  if (yaml.trim() === '') return {};
  try {
    const parsed: unknown = parseYaml(yaml);
    if (parsed === null || parsed === undefined) return {};
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The target note after a whole note was merged into it: the source's body after the target's,
 * the source's properties merged into the target's. Properties that cannot be read stay as text:
 * the source's block is then kept in the body, fenced as it was, rather than dropped.
 */
export function mergeNotes(target: string, source: string): string {
  const targetInfo = getFrontMatterInfo(target);
  const sourceInfo = getFrontMatterInfo(source);
  if (!sourceInfo.exists) return appendContent(target, source);
  const sourceProperties = propertiesOf(sourceInfo.frontmatter);
  const targetProperties = targetInfo.exists ? propertiesOf(targetInfo.frontmatter) : {};
  if (!sourceProperties || !targetProperties) return appendContent(target, source);

  const sourceBody = source.slice(sourceInfo.contentStart);
  const targetBody = targetInfo.exists ? target.slice(targetInfo.contentStart) : target;
  const merged = mergeNoteProperties(targetProperties, sourceProperties);
  const body = appendContent(targetBody, sourceBody);
  if (Object.keys(merged).length === 0) return body;
  if (targetInfo.exists && JSON.stringify(merged) === JSON.stringify(targetProperties)) return target.slice(0, targetInfo.contentStart) + body;
  return `---\n${stringifyYaml(merged)}---\n${body}`;
}
