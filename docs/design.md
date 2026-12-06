# Easel

Oct 31, 2026 · @Guy-robert

## Product direction

A shared multimodal canvas where people and agents explore, create, and revise ideas together. Learning a technical topic, planning a project, building a mockup, and brainstorming are all uses of the same collaboration model, so the product is not limited to one subject or to tutoring.

The bet is that people prefer working with agents this way over chat. Individual features do not need to be novel. What matters is the quality of continuous collaboration: both participants work on the same objects, and text, voice, ink, and comments all change the same board state.

Two repeatable sessions are the test bed for every change: exploring a physics concept and developing a project mockup.

## Interaction model

The user and the AI work on one infinite canvas. Both act through the same set of primitives, and every action changes shared board state that the other side can see.

| Primitive | User | AI |
| --- | --- | --- |
| Ask | Types or speaks with nothing selected | Asks the user a question, by voice or as a note |
| Annotate | Circles, underlines, or highlights an element, then types or speaks about it | Highlights an element and attaches a note or arrow to it |
| Manipulate | Drags a slider, moves an object, changes a parameter | Sets parameters on graphs and simulations |
| Sketch | Draws a freehand diagram or curve | Turns a sketch into a precise shape |
| Predict | Places a guess before a result is shown | Requests a prediction, then reveals the result next to it |

The AI acts when the user addresses it by voice or text. It may also act after the user pauses: a change on the board starts a debounce of about 1.5 s, any new user interaction cancels the pending check, and changes the agent made itself never start one. When the check runs, staying quiet is a valid outcome.

## Board layout

One board per topic or project. The AI judges the scope and form of each request: one diagram, a step-by-step flow, a sketch, a mockup, or a map. Nothing in code forces a form. When the form is open and the choice changes the work, the AI asks the user one short question with a few choices, then waits for the answer. A focused question gets one focused visual beside related work. When the work has several connected parts, such as a lesson or a project plan, the AI first places a map: a row of empty tldraw frames, one per part, each with a title and a one-line description of what it will hold. For Fourier transforms that might be intuition, the math, a worked example, and applications. For a mockup it might be goals, user flow, screens, and open decisions. The AI then fills the frames one at a time, so the user can start working in the first frame while later ones are still being generated. The user can cancel or retry generation per frame: under each frame's lower right corner, a part being filled or waiting offers Stop this part, a part whose fill never finished is marked Unfinished with Fill this part and Redo this part, and a finished part offers Redo this part while its frame is selected. Redo removes the agent's shapes in the frame and keeps the user's.

The area to the left of the map is the user's space for scratch work, drawings, and their own notes. Protected regions are enforced in code: agent commands that target them are rejected unless the user asked for that change. A shape the user created is protected, and a frame the user draws marks a region: everything inside it is protected too. The user asks for a change to protected work by selecting it, adding it as context, or naming it. Protection stays invisible until the agent bumps into it, when the board outlines the user's work faintly for a moment. New AI content goes next to the frame it relates to, inside the part of the view the menu, toolbar, and voice control leave free, and the camera follows the agent as it creates: when a step lands out of view, the camera glides just far enough to show it, unless the user is working. The answer card names the work in the agent's own first sentence, and offers Show, which glides there, when the camera could not follow. New work that relates to nothing on the board keeps a wide gap from what is there, and the camera never zooms out below a reading zoom (0.7, or the user's own zoom when that is lower) to follow it; Show gives the overview.

The user can ask the AI to add a frame, split one into smaller parts, or go deeper on one part. Each of those runs the same skeleton-then-fill process on a smaller scope.

## Architecture

One set of canvas tools serves the UI, the voice model, and the agent.

```mermaid
flowchart TD
    subgraph mac["Mac app"]
        shell["Swift shell<br/>hotkey, screen capture, floating panel"]
        subgraph web["Web app in WKWebView"]
            canvas["tldraw canvas<br/>custom shapes, annotations"]
        end
    end
    voice["Realtime voice API<br/>speech, plus the canvas tools"]
    backend["Agent backend<br/>canvas tools, model context, storage"]
    frontier["Frontier models<br/>Mistral, OpenAI, Anthropic, Google, Meta"]
    manim["Manim<br/>background renders"]

    shell --> web
    canvas <--> voice
    canvas <--> backend
    voice -- delegate --> backend
    backend <--> frontier
    backend --> manim
```

Components and how they connect.

The Swift shell handles the hotkey and screen capture and hosts the web app. The canvas and the voice model both change the board through the agent backend's canvas tools. The backend calls a frontier model for topic maps and new visualizations, and runs Manim jobs in the background.

## Canvas and shapes

The canvas is the current tldraw SDK (5.6.0 on npm as of November 2) in a React app, starting from the tldraw agent starter kit at the matching version. Reuse the starter's context collection, validated actions, streaming, and cancellation, and extend its shape schemas so the agent can read and edit custom parameters. tldraw is free on localhost. Shipping it, including inside a desktop app, requires a tldraw license key. Until one is set, every view shows tldraw's "Get a license for production" badge in the corner. A production key, passed as the `licenseKey` prop of `<Tldraw>` in `client/App.tsx` (for example from a `VITE_TLDRAW_LICENSE_KEY` build variable), removes it. No key is configured yet, so the code does not read one.

Built-in tldraw shapes cover notes, text, arrows, frames, highlights, and freehand strokes. Interactive content uses custom shapes that host React components:

| Shape | Renders with | Parameters both sides can set |
| --- | --- | --- |
| `GraphShape` | Mafs or JSXGraph | Function, domain, marked points, sliders |
| `SceneShape` | Mafs + custom expression/ODE stepper | Parameters, draggable points, time playback |
| `SimShape` | Three.js with a physics step in code | Simulation type and its parameters, such as launch angle and initial velocity |
| `EquationShape` | KaTeX | LaTeX source, highlighted terms |
| `DiagramShape` | D3 | Nodes, edges, layout |
| `WidgetShape` | Sandboxed iframe (CSP + nonce + loop guard) | Parameters, named state keys |
| `VideoShape` | HTML video | Source file from a Manim render |

