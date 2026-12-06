# Easel

Read `docs/design.md` and `DESIGN.md` before changing product or UI behavior. See `README.md` for architecture overview and local setup via `./scripts/install.sh` and `easel`.

## Command model

- Every board change executes through `BoardCommandManager` against a monotonically increasing board revision (`baseRev` / `rev`) and records shape ownership metadata (`user` or `agent`).
- Shapes created by the user cannot be modified, moved, or deleted by the agent unless selected or explicitly unlocked via `claim_user_shapes`.
- Follow-up turns keep Undo and Restore grouped per request section inside the chat history panel, and multi-board tabs isolate storage via `?board=<slug>`.

## Build and security boundaries

- **Keep the worker slim**: `worker/` and `shared/schema/parseAgentAction.ts` must never import `tldraw` or client React/Mafs modules. Use Zod schemas (`FocusedGeoShapeTypeSchema`, `AgentAction`) so `dist/easel/index.js` stays under 1.5 MB.
- **Mistral reasoning effort & JSON mode**: `deepseek-v4-1-flash` rejects `reasoning_effort: "medium"` (`worker/do/AgentService.ts` maps `medium` -> `high` for DeepSeek/GLM) and `strictJsonSchema` inflates reasoning tokens; board action streams use `json_object` mode with fault-tolerant `ActionStream` parsing (`worker/do/ActionStream.ts`) and `parseAgentAction` normalization.
- **Sandboxes**: Preserve Manim AST `check_source` and `install_guard` checks in `render/py/easel.py`, and keep widget HTML/CSS sanitization, CSP nonce isolation, and loop instrumentation in `client/shapes/widget/` and `shared/widgetCode.ts` intact.
- **Secrets**: Never commit `.dev.vars` or log raw API keys. Keep API keys strictly inside `.dev.vars` (mode `0600` local, synced automatically by `easel`) or Cloudflare Worker secrets.

## Verification workflow

Before finishing changes, run:

- `easel doctor` (verifies Node.js >= 22, dependencies, `.dev.vars` / env providers, and Python/Manim status)
- `npm run typecheck` (TypeScript compilation across client, shared, and worker)
- `npm test` (37 unit, CLI, and sandbox security tests in `tests/*.test.ts`)
- `npm run build` (Vite 8 Rolldown production client chunks and Worker bundle check)
- `npm run check:controls -- http://127.0.0.1:5173` (115 Playwright control, slider, and contrast checks against `easel --no-open`)
- `npm run check:e2e -- http://127.0.0.1:5173` (live multi-board canvas, graph/scene curve, follow-up Undo/Restore, and architecture E2E check)

## Writing

Follow clear, direct technical writing for docs, commit messages, and PR descriptions. Use no emojis and no em dashes (U+2014) in technical documents.
