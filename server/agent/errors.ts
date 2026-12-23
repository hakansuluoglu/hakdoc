import type { NextFunction, Request, Response } from 'express';
import type { AgentErrorCode } from '../../shared/agent/protocol.ts';
import { VaultError, type VaultErrorCode } from '../vault/paths.ts';

const STATUS: Record<AgentErrorCode | VaultErrorCode, number> = {
  EAGENT_NO_KEY: 503,
  EAGENT_DISABLED: 403,
  EAGENT_STORAGE: 503,
  EAGENT_BUSY: 409,
  EAGENT_ARCHIVED: 410,
  EAGENT_CONTEXT_FULL: 409,
  EAGENT_NOT_PENDING: 409,
  EINVAL: 400,
  ENOENT: 404,
  EEXIST: 409,
  EISDIR: 409,
  ENOTDIR: 409,
  ENOTEMPTY: 409,
  EACCES: 403,
  ECONFLICT: 409,
  ETOOBIG: 413,
};

/** An error an agent route answers with, in the house shape `{ error: { code, message, details? } }`. */
export class AgentError extends Error {
  readonly code: AgentErrorCode | VaultErrorCode;
  readonly details?: unknown;

  constructor(code: AgentErrorCode | VaultErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return STATUS[this.code];
  }
}

/**
 * A tool call that could not do what was asked. The message is one sentence written for the model;
 * it becomes an `is_error` tool result and never leaves the loop as an exception.
 */
export class ToolFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolFailure';
  }
}

/** Router-level error handler: agent errors become structured JSON, the rest goes to the API's handler. */
export function agentErrorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof AgentError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  if (error instanceof VaultError) {
    res.status(STATUS[error.code]).json({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  next(error);
}
