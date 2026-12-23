import { z } from 'zod';
import type { ToolContext, ToolOutcome } from './common.ts';
import { appendToDailyNote } from './daily.ts';
import { getNoteInfo } from './info.ts';
import { movePath } from './move.ts';
import { listFiles, readNote } from './read.ts';
import { searchVaultTool } from './search.ts';
import { appendToNote, editNote, writeNote } from './write.ts';

/**
 * Bump when any tool definition below changes. Sessions created with another version become
 * read-only: `tools` is part of what the model's stored reasoning is bound to, so it cannot be
 * changed under a running conversation.
 */
export const TOOLS_VERSION = 1;

const PATH_DESCRIPTION =
  'Vault-relative path with forward slashes, e.g. "Projects/Plan.md". Never absolute, never starting with "." or "/".';

interface ToolDefinition {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
}

/** design/agent.md section 7.2, in that order. Normative: a change here needs a `TOOLS_VERSION` bump. */
const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'list_files',
    description:
      'List files and folders in the vault. Call this to discover what exists before reading; prefer search_vault when looking for a topic.',
    input_schema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Vault-relative folder. Empty string means the vault root.' },
        recursive: { type: 'boolean', description: 'Include all descendants. Default false.' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum entries. Default 200.' },
        cursor: { type: 'string', description: 'Opaque cursor from a previous truncated result.' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'read_note',
    description:
      'Read a text file from the vault (Markdown, canvas, base, txt, csv, json). Always read a note before editing it. Large files are returned in line ranges.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: PATH_DESCRIPTION },
        start_line: { type: 'integer', minimum: 1, description: '1-based first line. Default 1.' },
        end_line: { type: 'integer', minimum: 1, description: '1-based last line, inclusive. Default: as many lines as fit the size limit.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_vault',
    description:
      'Search the vault. scope "content" is full-text over note bodies, "path" matches file names and aliases, "tag" finds notes carrying a tag. Call this whenever the user refers to something without giving an exact path.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search terms; for scope "tag" a tag with or without the leading #.' },
        scope: { type: 'string', enum: ['content', 'path', 'tag'], description: 'Default "content".' },
        folder: { type: 'string', description: 'Restrict to this vault-relative folder.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum notes returned. Default 20.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_note_info',
    description:
      'Return structure and graph data for one note from the server index: frontmatter, tags, heading outline, outgoing links and backlinks. Call this for "what links here", "outline of", or before moving a note.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: PATH_DESCRIPTION },
        include: {
          type: 'array',
          items: { type: 'string', enum: ['frontmatter', 'outline', 'links', 'backlinks'] },
          description: 'Sections to return. Default: all four.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_note',
    description:
      'Create a new note with the given full content, or replace the whole content of an existing one. For small changes to an existing note use edit_note instead. Parent folders are created as needed.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: PATH_DESCRIPTION },
        content: { type: 'string', description: 'Complete file content.' },
        if_exists: { type: 'string', enum: ['error', 'overwrite'], description: 'Default "error".' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_note',
    description:
      'Apply exact-text replacements to an existing note. Each old_text must occur exactly once in the current file unless replace_all is true. All edits apply atomically or none do.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: PATH_DESCRIPTION },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              old_text: { type: 'string', description: 'Exact text to find, including whitespace and line breaks.' },
              new_text: { type: 'string', description: 'Replacement text. Empty string deletes old_text.' },
              replace_all: { type: 'boolean', description: 'Replace every occurrence. Default false.' },
            },
            required: ['old_text', 'new_text'],
            additionalProperties: false,
          },
        },
      },
      required: ['path', 'edits'],
      additionalProperties: false,
    },
  },
  {
    name: 'append_to_note',
    description:
      'Append Markdown to the end of a note, or to the end of the section under a heading. Creates the note if it does not exist.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: PATH_DESCRIPTION },
        content: { type: 'string', description: 'Markdown to append.' },
        heading: {
          type: 'string',
          description: 'Heading text without # marks. If given, append at the end of that section; the heading is created at the end of the note when missing.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'append_to_daily_note',
    description:
      "Append Markdown to a daily note, creating it from the vault's daily-note settings when missing. Use this for journal entries, logs and quick captures.",
    input_schema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'Markdown to append.' },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: "ISO date YYYY-MM-DD. Default: the user's current local date." },
        heading: { type: 'string', description: 'Heading text without # marks to append under.' },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'move_path',
    description:
      'Move or rename a note or folder inside the vault. Links pointing at moved notes are updated in the same change. Fails if the destination exists.',
    input_schema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Existing vault-relative path.' },
        to: { type: 'string', description: 'New vault-relative path, including the file name and extension.' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
];

/**
 * The tool array as sent to the model. Every tool streams its input as it is generated, which turns
 * off the API's own validation of that input: the validators below are what stands between a
 * malformed input and a tool.
 */
export const AGENT_TOOLS: ReadonlyArray<ToolDefinition & { eager_input_streaming: true }> = DEFINITIONS.map((definition) => ({
  ...definition,
  eager_input_streaming: true as const,
}));

const validators = {
  list_files: z.strictObject({
    folder: z.string().optional(),
    recursive: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
    cursor: z.string().optional(),
  }),
  read_note: z.strictObject({
    path: z.string(),
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional(),
  }),
  search_vault: z.strictObject({
    query: z.string(),
    scope: z.enum(['content', 'path', 'tag']).optional(),
    folder: z.string().optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  get_note_info: z.strictObject({
    path: z.string(),
    include: z.array(z.enum(['frontmatter', 'outline', 'links', 'backlinks'])).optional(),
  }),
  write_note: z.strictObject({
    path: z.string(),
    content: z.string(),
    if_exists: z.enum(['error', 'overwrite']).optional(),
  }),
  edit_note: z.strictObject({
    path: z.string(),
    edits: z
      .array(z.strictObject({ old_text: z.string(), new_text: z.string(), replace_all: z.boolean().optional() }))
      .min(1)
      .max(50),
  }),
  append_to_note: z.strictObject({ path: z.string(), content: z.string(), heading: z.string().optional() }),
  append_to_daily_note: z.strictObject({
    content: z.string(),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    heading: z.string().optional(),
  }),
  move_path: z.strictObject({ from: z.string(), to: z.string() }),
};

export type ToolName = keyof typeof validators;
type InputOf<N extends ToolName> = z.infer<(typeof validators)[N]>;

const executors: { [N in ToolName]: (ctx: ToolContext, input: InputOf<N>) => Promise<ToolOutcome> } = {
  list_files: listFiles,
  read_note: readNote,
  search_vault: searchVaultTool,
  get_note_info: getNoteInfo,
  write_note: writeNote,
  edit_note: editNote,
  append_to_note: appendToNote,
  append_to_daily_note: appendToDailyNote,
  move_path: movePath,
};

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(validators, name);
}

export type ValidatedCall = { ok: true; run: (ctx: ToolContext) => Promise<ToolOutcome>; input: unknown } | { ok: false; reason: string };

/** Check a tool input against its schema. Only a validated input ever reaches a tool. */
export function validateCall(name: ToolName, input: unknown): ValidatedCall {
  const parsed = validators[name].safeParse(input);
  if (!parsed.success) {
    const reason = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ');
    return { ok: false, reason };
  }
  const executor = executors[name] as (ctx: ToolContext, input: unknown) => Promise<ToolOutcome>;
  return { ok: true, input: parsed.data, run: (ctx) => executor(ctx, parsed.data) };
}
