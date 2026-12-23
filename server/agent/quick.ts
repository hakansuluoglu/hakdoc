import type { Request, Response } from 'express';
import { z } from 'zod';
import type { QuickEvent } from '../../shared/agent/protocol.ts';
import { BackendError } from './backend.ts';
import { AgentError, ToolFailure } from './errors.ts';
import { buildQuickPrompt, QUICK_SYSTEM } from './prompt.ts';
import type { AgentService } from './service.ts';
import type { VaultFs } from '../vault/vault-fs.ts';
import { MAX_FILE_BYTES } from './tools/paths.ts';

const QUICK_MAX_TOKENS = 4_000;
/** A note sent whole for a summary. Larger ones are refused rather than cut without the user knowing. */
const MAX_SUMMARY_CHARS = 200_000;

const quickSchema = z.object({
  action: z.enum(['continue', 'summarize', 'rewrite']),
  path: z.string().max(4_000),
  before: z.string().max(8_000).nullable().optional(),
  after: z.string().max(2_000).nullable().optional(),
  selection: z.string().max(100_000).nullable().optional(),
  instruction: z.string().max(4_000).nullable().optional(),
});

/** Why a model request failed, as a code the client can show a message for. Never the provider's own text. */
function failureCode(error: unknown): string {
  if (!(error instanceof BackendError)) return 'internal';
  if (error.kind === 'transient') return 'stream_failed';
  if (error.kind === 'api') return `api_${error.status ?? 'stream'}`;
  return error.kind;
}

/**
 * Quick actions (design/agent.md section 9.6): one streamed model call without tools and without
 * file writes. The text streams back in the response to the POST; the client puts it in the editor.
 */
export async function handleQuick(service: AgentService, vault: VaultFs, req: Request, res: Response): Promise<void> {
  const parsed = quickSchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AgentError('EINVAL', issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'invalid request');
  }
  const input = parsed.data;
  const settings = service.config.current;
  if (!service.config.keyConfigured) throw new AgentError('EAGENT_NO_KEY', 'no model provider is configured on the server');
  if (!settings.enabled) throw new AgentError('EAGENT_DISABLED', 'the agent is turned off in settings');

  // No text of a hidden or excluded note is sent to the model by any route, this one included.
  let vaultPath: string;
  try {
    vaultPath = await service.paths.resolve(input.path, 'read');
  } catch (error) {
    if (error instanceof ToolFailure) throw new AgentError('EACCES', error.message);
    throw error;
  }
  if (input.action === 'rewrite' && (!input.selection || !input.instruction?.trim())) {
    throw new AgentError('EINVAL', 'rewrite needs a selection and an instruction');
  }
  let note: string | null = null;
  if (input.action === 'summarize' && !input.selection) {
    const stat = await vault.stat(vaultPath);
    if (!stat || stat.type !== 'file') throw new AgentError('ENOENT', `no such note: ${vaultPath}`);
    if (stat.size > MAX_FILE_BYTES) throw new AgentError('ETOOBIG', 'this note is too large to summarise in one request');
    note = (await vault.read(vaultPath)).toString('utf8');
    if (note.length > MAX_SUMMARY_CHARS) throw new AgentError('ETOOBIG', 'this note is too large to summarise in one request');
  }
  const provider = service.config.provider;
  const backend = service.backend(provider);
  // The quick model is a Claude model id; with another provider the provider's own model is used.
  const model = provider === 'anthropic' ? (settings.quickModel ?? service.config.modelOf(provider)) : service.config.modelOf(provider);
  if (!model) throw new AgentError('EINVAL', 'no model is named for the configured provider');

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  const send = (event: QuickEvent): void => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  // The request stops upstream when the user presses Escape (the client drops the connection).
  const abort = new AbortController();
  const stop = (): void => abort.abort();
  res.on('close', stop);
  // A write to a connection that just went away must not surface as an unhandled error.
  res.on('error', stop);
  const unregister = service.onClose(stop);
  try {
    const result = await backend.streamText(
      {
        model,
        system: QUICK_SYSTEM,
        prompt: buildQuickPrompt({
          action: input.action,
          path: vaultPath,
          before: input.before ?? '',
          after: input.after ?? '',
          selection: input.selection || null,
          instruction: input.instruction ?? null,
          note,
        }),
        effort: 'low',
        maxTokens: QUICK_MAX_TOKENS,
      },
      abort.signal,
      (text) => send({ type: 'text', text }),
    );
    if (result.stopReason === 'end_turn' || result.stopReason === 'max_tokens') {
      send({ type: 'done', reason: result.stopReason });
    } else if (result.stopReason === 'refusal') {
      send({ type: 'error', code: 'refusal', message: 'The model declined this request.' });
    } else {
      send({ type: 'error', code: 'error', message: 'The model stopped unexpectedly.' });
    }
  } catch (error) {
    const code = abort.signal.aborted ? 'cancelled' : failureCode(error);
    send({ type: 'error', code, message: code === 'cancelled' ? 'Stopped.' : 'The request to the model failed.' });
  } finally {
    unregister();
    res.off('close', stop);
    res.end();
  }
}
