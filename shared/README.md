# shared/

Code used by both the server (Node) and the browser client. Rules:

- No DOM, no Node built-ins: plain TypeScript and standard JavaScript only.
- Relative imports carry the `.ts` extension (`import { x } from './y.ts'`), which
  both the server's and the client's compiler settings accept.
- The server's stricter settings apply: type-only imports use `import type`, and no
  enums, namespaces or constructor parameter properties.
- Tests sit next to the code (`*.test.ts`) and run in the `server` vitest project.
