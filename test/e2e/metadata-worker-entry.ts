// Entry of the throw-away Vite build in metadata.spec.ts: the smallest page that starts the index
// worker the way the app does (`new Worker(new URL(…, import.meta.url))` inside parse-backend.ts).
import { createParseBackend } from '../../web/src/obsidian/metadata/parse-backend';

(window as unknown as { parseWithWorker: (texts: string[]) => Promise<unknown> }).parseWithWorker = async (texts) => {
  const backend = createParseBackend();
  try {
    const results = await backend.parse(texts);
    return { kind: backend.kind, results };
  } catch (error) {
    return { kind: backend.kind, error: String(error) };
  }
};
