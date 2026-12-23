// What indexing one note produces. DOM-free: runs in the index worker and, as the fallback, in the page.
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { compactMetadata, type CompactMetadata } from './compact';
import { hashText } from './sha256';

export interface ParsedNote {
  /** Lower-case hex SHA-256 of the text; key of the shared metadata record. */
  hash: string;
  /** The note's metadata in stored form. */
  meta: CompactMetadata;
}

/** A note the parser threw on. The other notes of its batch are unaffected. */
export interface ParseFailure {
  error: string;
}

export type ParseResult = ParsedNote | ParseFailure;

/**
 * Bump when `extractMetadata` changes what it returns for the same text: persisted records written
 * by an older parser are then discarded instead of being served as current.
 */
export const PARSER_REVISION = 1;

export function parseNote(text: string): ParseResult {
  try {
    return { hash: hashText(text), meta: compactMetadata(extractMetadata(text)) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
