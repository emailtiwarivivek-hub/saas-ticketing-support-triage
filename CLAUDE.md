@AGENTS.md

# Checks
- Start the database first: `npm run db:up`. Tests use the `support_test_*` and `support_e2e` databases and empty them.
- Agent quality: `npm run eval` (see `evals/README.md`). It calls the real Gemini API and costs money, so ask first. `--rules-only` is free.
- If `npm test` ends with "Worker exited unexpectedly with exit code 3221226505", Node itself crashed (Windows, cause unknown) and some tests did not run. Run it again; it is not a pass.
- One test file: `npx vitest run tests/core/sla.test.ts`
- Before calling work done: `npm test`, `npm run typecheck`, `npm run lint`; for screens or email flow also `npm run e2e`, for the worker, sending or restoring also `npm run drill`; for settings, the image or `render.yaml` also `npm run rehearse`

# Rules the code cannot show
- Build in the order of `docs/superpowers/plans/`. `COMPLETE-PLAN.md` is a merged copy; edit the originals.
- For code work, follow the `karpathy-guidelines` skill.
- AI code lives in `src/agent/` only, never in `src/core/`.
- Every new `app` table needs row-level security enabled and forced, plus grants, in its own migration.
- Organisation IDs come from the session, the inbound address or the public form's address, never from form or URL input.
- Tests use `FakeModelClient` or `e2e/fake-gemini.ts`, never the real Gemini API.
- Never log email bodies or addresses. Never render customer HTML.
