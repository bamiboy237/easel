# easel

Interactive shared canvas where a human and an AI explore math, systems, and code together.

[Quickstart](#quickstart) | [Models](#models) | [Capabilities](#capabilities) | [Architecture](#architecture) | [Scripts](#scripts) | [Docs](#docs) | [License](#license)

![Easel canvas showing damped harmonic oscillation curves, live sliders, KaTeX equations, and a regime diagram](docs/assets/easel-hero.png)

Easel pairs a `tldraw`-based paper board with a Cloudflare Worker streaming agent. Instead of dumping prose into a chat sidebar, the agent draws and updates native interactive objects alongside human strokes, shapes, and live slider adjustments. Both sides operate against a single ordered board log with per-command conflict detection, human-shape protection, and per-turn undo and restore.

## Quickstart

Requirements: Node.js 22+, npm, and a Mistral API key (or any supported provider key).

```bash
git clone <your-fork-or-repo-url>
cd easel
npm install
```

Create `.dev.vars` (gitignored) from `.dev.vars.example`:

```env
MISTRAL_API_KEY=your_mistral_api_key
```

Start the local Vite + Cloudflare Worker dev server:

```bash
npm run dev
```

Open `http://localhost:5173`. To isolate separate topics or test sessions cleanly in local persistence, append `?board=<slug>` (for example, `http://localhost:5173/?board=oscillator`).

Optional Manim rendering server (only needed for `render_animation` MP4 videos; Python 3.12+ with Manim installed):

```bash
npm run render:server
```

## Models

On startup, the client queries `/config` and selects the default model for the credentials present in `.dev.vars` (preferring Mistral `deepseek-v4-1-flash` when `MISTRAL_API_KEY` is configured).

| Provider | Env Var | Models | Notes |
| --- | --- | --- | --- |
| Mistral | `MISTRAL_API_KEY` | `deepseek-v4-1-flash` (default), `mistral-large-4`, `zai-glm-5-4` | JSON object mode + prefix cache telemetry |
| OpenAI | `OPENAI_API_KEY` | `gpt-6.1-terra`, `gpt-5.2`, `gpt-4.1` | Structured JSON schema + prompt caching |
| Anthropic | `ANTHROPIC_API_KEY` | `claude-opus-5-5`, `claude-sonnet-5` | Structured actions + prefill support |
| Google | `GEMINI_API_KEY` / `GOOGLE_API_KEY` | `gemini-4-argon`, `gemini-3.8-flash` | Gemini JSON streaming |
| Meta / ChatGPT | `MODEL_API_KEY` | `muse-wonder-1.0`, `gpt-6.1-sol` | Optional endpoint / local ChatGPT helper |

## Capabilities

- **Equations (`equation`)**: Live KaTeX math steps aligned on the paper grid, automatically re-measured once font faces finish loading.
- **Interactive Graphs (`graph`)**: Multi-curve `Mafs` plots with slider parameters, key-point callouts, and automatic normalization of `y = ...` / `x(t) = ...` expressions, Unicode math operators, and time variables (`t` -> `x`).
- **Dynamic Scenes (`scene`, `scene_template`)**: Declarative physics and geometry frames with constants (`let`), RK4 ODE integration (`state`), threshold/collision triggers (`event`), draggable control points, readouts, and automated invariant `check` assertions.
- **Simulations (`simulation`)**: Play/pause/scrub particle and projectile trajectories under gravity and drag sliders.
- **Structured Diagrams (`diagram`)**: Automatic `flow`, `map`, and `timeline` layouts with ISO decision diamonds, color-coded group legends, orthogonal/curved routing, and dead-end/cycle diagnostics.
- **Sandboxed Widgets (`widget`)**: Background LLM-generated interactive HTML/CSS/JS micro-apps rendered inside an isolated `<iframe sandbox="allow-scripts">` with strict nonced CSP, HTML/CSS sanitization, AST loop-timeout instrumentation, and bounded persisted state.
- **Manim Animations (`render_animation`)**: Multi-stage Python Manim writer, AST security validator (`check_source`), sandboxed execution guard (`install_guard`), and low-res visual review loop producing MP4 videos on the canvas.
- **Board Co-Editing & Undo**: Every mutation passes through `BoardCommandManager` with optimistic `baseRev` concurrency checks, protection of un-claimed user shapes (`claim_user_shapes`), and turn-level Undo / Restore controls.

## Architecture

```text
easel/
  client/
    App.tsx                   # Board routing (?board=<slug>), editor setup, voice + UI chrome
    agent/                    # Agent loop, BoardStore, BoardCommandManager, persistence, lints
    actions/                  # 25+ action executors (graph, scene, diagram, widget, pen, etc.)
    shapes/                   # Custom tldraw ShapeUtils + math expression compiler & ODE stepper
    parts/                    # Prompt context collectors (board facts, viewport, blurry/peripheral)
    voice/                    # Optional Realtime voice transport, cues, and focus follow
  shared/
    models.ts                 # Multi-provider model registry & /config default selection
    schema/                   # Zod action schemas, bare/wrapped normalization, BoardCommand validation
    format/                   # Compact board serialization (zero heavy editor deps in worker)
  worker/
    worker.ts                 # itty-router edge worker (/stream, /config, /board, /widget, /animation, /voice)
    do/                       # AgentService, streaming ActionStream parser, partial JSON recovery, retries
    prompt/                   # System prompt builder, load_tools groups, widget/animation prompts
  render/
    server.ts                 # Local Manim HTTP render & health server
    py/                       # easel.py AST checker + install_guard OS/network sandbox
  scripts/
    check-controls.mjs        # Playwright paper-UI typography, contrast, slider, & progress audit (115 checks)
    check-e2e.mjs             # Multi-board live LLM E2E verification with curve & Undo/Restore checks
  tests/                      # Node test runner suite covering parser, math, sandbox, diagram, & schemas
```

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite frontend and Cloudflare Worker dev server (`127.0.0.1:5173`) |
| `npm run typecheck` | Run TypeScript typechecking (`tsc --noEmit`) |
| `npm test` | Run all 27 Node unit and security tests across `tests/*.test.ts` |
| `npm run build` | Build split production client chunks and Cloudflare Worker bundle (`dist/`) |
| `npm run check:controls -- http://127.0.0.1:5173` | Run the 115-point Playwright UI control and contrast suite |
| `npm run check:e2e -- http://127.0.0.1:5173` | Run end-to-end live canvas generation, slider, and Undo/Restore tests |
| `npm run render:server` | Start the local Python Manim render server for `render_animation` |

## Docs

- [`CLAUDE.md`](CLAUDE.md): Repository conventions, invariants, and verification workflow.
- [`docs/design.md`](docs/design.md): Product architecture, shape system, and interaction design.
- [`docs/quality-climb.md`](docs/quality-climb.md): Notes on rendering quality and iterative board checks.

## License

[MIT](LICENSE.md)
