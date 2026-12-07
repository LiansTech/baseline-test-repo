# Working in this repo

- Run `pnpm check` (typecheck, lint, tests) before you commit. Every change
  that alters behaviour comes with tests in `test/`.
- Money is whole cents (`Cents`) everywhere; format it only at the edge
  with `formatCents`.
- Report a caller's mistake by throwing `ValidationError` (400),
  `NotFoundError` (404) or `ConflictError` (409) from `src/errors.ts`. The
  router turns those into responses; anything else becomes a 500.
- Services hand out copies of what they store, never the stored objects.
- Imports use the `.ts` extension: Node runs the sources directly.
