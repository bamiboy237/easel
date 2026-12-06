# Easel Design System

Easel pairs a high-precision Vercel Geist chrome system with an architectural monochrome canvas and Emil Kowalski interaction discipline. Prose, math equations, and live diagrams carry color intentionally for pedagogy; all interface chrome stays restrained, achromatic, and shadow-bordered.

## 1. Visual Theme and Atmosphere

- Primary canvas background (`--paper`): `#FAFAFA` (`rgb(250, 250, 250)`)
- Elevated surface and shape cards (`--paper-card`, `--paper-sheet`): `#FFFFFF` (`rgb(255, 255, 255)`)
- Recessed surfaces and hover states (`--paper-wash`, `--paper-hover`): `#F2F2F2`
- Pressed state (`--paper-pressed`): `#EBEBEB`
- Hairline structural rule (`--paper-rule`): `#EAEAEA`
- Primary ink (`--paper-ink`): `#171717` (`rgb(23, 23, 23)`)
- Secondary ink (`--tl-color-text-2`): `#4D4D4D`
- Muted / data ink (`--paper-viz-data`, `--tl-color-text-3`): `#6F6F6F` (`62%` `--paper-ink` in `--paper-card`)
- Interactive accent (`--paper-accent`): `#0072F5` (`rgb(0, 114, 245)`) for active selection, listening state, loop-on state, status indicator dots, and focus indicators
- Alt native input focus (`--paper-accent-focus`): `#005FCC`

### Control Shade Scale

Opaque mixes of `--paper-ink` (`#171717`) into `--paper-card` (`#FFFFFF`):

- `--paper-viz-grid` (`7%`): `#EFEFEF`
- `--paper-viz-fill-dim` (`14%`): `#DFDFDF`
- `--paper-viz-fill` (`20%`): `#D1D1D1`
- `--paper-viz-line` (`30%`): `#B9B9B9`
- `--paper-viz-line-strong` (`45%`): `#979797`
- `--paper-viz-data` (`62%`): `#6F6F6F`
- `--paper-viz-border`: `12%` `#171717` over transparent
- `--paper-viz-border-hover`: `20%` `#171717` over transparent
- `--paper-viz-border-focus`: `30%` `#171717` over transparent

## 2. Typography

- UI Sans (`--font-sans`): `'Geist Variable', 'Geist', -apple-system, BlinkMacSystemFont, sans-serif` (self-hosted via `@fontsource-variable/geist`) with OpenType `font-feature-settings: "liga" 1, "calt" 1`.
- Monospace (`--font-mono`): `'Geist Mono Variable', 'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace` (self-hosted via `@fontsource-variable/geist-mono`), paired with `font-variant-numeric: tabular-nums` on slider values, timers, axis tick labels, and code blocks.
- Canvas Editorial Serif: `'Source Serif 4 Variable'` preserved strictly for mathematical explanations, questions, titles, and LaTeX prose on the board.
- Three-weight hierarchy: weights are restricted to `400` (body/prose), `500` (interactive labels, controls, code), and `600` (display headings and wordmark only). Never use weight `700` in UI chrome.
- Negative display tracking: apply `-0.025em` to `-0.04em` letter-spacing on headings and wordmarks; keep body tracking at `0`.

## 3. Elevation and Focus

- Shadow-as-border: prefer layered `box-shadow` hairlines over layout-shifting `border: 1px` rules on floating panels and cards:
  - `--ds-shadow-border`: `0 0 0 1px rgba(0, 0, 0, 0.08)`
  - `--ds-shadow-border-small`: `0 0 0 1px rgba(0, 0, 0, 0.08), 0 2px 2px rgba(0, 0, 0, 0.04)`
  - `--ds-shadow-border-medium`: `0 0 0 1px rgba(0, 0, 0, 0.08), 0 2px 2px rgba(0, 0, 0, 0.04), 0 8px 8px -8px rgba(0, 0, 0, 0.04)`
  - `--ds-shadow-border-large`: `0 0 0 1px rgba(0, 0, 0, 0.08), 0 2px 2px rgba(0, 0, 0, 0.04), 0 8px 16px -4px rgba(0, 0, 0, 0.04)`
  - `--ds-shadow-menu`: `0 0 0 1px rgba(0, 0, 0, 0.08), 0 1px 1px rgba(0, 0, 0, 0.02), 0 4px 8px -4px rgba(0, 0, 0, 0.04), 0 16px 24px -8px rgba(0, 0, 0, 0.06)`
- Double-ring focus (`--ds-focus-ring`): `0 0 0 2px #ffffff, 0 0 0 4px #0072f5` for panel buttons, controls, and focusable surfaces; crisp `2px` ink outline (`2px` offset) on canvas board sliders and transport buttons.
- Radius discipline: `6px` for compact buttons/tags/inputs, `10px–12px` for cards/thread notes/graph sheets, `16px` for the floating composer card, `9999px` for status pills.

## 4. Motion and Interaction Discipline (emil-design-eng)

- Custom easing tokens:
  - `--ease-out`: `cubic-bezier(0.23, 1, 0.32, 1)` for entrances, reveals, and press recovery
  - `--ease-in-out`: `cubic-bezier(0.77, 0, 0.175, 1)` for on-screen movement
  - `--ease-drawer`: `cubic-bezier(0.32, 0.72, 0, 1)` for drawer slides
- Forbidden motion patterns: never use CSS `ease-in`, never use `transition: all`, and never animate entrances from `scale(0)` (minimum entrance scale `0.94`, paired with opacity).
- Tactile press feedback: chrome buttons respond on pointer-down with `transform: scale(0.97)` (`100ms` duration, `160ms` release on `--ease-out`).
- Hover media gating: gate visual hover fills and lifts under `@media (hover: hover) and (pointer: fine)` where applicable so touch devices never suffer sticky hover states.
- GPU-only animation properties: animate `transform`, `opacity`, `background-color`, `color`, and `box-shadow` explicitly; never animate layout geometry (`width`, `height`, `margin`, `padding`).
- Duration discipline: keep interactive UI transitions under `300ms` (`100–160ms` press, `125–200ms` popovers/cards, `240ms` drawers).
- Reduced motion: honor `@media (prefers-reduced-motion: reduce)` by dropping spatial movement (`transform`), holding breathing indicators steady, and disabling smooth progress fill interpolation.
