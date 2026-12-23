import type { AgentEventBody, AgentLimits, Effort, FinishReason } from '../../shared/agent/protocol.ts';
import { BackendError, type ModelBackend, type ModelMessage, type ModelUsage } from './backend.ts';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolCallResult {
  /** What goes back to the model. */
  content: string;
  isError: boolean;
  /** One line for the chip in the panel. */
  summary: string;
  changeId?: string;
}

export interface TurnDeps {
  backend: ModelBackend;
  /** Fixed for the turn. */
  model: string;
  /** Frozen when the session was created. */
  system: string;
  /** Frozen when the session was created. */
  tools: unknown[];
  effort: Effort;
  limits: Pick<AgentLimits, 'maxIterations' | 'maxOutputTokensPerTurn' | 'maxTokensPerRequest' | 'taskBudgetTokens'>;
  signal: AbortSignal;
  emit(event: AgentEventBody): void;
  /** Validates the input, enforces the path rules and the write gate. Never throws for a tool-level failure. */
  runTool(call: ToolCall, signal: AbortSignal): Promise<ToolCallResult>;
  /** Appends to the session's message log. Called after every mutation of `messages`. */
  persist(): Promise<void>;
  /** Told after every model request, stored or not. */
  onUsage?(usage: ModelUsage, turnOutputTokens: number): void;
}

const MAX_TRANSIENT_RETRIES = 2;

interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

function isToolUse(block: unknown): block is ToolUseBlock {
  return (
    typeof block === 'object' &&
    block !== null &&
    (block as { type?: unknown }).type === 'tool_use' &&
    typeof (block as { id?: unknown }).id === 'string' &&
    typeof (block as { name?: unknown }).name === 'string'
  );
}

/**
 * One turn: model requests and tool calls until the model is done or a limit stops it.
 *
 * `messages` already ends with the new user message and is only ever appended to. A response is
 * stored only when it ended with `end_turn` or `tool_use`; tools run only after `tool_use`. Any other
 * stop reason ends the turn with the response neither run nor stored, because its last block may be
 * incomplete. That leaves the history ending in a user message, which the next turn simply follows
 * with another one.
 */
export async function runTurn(messages: unknown[], deps: TurnDeps): Promise<{ reason: FinishReason; detail?: string }> {
  const { limits, signal, emit } = deps;
  let outputTokens = 0;
  let transientRetries = 0;

  for (let iteration = 1; ; iteration++) {
    if (signal.aborted) return { reason: 'cancelled' };
    if (iteration > limits.maxIterations) return { reason: 'iteration_limit' };
    if (outputTokens >= limits.maxOutputTokensPerTurn) return { reason: 'budget_exhausted' };

    let message: ModelMessage;
    try {
      message = await deps.backend.streamTurn(
        {
          model: deps.model,
          system: deps.system,
          tools: deps.tools,
          messages,
          effort: deps.effort,
          maxTokens: limits.maxTokensPerRequest,
          taskBudgetTokens: limits.taskBudgetTokens,
        },
        signal,
        (event) => {
          const blockId = `${iteration}.${event.index}`;
          if (event.type === 'tool_start') emit({ type: 'tool.started', callId: event.id, name: event.name, iteration });
          else if (event.type === 'block_start') emit({ type: 'block.start', blockId, kind: event.kind });
          else if (event.type === 'delta') emit({ type: 'block.delta', blockId, text: event.text });
          else emit({ type: 'block.stop', blockId });
        },
      );
      transientRetries = 0;
    } catch (error) {
      if (signal.aborted) return { reason: 'cancelled' };
      const kind = error instanceof BackendError ? error.kind : 'api';
      if (kind === 'cancelled') return { reason: 'cancelled' };
      if (kind === 'transient') {
        // Nothing was appended to `messages`, so the same request can be issued again.
        if (transientRetries++ < MAX_TRANSIENT_RETRIES) {
          emit({ type: 'turn.retrying', iteration });
          iteration--;
          continue;
        }
        return { reason: 'error', detail: 'stream_failed' };
      }
      if (kind === 'api') {
        const status = error instanceof BackendError ? error.status : undefined;
        return { reason: 'error', detail: `api_${status ?? 'stream'}` };
      }
      return { reason: 'error', detail: kind };
    }

    outputTokens += message.usage.outputTokens;
    deps.onUsage?.(message.usage, outputTokens);
    emit({
      type: 'usage',
      inputTokens: message.usage.inputTokens,
      outputTokens: message.usage.outputTokens,
      cacheReadTokens: message.usage.cacheReadTokens,
      cacheWriteTokens: message.usage.cacheWriteTokens,
      turnOutputTokens: outputTokens,
      turnOutputLimit: limits.maxOutputTokensPerTurn,
    });

    if (message.stopReason === 'end_turn') {
      messages.push({ role: 'assistant', content: message.content });
      await deps.persist();
      return { reason: 'end_turn' };
    }
    if (message.stopReason !== 'tool_use') {
      // max_tokens, refusal, model_context_window_exceeded, pause_turn, ...: never run, never store.
      const reason: FinishReason =
        message.stopReason === 'max_tokens'
          ? 'max_tokens'
          : message.stopReason === 'refusal'
            ? 'refusal'
            : message.stopReason === 'model_context_window_exceeded'
              ? 'context_full'
              : 'error';
      const detail = reason === 'refusal' ? message.refusalCategory : (message.stopReason ?? 'no_stop_reason');
      return { reason, ...(detail ? { detail } : {}) };
    }

    const calls = message.content.filter(isToolUse);
    // Cannot be answered, so it must not be stored either: the next request would be rejected.
    if (calls.length === 0) return { reason: 'error', detail: 'tool_use_without_calls' };

    // Store the assistant turn unchanged (thinking blocks included), before waiting on tools: an
    // approval can take minutes.
    messages.push({ role: 'assistant', content: message.content });
    await deps.persist();

    // Answer every call, in the order the model issued them, in ONE user message. Calls run one at
    // a time so approvals appear one by one and writes are deterministic.
    const results: unknown[] = [];
    for (const call of calls) {
      const outcome: ToolCallResult = signal.aborted
        ? { content: 'Cancelled by the user before this call ran.', isError: true, summary: 'Not run (stopped)' }
        : await deps.runTool({ id: call.id, name: call.name, input: call.input }, signal);
      results.push({ type: 'tool_result', tool_use_id: call.id, content: outcome.content, is_error: outcome.isError });
      emit({
        type: 'tool.finished',
        callId: call.id,
        ok: !outcome.isError,
        summary: outcome.summary,
        ...(outcome.changeId ? { changeId: outcome.changeId } : {}),
      });
    }
    messages.push({ role: 'user', content: results });
    await deps.persist();
  }
}