Each custom shape stores its parameters in tldraw shape props, so a change from either side is a normal board update and syncs to everything else that reads the board.

Shapes expose stable shape and part IDs, such as `g1.curve` or `eq3.term2`, so annotations, pointing, and agent commands can target parts of a shape.

### Visual direction

The board should feel like paper: warm paper tones, dark ink, an editorial serif for prose, a clean sans-serif for controls, generous spacing, and low surface contrast. Content looks typeset onto the canvas, and frames organize it quietly instead of enclosing everything in cards or sticky notes. Selection outlines and contextual controls appear when needed, and permanent interface chrome stays small. Body text starts around 17 to 18 px at reading zoom. Source Serif 4 is a candidate for the serif, to be compared against reference typography before it is chosen. Text wrapping, selection, equation alignment, and editing get refined before decorative motion. tldraw custom themes and rich text cover most of this.

## Controls

These rules cover every control on the board and around it: sliders, players, scrubbers, status pills, progress bars, the voice pill, and the answer card. They follow Toolcraft's control rules (pixel-point/toolcraft, MIT), in Easel's paper inks. The styles live in `client/theme/paper.css`.

Each rule is one of two kinds, as in Toolcraft's decision contract:

- **Hard.** It cannot be broken. `npm run check:controls` fails when it is.
- **Default.** The normal choice. Break it only for a reason, and write the reason here.

A **known gap** is a rule the code does not meet yet. The check prints it as a `GAP` line and does not fail on it. Fix the gap, then make the check enforce it. The gaps listed here up to November 2026 (the clipped thumb, the reduced-motion thumb in Chromium, the hover film on play and loop, the blue loop, and previews that ran during pan and zoom) are closed and enforced as hard rules. The one left is the scene drag handles, below.

The check needs a running dev server: `npm run check:controls -- http://127.0.0.1:5192`, or set `EASEL_URL`. Also run `npm test` for headless unit and sandbox checks, and `npm run check:e2e -- http://127.0.0.1:5173` for live multi-board browser verification. It adds a graph, a scene, and an animation to the reference board, which is never saved, and measures them in Chromium. For the progress bar it runs a stand-in animation job and widget job through the app's job records, with no model calls.

### Sliders

One slider, `.paper-range`, serves every range: parameters, scene and simulation time, and the animation scrubber.

- Hard: the hit area is 18 px tall and at least 40 px wide at zoom 1, and all of it takes the pointer.
- Hard: the track is 1 px. The part before the thumb is `--paper-viz-data`, and the rest is `--paper-viz-line`.
- Hard: the thumb is a 9 px ink square with a 2 px radius.
- Hard: hover and drag scale the thumb by 1.4, and drag turns it the accent. Scale takes 200 ms and color 150 ms, both on `--ease-out`.
- Default: a parameter row is 28 px: the name (serif italic, data), the slider, and the value (ink, tabular numbers). A click on the value opens a field for a typed number.
- Default: a press or keyboard focus on a slider starts its own undo step.
- Hard: at either end of the track, the grown thumb and the focus ring are whole. The input keeps 4 px of padding at each end for them.
- Hard: under reduced motion the thumb does not animate. Each engine's thumb has its own reduced-motion rule, since Chromium drops a selector list that names another engine's pseudo-element.
- Default: a parameter may carry a unit, printed after its value ("9 m/s", "45°"). The name "th" reads as θ.
- Default: while a value is typed, its range shows beside the field. A typed value outside the range is brought into it, and the range shows for a moment, so the change is never silent.

### Shade scale

