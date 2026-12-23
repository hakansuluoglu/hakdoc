// Web Worker entry of the metadata index: parses batches of notes off the main thread.
//
// The parser never touches the DOM, but `decode-named-character-reference` (a dependency of
// micromark) has a `browser` entry that decodes entities through `document.createElement`. A bundle
// of this file must resolve that package to its plain entry (`index.js`, also its `worker` export
// condition). If it does not, the script fails while loading, the page sees the error and parses in
// the page instead (see parse-backend.ts).
import { parseNote, type ParseResult } from './parse-note';

export interface WorkerRequest {
  id: number;
  texts: string[];
}

export interface WorkerResponse {
  id: number;
  results: ParseResult[];
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
};

scope.onmessage = (event) => {
  const { id, texts } = event.data;
  scope.postMessage({ id, results: texts.map(parseNote) });
};
