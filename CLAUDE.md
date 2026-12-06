# CLAUDE.md

Guidance for AI coding agents working in this repository.

## What this repo is

A browser-based 3D earthquake simulation and structural assessment tool for
architects (pre-design phase). Pure vanilla JS + Three.js 0.161.0 via CDN —
no framework, no bundler, no package.json. Structural checks follow TBDY-2018
(Turkish Building Earthquake Code). See [README.md](README.md) for the physics.

## Dev server

```bash
python3 -m http.server 8080   # then open http://localhost:8080
```

`build.py` is only needed for deploys; `wrangler.jsonc` deploys `./dist` to
Cloudflare Workers. It minifies the CSS, copies the JavaScript and the fonts
verbatim, and rewrites the cache-bust query strings in `index.html`.

**Do not minify the JavaScript.** `jsmin` can change the spacing of text
displayed from JavaScript template literals.

## Architecture

`app.js` owns the original building, plan editor, scene, and preset UI.
`engine/legacy.js` contains the original Newmark and member routines.
`engine/diaphragm.js` and `engine/sequences.js` run the research sequence
model without DOM or Three.js. `workers/sequence-worker.js` runs nominal
and ensemble jobs. `research/` contains the Sequence Lab and its renderer.
`validation/` contains the separate Python/OpenSees validation pipeline,
and `study/` contains the local classroom task and analysis. The full
module map is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Key engineering constants (TBDY-2018): cracked sections column 0.70 / beam
0.35 / wall 0.50 (Table 4.2); drift limit 2%; damping 5%; Newmark β=0.25
γ=0.5; soil classes ZA–ZE (Table 3.3); soft story per Table 3.6.

Key methods: `animate()` (rAF loop, substeps the solver), `simulateStep()`
(one integration step), `engine/legacy.js:integrateDirection()` (Newmark-Beta + Thomas
solve on the tridiagonal bands), `evaluateDamage()` (member checks and damage
accumulation), `buildModel()` → `buildDynamicModel()` → `prepareRunState()`
(rebuild chain), `_computeTorsionCheck()`, `_computeSoftStoryCheck()`,
`_computeWallAreaRatio()`, `updateHUD()`, `showFinalReport()`.

## Gotchas

- `app.js` is monolithic — search by method name, not line number.
- Browsers cache ES modules aggressively — hard-refresh after changes.
- Wall-related checks must handle the no-wall case.
- Single-story buildings skip the soft-story check.
- **Wall orientation is geometric**: `orientation: "x"` means the wall's
  *length* runs along X (see `addWallPier`, `createCoreWalls`,
  `updateWallTransforms`), so it resists load in X and gets the full
  stiffness in `wallKX`. Out-of-plane keeps a nominal 25%. This was inverted
  once already — keep `buildDynamicModel`, `evaluateDamage`,
  `_computeTorsionCheck` and `_computeWallAreaRatio` agreeing.
- **Liquefaction is a screening indicator only**, gated on the soil preset's
  `liquefactionProne` flag, driven by Arias intensity of the input motion. It
  produces tilt/settlement visuals and one collapse trigger; it does *not*
  degrade foundation or story stiffness. See the comment blocks in
  `evaluateDamage()` and `updateRootRocking()` before changing it.
- The original presets use fixed physics steps and seeded layout and debris.
  Keep visual effects in a separate random stream. Keep the same seed and
  integration step when comparing engine results.
- Built-in named motions are synthetic (record-inspired). Keep the labels
  explicit. The worker and offline validation can run with no licensed data.
- Run `node --test tests/` (Node.js 22+). Serve through the standard Python
  server. Keep browser modules on `.js` for its Windows MIME mapping.
- `readParams()` must never let `NaN` through: `clamp()` passes NaN along, so
  numeric reads go via the `readNumeric` fallback helper.
- The CSS minifier in `build.py` protects `calc()/min()/max()/clamp()/env()`
  — a naive minifier breaks `calc(100% + 16px)`.
- Some inline code comments are still Turkish. The UI is English-only.

## House rules

- **No secrets, no session logs.** Never commit credentials, tokens, IPs,
  absolute local paths, or AI-session transcripts. This is a public repository.
- All UI strings and new comments in **English**.
- Credit tools (README § Tools & Credits); never paste raw session output.
- This tool is explicitly pre-design only — never remove or weaken the
  disclaimer in the README or the report.