The scale is opaque mixes of `--paper-ink` (#171717) into `--paper-card` (#ffffff).

| Token | Ink in card | Value | Use |
| --- | --- | --- | --- |
| `--paper-viz-grid` | 7% | #efefef | Quiet grids, hover fill behind a value |
| `--paper-viz-fill-dim` | 14% | #dfdfdf | Large fills |
| `--paper-viz-fill` | 20% | #d1d1d1 | Alternate fill, hover replacement |
| `--paper-viz-line` | 30% | #b9b9b9 | Ordinary lines, the unfilled track |
| `--paper-viz-line-strong` | 45% | #979797 | Essential and value-bearing lines |
| `--paper-viz-data` | 62% | #6f6f6f | Data marks, the filled track, names, player time |
| `--paper-ink` | 100% | #171717 | The ink budget, below |
| `--paper-viz-border` | Ink at 12% alpha | | Resting hairline of a surface |
| `--paper-viz-border-hover` | Ink at 20% alpha | | Hovered hairline |
| `--paper-viz-border-focus` | Ink at 30% alpha | | Hairline of an open field |

- Hard: the tokens resolve to these values, within one step per channel.
- Hard: the three border tokens are the only translucent paints.
- Hard: a state replaces paint. Hover, press, and drag never stack translucent layers, and no control fades its group for a state. The one exception is a scene the agent is still writing, whose controls fade to 50% as a whole.
- Hard: hover takes an opaque replacement, such as `--paper-hover` or `--paper-viz-grid`, never a film, and press takes `--paper-pressed`.
- Default: `--paper-accent` (#0072f5) is the one accent, for a named state only: a dragged thumb, a listening mic, hands-free on, loop on, active model indicator, and selection.
- Hard: the animation's loop button shows "on" in the accent on an opaque `--paper-viz-grid` fill.

### Ink budget

- Hard: in a control, full ink is only for the focus ring, the mark being dragged, value text, and one resting mark, the slider thumb. Slider names and player time are `--paper-viz-data`.
- Default: resting structure, such as tracks, rules, and ticks, stays at or below `--paper-viz-line-strong`.

### Handle, focus, and disabled states

- Hard: keyboard focus shows a 2 px ring, 2 px out, with at least 3:1 contrast against the colors on both sides. On the board the ring is ink: an outline on buttons and values, and a ring with a card gap around a slider thumb.
- Default: in the chat panel, on thread notes, and on the mark composer, buttons and controls use Vercel's double-ring focus pattern (`0 0 0 2px #ffffff, 0 0 0 4px #0072f5`).
- Hard: a disabled slider fades to 0.35 opacity and loses the pointer cursor.
- Default: a drag handle rests as a card fill with a `--paper-viz-line-strong` ring and a data dot, strengthens to ink on hover, and takes the accent while dragged.
- Known gap: a scene's drag handles are Mafs movable points, a filled dot in red or the object's ink, with Mafs's own hover ring.

### Players

- Hard: one transport per player. A scene with a clock, a simulation, and an animation each have exactly one play button and one scrubber, in the bottom row of the shape. Nothing else plays it: no second button, menu item, or chat control. A shape without time has no transport.
- Default: the row is play (24 by 22 px), the scrubber, the time in data ink, then toggles such as loop. Dragging the scrubber of a scene or simulation pauses it. Play at the end starts again from 0.
- Default: playback is each viewer's own. A finished animation plays once when it lands. At rest it shows its finished picture, the video's last frame, which is also its poster, with the time at its end, so the picture and the time agree; Play starts it again from 0. The heading is in the player's title bar only: the video's own title band holds the one-line situation.

### Floating surfaces

- Hard: a floating surface is one card layer, at least 98% opaque, never a stack of films.
- Default: the voice pill and a render's status pill are fully rounded, with a `--paper-viz-border` hairline. The voice pill is the card at 98% with the small shadow, and opens with no transition. The status pill is 24 px and opaque, and Stop is a separate pill on the same surface.
- Default: the answer card is the top of one floating sheet with the composer: an opaque card, a 1 px shadow-border (`0 0 0 1px rgba(0, 0, 0, 0.08)`), a 16 px radius, and a soft whisper shadow. It opens in 200 ms on `--ease-out`.
- Default: the answer card says what is true now, in one complete sentence of up to two lines. In order: a failure in plain words with Retry; "Stopped" after Stop, with the number of unfinished parts; background work (a widget or an animation being made, ready, or failed with Retry); the agent's first sentence; otherwise what was added ("Added an equation and 3 notes"), never a shape count. Notes for the user, such as text the agent was stopped from removing, sit under it.
- Default: the card counts as chrome when the agent places and reveals work, and it folds into the ball, with a dot, when new work still lands under it. A failure, a note, or a question keeps it open.
- Default: the style panel stays closed until the user asks for it with the Style pill, and offers only the paper inks, without the opacity slider.

### Progress

One bar, `ProgressBar` (`client/components/ProgressBar.tsx`, styled as `.paper-progress`), shows how far along any work is that takes more than about 2 seconds: an animation, a widget's code, an agent request, and a voice `delegate` pass.

- Hard: work that takes more than about 2 seconds shows this bar, not only dots or a spinner. The working dots and the step text stay beside it.
- Hard: the track is 1 to 3 px, an opaque `--paper-viz-fill-dim` or `--paper-viz-line`. The fill is an opaque `--paper-viz-data` or `--paper-ink`. No film or fade sits over the bar or its parents.
- Hard: the bar never goes backward while the same work runs. An animation has one bar for the whole job, so a new phase starts where the bar stands.
- Default: the fill is `--paper-viz-data`, so the bar stays within the ink budget. It grows by `transform` alone, with a 300 ms linear glide. Under reduced motion it steps once a second, with no glide.
- Default: along the bottom edge of a placeholder (an animation or a widget) the bar is 3 px and spans the frame. Inside the answer card, the voice pill, the expanded conversation, and a thread note it is 2 px.
- Default: real progress drives the bar where it exists: the final video's rendered frames. Elsewhere the bar is an estimate. It eases toward 90% over the expected duration (about 81% at that duration, about 89% at twice it), never reaches 90% on its own, and fills when the work ends.
- Default: a percent shows only while real frames drive the bar. An estimate shows no number.
- Default: when a request ends, its bar fills and stays for 450 ms, then goes. Under reduced motion it goes at once.

The expected durations are measured on the plan model, in November 2026. The animation rows were measured again on November 8, after the writer's prompt was cut to one reference scene, the check deadline to 15 s, and the final video to 1280 by 720 (the same unit-circle scene renders in 17.6 s instead of 28.2 s).

| Work | Expected | Measured |
| --- | --- | --- |
| Agent request, typed or delegated | 15 s | 12 s and 18 s |
| Widget code, with its smoke test | 47 s | 36, 40, 46, 49, 55, and 56 s (November 8; low reasoning effort was no faster, at 46 s) |
| Animation: writing, then the whole scene's sketch | 40 s, to 70% of the bar | 39 and 43 s (earlier: 30, 37, and 39 s) |
| Animation: checking the sketch | 10 s, to 85% | 9 s, and 15 s when dropped at the deadline |
| Animation: a fix, its sketch and video | 10 s, real frames to 100% | 8 s |
| Animation: the final video | 10 s, real frames to 100% | Under 1 s left after the check: the video renders during it |
| Animation: the whole job | | 48 and 56 s; 66, 69, and 72 s from the ask to the video on the Phase 12 gate (before: 64 to 89 s, and 104 s for one unit-circle animation) |

The animation's phases and their stretches of the bar are in `client/shapes/video/progress.ts`. The other durations are `EXPECTED_MS` in `ProgressBar.tsx`.

### Animated previews, pan, and zoom

- Hard: a playing scene, simulation, or animation pauses its frame work while the user pans, zooms, or drags the canvas, and resumes from the same time without changing play or pause. The canvas counts as moving until its camera has been still for 180 ms (`client/shapes/playback.ts`): a scene's or simulation's clock holds, and an animation's video is held and goes on.
- Default: motion is short and on `--ease-out`. Things move only by transform and opacity, and a color change fades in 150 ms or less. Motion stops under reduced motion.

## Agent and canvas tools

The agent backend is a local TypeScript process that shares shape schemas and the command model with the frontend. Every board change, from the UI or the agent, is a validated command, so there is one code path for every change.

- Each command records its origin: user, agent, or voice.
- Dragging and other direct manipulation apply locally and immediately. The command is recorded after the fact.
- Agent commands carry the board revision they were based on. A command whose target changed since then is rejected as stale.
- Commands into protected user regions are rejected.
- Agent and voice commands add to the user's words but never delete or rewrite text in a shape the user made, even a selected one, unless the user's request asks for a text change (rename, reword, fix, delete, and similar). Such a command is rejected with reason `user-text`, and the answer card tells the user which text was kept.
- Cancel stops future agent work. Revert is a separate action, and reverting agent work never removes newer human work.

The agent's tools are commands:

| Tool | Effect |
| --- | --- |
| `map(frames, frameWidth, frameHeight)` | Places a row of titled topic-map frames, then the app requests one fill per frame |
| `create_note(text, near)` | Adds a text note next to a shape |
| `draw_arrow(from, to, label)` | Connects two shapes |
| `place_graph(spec, frame)` | Adds a `GraphShape` |
| `place_sim(type, params, frame)` | Adds a `SimShape` |
| `place_equation(latex, frame)` | Adds an `EquationShape` |
| `set_param(shape, key, value)` | Changes a parameter on a graph or simulation |
| `highlight(shape, part)` | Highlights a shape or a named part of it |
| `ask_prediction(shape, prompt)` | Asks the user to place a guess on a shape |
| `reply_in_thread(annotation, text)` | Answers an annotation in place |
| `render_animation(description, frame)` | Starts a background Manim job that adds a `VideoShape` when done |

**Model context.** Each call includes the shapes in and near the current view as JSON (type, props, position, frame), the selected objects, relevant annotation threads, the changes since the last call, and screenshots targeted at regions with freehand strokes or sketches. The JSON covers everything placed on the board and every parameter value.

**Models.** The backend is provider-agnostic via `/config` auto-detection across Mistral (`deepseek-v4-1-flash`, `mistral-large-4`, `zai-glm-5-4`), OpenAI, Anthropic, Google, and Meta, so the same session shares prefix caching and streaming across providers. A reasoning writer builds custom widgets and Manim animations.

## Visualization

The agent picks the fastest way that can show something, and loads the instructions for a slower way only when it needs it.

| Approach | Good for | How it is produced |
| --- | --- | --- |
| Native and catalog shapes | Equations, graphs, the projectile simulation, laid-out diagrams, free-body sketches, mockups | The model creates a shape and sets its props. Renders immediately, and the user can edit every part |
| Templates | Common topics, such as a projectile, a pendulum, a wave, or vector projections | The model instantiates a hand-written scene or widget and sets a few values. Renders within about 3 seconds |
| Scenes | New visuals made of geometry, formulas, and motion | The model writes a declarative scene, one object at a time (see below). First object within about 5 seconds, complete within about 15 |
| Generated code | Visuals a scene cannot express: custom interaction, pixel work, 3D, a clickable prototype from a mockup | A background job, like Manim. The model writes a small HTML and JS program that runs in a sandboxed iframe shape behind a placeholder. See "Generated code" below |
| Manim | Polished animations to keep. Representative frames of a low-resolution render are reviewed for layout while the final renders, and a fix replaces it. Content correctness is checked separately, from the source | `render_animation`, in the background. See "Manim animations" below |

Vega-Lite charts wait until a session needs real data charts. Mermaid is not used: the native `diagram` action lays out boxes and bound arrows the user can move, which a static Mermaid SVG cannot match.

### Scenes

A scene is one `scene` shape holding declarative data, in the style of Desmos and GeoGebra. Easel defines only the JSON envelope, and renders it with Mafs.

- **Primitives**, about 12:
  - `param`: a named number with a range, step, and unit. It is the same parameter type the graph and simulation use, so board sliders and `set_parameter` work unchanged.
  - `let`: a named derived value.
  - `point`: a position from expressions. A draggable point is an input, like a slider.
  - `segment`, `line`, `vector`, `circle`, `polygon`.
  - `plot`: y = f(x), parametric curves, and inequality regions.
  - `trace`: the path of a point over time.
  - `label` and `readout`: text, LaTeX, or a computed number, anchored to an object.
- **Fields on every object:** an `id`, which doubles as the part ID for pointing (`s1.velocity`), plus `visible`, `reveal` for predict, and an ink index. Scenes keep the paper look.
- **Time:** two deterministic modes.
  - Closed form, the default: objects use `t`, and playback scrubs it.
  - Stepped: a state block with step rules over `dt`, a fixed-step RK4 integrator, and stop and bounce events, for pendulums, damping, and orbits.

  Playback is local to each viewer. An optional shared pinned time lets the agent stop both views on the moment it explains.
- **Streaming:** the agent creates the scene, then adds or updates one object per action. Objects land one at a time, and each is its own command.
- **Data layout:** `params` and `objects` are stored as maps keyed by name and id, so a user's slider drag and an agent's edit to another object do not conflict. Stale checks and revert work at the level of the changed field for interactive shapes. A slider drag never makes an agent edit to another part of the scene stale, and reverting the agent's edit keeps the user's values.

### Correct, not only pretty

A screenshot catches layout problems, not wrong physics. So:

- Numbers come from the evaluator, never from the model's prose. The agent reads a scene as computed values, and quotes them.
- Each scene carries checks the agent writes, such as `range == v0^2*sin(2*theta)/g` or "energy drift under 1 percent". Failures come back to the agent in its next pass.
- Automatic lints catch values that break at a parameter's minimum, middle, or maximum, objects outside the view, zero-length vectors, and degree and radian or unit mixups.
- A state reads as words, never as a code: a readout writes `{test ? In : Miss}`, and a readout or label that shows a yes or no as 1 or 0 comes back to the agent as a scene problem.
- The same kind of check covers the other visuals: a graph whose curves fill less than 45 percent of its y range, even with every slider at its ends, comes back with the range that fits; a concept map holding a cycle comes back for each part that receives but leads nowhere, such as groundwater with no way back to the oceans.
- Arrows in a scene share one scale that keeps every arrow starting in view inside the view, so a large force still reads, and their lengths still compare.
- A "show formulas" toggle lets the learner see what is drawn. It and "Save as template" show on a selected scene only, so the learner's view holds the picture and its controls.
- Templates keep their checks, with a note of the session each was verified on.

### Generated code

Generated code is a background job with a placeholder. Its minimum safeguards are:

- An opaque-origin sandbox: `allow-scripts` without `allow-same-origin`, no network, a strict CSP, and libraries vendored locally.
- Every message from the frame is checked against a schema, with size and rate caps.
- A loop guard. `WKWebView` may not isolate iframes in their own process, so one infinite loop could freeze the board.
- A `snapshot()` call, because the agent's screenshot cannot see inside the frame.

The widget owns no durable state. It declares its params and state, receives them as props, and asks the host for changes. The host applies each change as an ordinary command.

**Durable and transient changes.** `easel.setState` and `easel.setParam` change the frame's own copy at once, so code that reads a value right after setting it sees the new value, and the frame redraws. Only a change made while the browser dispatches a trusted input event (a press, a drag, a key, a slider) goes to the board, and the host also checks that the user is at that frame: the pointer is over it, has just left it, or the frame has focus. Timers, animation frames, and code at start never become commands, and nothing is recorded as the user's without the user's input. Durable changes land when the input pauses for 250 ms, at most every 2 s during a long drag, so one drag is one command and one undo step.

**Clocks after a reload.** A widget restored from the saved board holds its timers and animation frames until the user's first press or key inside it, with a "Paused since the board loaded" pill, so a game or a countdown does not restart by itself. A widget that should move at once calls `easel.resume()`. Widgets written or placed in the current page run at once.

**Input.** With the select tool on, the frame takes the pointer, so the first press works the control under it; the title bar selects and moves the widget. With a drawing tool on, the pointer goes to the board. Ctrl or Cmd+Z, Shift+Ctrl or Cmd+Z, Ctrl+Y, Escape, and Delete pressed inside a widget go to the board, unless the widget handled them or a text field has focus. A wheel the widget does not use pans or zooms the board.

**Smoke test.** Before a widget is marked ready, the job runs it in a hidden copy of the same sandbox and drives every visible button, slider, number field, and drag handle. Each must change the widget's state, text, or drawing, the script must start without an error, and the content must fit the frame. A failure goes back to the writer once, with the problems. If the second attempt still fails, the better attempt lands: as failed when it does nothing at all, otherwise as ready with the problems noted for the agent.

**The paper kit.** Every widget gets the board's look and a small vendored library, `paper` (`client/shapes/widget/kit/`): the serif embedded as a font, the paper inks and the one accent, quiet buttons and the board's slider, and building blocks the writer must use: a plot with a fixed scale that never changes during a drag (equal axes for geometry, or `equal: false` for a graph), handles that clamp to the view and keep keyboard focus, arrowheads sized in screen pixels, labels on paper patches that keep clear of lines and of each other, angle arcs and right-angle marks, a slider row with units, a readout, preset buttons, and number formatting with the U+2212 minus sign, parentheses around negatives in working, and "≈" for rounded values. A plot, a handle, a slider, a readout, or a row of presets made again in the same element returns the one already there, updated, so a widget that builds them in its render function never stacks copies. Nothing in a row, stack, or side column grows wider than it. The writer's prompt (`worker/prompt/widgetPrompt.ts`) adds a teaching checklist: label on the drawing what each number means, show angles and right angles, draw the most important object last, write exact working, one symbol per quantity, defaults that show the idea at once, and an end state that agrees with itself.

**No topic templates.** Widgets have no hand-written templates. A template raises the score of the one topic it covers and teaches the writer nothing, so the kit, the prompt, and the checks carry what makes any widget good.

A browser lets a sandboxed frame navigate itself, and no CSP directive stops that. The host stops a frame that loads a second page, but by then one request has left. The Mac shell closes this gap by refusing every frame navigation in its navigation delegate. The guard runs at the start of every loop body and every function, so it catches runaway loops, recursion, and callbacks. It cannot interrupt one long built-in call, such as filling a huge array or a catastrophic regular expression. Only process isolation stops those, and `WKWebView` may not provide it.

### Manim animations

`render_animation` places an `animation` shape as a placeholder, then a background job makes the video. tldraw already has a `video` shape for dropped files, so the Manim video has its own type.

- **Render service.** The Worker cannot start processes, so a small local service runs Manim, like the ChatGPT plan helper (`render/server.ts`). The Mac shell runs it in the product. Each job runs in its own process group and folder, with a stripped environment, a wall-clock limit, and size caps. A static check refuses source that imports anything beyond Manim, the helpers, numpy, and math, or names files, processes, or the interpreter. An audit hook blocks sockets and other programs at run time, and on Linux the job also runs in a network namespace with no network.
- **Steps.** The writer model writes one scene. While it writes, the part written so far renders as a sketch: each animation's end state as a frame at low resolution, with no video. The placeholder shows the newest sketch, so the scene appears within seconds. The finished scene sketches in full, and Manim errors go back to the writer once. The final video, at 1280 by 720 (sharp at twice the size the player shows), starts rendering at once, split into up to three parts that render in parallel and are joined. The writer's prompt holds the rules and only the one reference scene closest to the brief, and the check holds no reference scene, which keeps both calls short. A check that runs past 15 s is dropped, and the first version stands. Meanwhile the writer checks the sketch's frames and an automatic layout check (text on text, text on or resting against lines and outlines, text off screen or too small) for layout, and its own source for content. It fixes the scene once with small edits. A fix replaces the first render only if it renders and the layout check finds no more problems in it.
- **Cache.** Renders are cached by a hash of their source, scene, quality, and the helpers. The same title and brief asked for again reuse the first source, so they come from the cache without a model call.
- **Records.** The shape holds the title, brief, status, source, render key, and duration, so commands, stale checks, and revert treat it like any shape. The render service keeps each finished render with its source, frames, and poster, keyed by the render key. This replaces the `renders` table for now.
- **Look.** Scenes subclass `EaselScene` from a small helper library (`render/py/easel.py`): the paper background and inks, the board's serif, a title band that holds the one-line situation (the heading is in the player's title bar, so the video does not repeat it), a caption band, and builders that keep labels readable and on screen. Manim's bright default colours are mapped to the paper inks.

### Agent actions and context

The model returns one JSON object of actions. It does not use native tool calls, so provider tool search does not apply. Context stays small this way:

- Unused actions are removed. Every remaining action keeps a one-line entry in the prompt, and the visual actions are always loaded, because they are the product.
- Long manuals, such as the scene language and the generated-code bridge, load on demand in groups. They are appended after the stable, cached part of the prompt, never edited into it, so prompt caching holds. A loaded group stays loaded for the conversation.
- Groups load up front from signals the client already has: a scene in view or selected, a frame the plan tagged as a scene, or a request to simulate or animate. A `load_tools` action is the fallback, and costs one extra model pass.
- The response schema keeps every action name, so OpenAI's and Meta's strict schemas do not change between requests.

Pointing while talking comes from Clicky. Clicky's model appends a tag like `[POINT:x,y:label:screen2]` to its reply. The app strips the tag with a regex, sends the rest to text-to-speech, and flies a cursor in a transparent overlay to the coordinates along a curved path. Clicky needs pixel coordinates because it points at arbitrary apps. On the canvas every target has a shape or part ID, so cues reference those directly, for example `g1.curve`. With a speech-to-speech model there is no text-to-speech step to strip a tag from, so Easel sends the same information as a `point` tool call before the speech (see Voice). The first version points at the phrase level: a cue fires when its sentence starts playing. Word-level timing needs audio alignment, such as text-to-speech that streams character timestamps. The AI has its own visible cursor on the board that moves between targets. The agent and the voice share it: during a typed request it flies to each place the agent draws or changes, including streamed previews, and leaves a few seconds after the last change. While a voice conversation runs, the voice's cues steer it.

## Annotations

An annotation is a mark plus a question. It is built in three steps: select and type, then mark and type, then mark and speak. Marks are made with the annotate tool, so ordinary drawing never starts listening or triggers the agent. Once mark and speak is in, listening starts as soon as an annotate stroke ends, so marking and speaking feel like one motion. The question is asked when the user stops talking (about 1.1 seconds of silence), with no Enter. Typing takes over from listening, and a typed question waits for Enter. The app shows which object it thinks the mark targets, and the user can correct it.

When a mark ends, the app takes the stroke's bounding box, finds the shapes it covers, and crops a screenshot of that region. The agent receives one object:

```json
{
  "annotation_id": "a_42",
  "stroke_type": "circle",
  "target_shape_ids": ["g1"],
  "target_detail": "GraphShape g1, y = x^2, near x = 2",
  "region_image": "<png>",
  "text": "why is the slope 4 here?"
}
```

The stroke binds to its target shapes with tldraw bindings, so moving or resizing a graph moves the circle and the AI's reply with it. If the target is deleted, the thread stays on the board, marked as detached. Each annotation is a thread: follow-up questions attach to it, and `reply_in_thread` answers there. The answer is to what the user is looking at, so when its note lands out of view, the camera glides to show it with its mark, unless the user is working.

Stroke type sets the default intent when the user gives no text. A circle means explain this, an underline means go deeper, and a strike-through means the user thinks this is wrong. Any text or speech overrides the default.

## Voice

Voice comes in three steps: push-to-talk, then mark and speak, then hands-free conversation. It uses a realtime speech-to-speech API with tool calling over WebRTC in the browser. The voice model gets the same canvas tools as the agent, so it can talk while it highlights, sets parameters, or asks for a prediction. Work that needs a frontier model, such as building a map or writing a new visualization, goes through a `delegate` tool that calls the agent backend and returns when the shapes are on the board. When the user interrupts, speech stops and pending actions that are now obsolete are canceled.

The AI speaks and writes at the same time: short spoken answers, with the durable content placed on the board as notes and shapes. A transcript of each exchange is stored with the board.

### How voice is built

**Provider.** OpenAI Realtime, with `gpt-realtime-2.1-mini`, the GA mini speech-to-speech model. It called the canvas tools correctly in every test turn, at about a third of the audio price of `gpt-realtime-2.1` ($10 and $20 per million audio input and output tokens, against $32 and $64), with reasoning effort `low`. The user's words are transcribed with `gpt-live-transcribe`, the same model as mark and speak.

**Session.** `POST /voice/conversation` mints a client secret that lasts 60 seconds, from `OPENAI_API_KEY` on the server. The server sets the model, voice, instructions, and tools, so the browser never sees the API key. The browser connects over WebRTC. When WebRTC cannot connect within 6 seconds, as on a network that passes only HTTPS, the same session runs over a WebSocket, and the page sends the microphone as 24 kHz PCM and plays the audio itself. A tab that saw WebRTC fail goes straight to the WebSocket after that. `?voice=ws` forces it.

**Control.** A small mic sits on the bottom row of the board. A click starts a conversation. Holding the mic, or holding the backquote key, is push-to-talk. The Hands-free toggle switches to server voice activity detection (500 ms of silence ends a turn). The pill shows Listening, Thinking, Speaking, or Drawing, and Undo for the last voice turn that changed the board.

**Tools.** The voice model reads the board as a system message, sent again whenever the board revision changed since it last read it. Each line is a shape with its ID, what it shows, its parameter values, and its part IDs.

| Tool | Effect |
| --- | --- |
| `point(cues)` | Flies the AI cursor to shapes or parts while the voice talks about them; see Pointing |
| `read_board()` | Returns the board description now |
| `set_parameter(shape, name, value, user_words?)` | The agent's `set_parameter` action, run as a voice command |
| `place_note(near, text)` | A short text note beside a shape or part |
| `ask_prediction(near, question)` | A "Predict:" note beside the shape; the voice then asks aloud and waits |
| `delegate(request)` | Sends the request to the agent pipeline as a user request, and answers when the pass ends, with the IDs of the new shapes |

Every board change from a voice tool is a command with origin `voice`, the board revision the voice model last read as `baseRev`, and one pass per voice response (`voice-<response id>`). Voice commands get the same checks as agent commands: a command whose target a person changed after `baseRev` is rejected as stale, and a command into the user's own shapes or frames is rejected unless the shape is selected or `user_words` quotes the user's latest utterance, the same rule as `claim_user_shapes`. A rejection goes back to the voice model as the tool's answer, so it can tell the user. Voice commands are never newer human work: reverting a voice turn, like reverting an agent pass, keeps changes the user made since. Delegated work runs as ordinary agent commands.

**Pointing.** Shapes and parts are addressed by ID. Part IDs come from what a shape already stores: `g1.curve` and `g1.curve2` for a graph's functions, `g1.point1` for its marked points, `g1.<parameter>` for a slider row, a scene's object IDs such as `scene1.ball`, and an equation's top-level terms `eq3.term1` to `eq3.termN` with `eq3.lhs` and `eq3.rhs`, measured from the typeset KaTeX. A speech-to-speech model has no text-to-speech step to strip tags from: tags written into its output are spoken, partly, as "G1.1" and the like. So pointing is a tool call. Before it speaks, the model calls `point` with one cue per thing, in order, each with a target and the first words of its sentence. The app splits the spoken transcript into sentences and matches cues to them in order by shared words, with the target's label; the first sentence takes the first cue. A cue fires when its sentence starts playing, estimated from the sentence's place in the transcript (68 ms per character) from when the item's audio started. The cursor flies along a curved path in about 650 ms, then a plain point pulses, and a highlight lays a yellow marker stroke over the part, along the curve itself for a graph's function. Pointing and highlights are overlays, not commands, so they never change the board. In a voice conversation the camera follows: a cue at a part out of view, work a `delegate` pass places out of view, and a note or parameter change the voice makes out of view glide the camera just far enough to show it, zooming out to no less than about half the user's zoom. It never moves while the user is pressing, dragging, scrolling, typing, or editing, or within 2.5 seconds of their last input.

**Stop.** When the user's turn only asks the AI to stop ("stop", "hold on", "wait", "never mind"), the app cancels the answer the server started to it, and no answer starts until the user speaks again.

**Interruption.** When the user starts talking (a press in push-to-talk, the microphone level over the AI's voice for 100 ms in hands-free, or the server's speech start), the app stops playback at once, truncates the item to what was heard, cancels the response being generated with its tool calls, drops cues not yet shown, and cancels a running delegate pass through the agent's cancel. Work already on the board stays; revert is a separate action. Over WebRTC the app mutes the remote audio and clears the server's output buffer, which truncates the item on the server.

**Transcripts.** Each user and AI line is stored in the `transcripts` table of the board store. An AI line is stored once its speech has played. When the user cuts the AI off, the line is stored as far as it was heard, estimated from the time played, and ends in an ellipsis.

## macOS shell

The canvas stays a web app. The Mac app is a Swift shell that loads it in a `WKWebView` and adds what needs native APIs.

| Feature | Implementation | Permission |
| --- | --- | --- |
| Global hotkey (double tap of a modifier) | `CGEvent.tapCreate` on `flagsChanged`, about a 0.5 s window | Accessibility |
| Floating board window | Non-activating `NSPanel` | None |
| Screen capture mode | ScreenCaptureKit | Screen Recording |
| On-screen selection overlay | Transparent `NSPanel` over the active display | None |
| Microphone | `AVAudioEngine`, or `getUserMedia` inside the web view | Microphone |

The hotkey is configurable and defaults to double Right Option. Double Fn or Globe is the macOS default dictation shortcut, and double Control is one of the dictation alternatives.

**Screen capture mode.** The user presses the hotkey while reading anything on screen, such as a PDF or a lecture slide, and circles a region. The crop lands on the current board as an image shape with the user's question attached as an annotation.

**Bridge.** The web app sends messages to Swift through `WKScriptMessageHandler`. Swift calls into the web app with `evaluateJavaScript`. Messages are JSON with a `type` field, such as `capture_ready` or `open_board`.

The open-source Clicky code (MIT) is a reference for the hotkey, capture, and overlay.

## Storage

Everything is local, in one SQLite database. The database is the SQLite storage of a Durable Object in the agent backend, `BoardDurableObject`. The backend already runs as a Worker with Durable Objects, and in local development their storage is a file in `.wrangler/state`, so a separate database process is not needed.

| Table | Key fields |
| --- | --- |
| `commands` | `command_id, board_id, origin, type, payload, base_rev, status, created_at`, plus `seq` for log order, `rev`, and the other command fields as JSON in `details` |
| `boards` | `board_id`, `title`, `created_at`, `updated_at` |
| `snapshots` | `board_id`, `rev`, `tldraw_snapshot`, `saved_at` |
| `annotations` | `annotation_id`, `board_id`, `stroke_type`, `target_shape_ids`, `text`, `created_at` |
| `thread_messages` | `annotation_id`, `author`, `text`, `created_at` |
| `transcripts` | `board_id`, `speaker`, `text`, `ts` |
| `renders` | `render_id`, `board_id`, `status`, `video_path`, `manim_source` |

Commands persist incrementally as they happen, and a full tldraw snapshot is saved periodically: every 25 commands, or 2 minutes after the last snapshot, and never while an agent is mid-pass, because its previews are not commands. A board loads as its latest snapshot plus the commands after it, and the whole log comes back with it. The command log is the source for undo, revert, and replay. Manim output files live in the app's support directory, referenced by path.

**Undo after a reload.** Undo and Redo walk tldraw's history of the page as it is open, and that history starts empty when the board loads; the board, the conversation, and the command log come back, but Undo has nothing to step back over until the user acts again. This is a decision, not a gap. Rebuilding the undo stack from the log would replay agent passes, voice turns, and user edits as one interleaved stack, so one Undo after a reload could reach back into another person's or the agent's work from an earlier session, which the command model keeps separate. Work from before a reload is taken back with revert, which acts on whole agent passes or voice turns, keeps newer human work, and survives reloads because it reads the log.

## Build phases

Development starts as a web app on localhost in the browser. Phase 0 tests the product bet with a rough version before the foundation gets polished. Each later phase has a gate that must pass before the next starts.

The phases keep their numbers, but after Phase 4 they are built in this order, so the agent gets good at visuals first:

1. Phase 6, interactive objects.
2. Phase 11, declarative and generated visuals.
3. Phase 12, Manim and `VideoShape`.
4. Phase 9, voice and pointing.
5. Phase 5, sketching and handwriting.
6. Then phases 7, 8, and 10, followed by 13 and 14.

0. **Rough loop, about two weeks.** tldraw agent starter, a simple command model, Ask with skeleton-then-fill, and select-and-type annotations. No styling work.\
**Gate:** run both test sessions and decide whether working this way beats chat.
1. **Paper canvas and typography.** Theme, rich text, frames, arrows, contextual controls, refined on a populated board.\
**Gate:** reading, selecting, editing, and navigating feel coherent with no AI involved.
2. **Commands, undo, and persistence.** Harden the command model: origin, stale-edit rejection, protected regions, cancel and revert, incremental persistence with periodic snapshots.\
**Gate:** reverting agent work never removes newer human work.
3. **Ask and progressive layout.** The agent asks the user when the form of an answer is open. New work lands beside related work, and the camera follows the agent as it creates, unless the user is working. The user can redo, expand, or stop any one part of the agent's work. Large asks finish across passes instead of hitting the output limit. Asks come by text, with drawings and selections as context; voice arrives in Phase 9.\
**Gate:** on both sessions, an open request gets a question, and the user can redo or stop one part of the agent's work without changing anything else.
4. **Annotations and threads.** Select and type, then mark and type, then mark and speak. Inferred target shown and correctable. Bindings across move, resize, and delete.\
**Gate:** ordinary drawing never starts listening or triggers the agent.
5. **Sketching and handwriting.** Raw ink first, then explicit refine actions, with the original sketch recoverable. Test Apple Pencil, finger panning, and trackpad drawing here.\
**Gate:** switching between drawing, selecting, and editing never fights modes.
6. **Interactive objects.** KaTeX equations and native editable diagrams, then Mafs graphs, then one deterministic 2D simulation. D3 for layout, Three.js when content needs 3D.\
**Gate:** either participant changes a parameter and both see the same result.
7. **Predict and compare.** Predictions, sketches, and alternatives stored as board objects. Results appear next to the originals.\
**Gate:** the board preserves how an idea changed.
8. **Learning mode.** Opt-in, for people who want to learn. Ordinary collaboration is unchanged. The agent shows a minimal worked example, asks the learner to predict or try the next step on the board before revealing it, and keeps a learner profile built from board evidence: predictions, questions, selections, and corrections. A per-topic concept graph the agent drafts and refines from that evidence sets the pace, and weak concepts come back for spaced review across sessions.\
**Gate:** a returning learner's next session starts from what they found hard, and the agent holds back until they have tried.
9. **Voice and pointing.** Push-to-talk, mark and speak, hands-free. Phrase-level pointing by shape and part ID.\
**Gate:** interrupting stops speech and obsolete actions.\
**Built (THE-142):** OpenAI Realtime voice with the canvas tools and `delegate`, push-to-talk and hands-free, the AI cursor, and voice commands with origin `voice`. On both sessions, speech stopped 169 to 209 ms after the user started talking, and voice turns revert like agent passes. Mark and speak is unchanged from Phase 4.
10. **Context and proactive behavior.** Debounced checks, canceled on new interaction, ignoring agent-originated changes.\
**Gate:** no self-triggering loops and no interruptions during active work.
11. **Declarative and generated visuals.** In order, each step with its own check:
    1. Agent context: a selection eval of about 40 prompts from the two sessions, token and cache metrics, removed actions, the system prompt split into cache blocks, then on-demand manuals with signal preloading. Check: selection accuracy at or above the baseline, prompt tokens down, and no extra model pass in at least 90 percent of requests.
    2. Scenes: expression parser v2 (multi-argument functions and conditionals), the `scene` shape with params, draggable points, the static primitives and closed-form time, computed descriptions, and field-level stale checks and revert. Check: the agent builds a projectile, a free-body diagram, and a wave, with the first object within 5 seconds and the scene within 15. A slider drag during an agent edit is not rejected, and revert keeps the user's values.
    3. Streaming and correctness: one action per object, agent-written checks, and automatic lints. Check: of 10 seeded wrong scenes, at least 8 are caught and repaired within one pass.
    4. Stepped time. Check: a large-angle pendulum, a damped oscillator, and an orbit, with energy drift under 1 percent over 10 periods, and identical frames for both participants.
    5. About 10 hand-written templates, and saving any scene as one. Check: a template renders within 3 seconds, and the agent prefers a fitting template to a fresh scene.
    6. Generated code as a background job, only when a session needs it. Check: no network, no access to the parent page, an infinite loop does not freeze the board, state goes through commands and revert, and the agent sees the snapshot.\
**Gate:** on both sessions, the agent shows a new concept as a live scene within 15 seconds, both participants change it, and its numbers pass their checks.
12. **Manim and `VideoShape`.** Background rendering with progress, cancellation, cached outputs, and isolated jobs.\
**Gate:** on both sessions, the agent shows an animation whose first preview frame appears within about 30 seconds of the request and whose final video lands within about 90. The user can stop it mid-render and nothing keeps running. Asking again for the same animation comes from the cache. A job that hangs, or whose source tries the network, is stopped without changing the board. Revert removes the video and keeps newer user work.
13. **Mac shell and screen capture.** `WKWebView` wrapper, hotkey, floating window, ScreenCaptureKit, with captures feeding the annotation flow.\
**Gate:** focus, multiple displays, and permissions work without a second interaction system.
14. **Cross-device.** iPad reconnect, shared-board updates, touch controls. Trusted HTTPS for microphone access on the local network.\
**Gate:** reconnecting never loses ink, annotations, or parameter changes.

The first complete milestone comes after Phase 9 in the build order above. At that point people and agents can write, draw, annotate, manipulate, speak, and point together, and the agent can explain with live objects, charts, diagrams, and animation. The combined experience gets refined before the remaining phases add more systems.

Each change is tested on the two fixed sessions, one interaction at a time, comparing the old and new versions. Tracked: wrong targets, lost or overwritten edits, response latency, unnecessary interruptions, and which version is preferred.

## Open questions

- [x] Realtime voice provider: OpenAI Realtime, with `gpt-realtime-2.1-mini` over WebRTC (see Voice).
- [ ] Which jobs, if any, move to a local model through MLX?
- [ ] Should boards link to each other when topics overlap?
