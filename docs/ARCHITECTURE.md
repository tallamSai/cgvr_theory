# Architecture

AfterShock serves plain HTML, CSS and JavaScript. Three.js 0.161.0 comes from the CDN. Node.js 22 or newer runs the engine tests without npm packages.

## Module map

- `app.js` rebuilds and renders the original building, owns the plan editor, and runs the original preset simulation. `integrateDirection`, capacity interaction, member damage increments and integrity calculations are pure routines in `engine/legacy.js`. A fixed 1/240 s physics step separates the original response from the display refresh rate. Mulberry32 restarts layout and debris streams at build or run time. Visual dust uses its own stream.
- `engine/synthetic.js` holds synthetic, record-inspired waveforms. `engine/records.js` validates AT2 and CSV, converts acceleration to SI units, and optionally removes its fitted linear trend. `engine/random.js` defines the seed convention.
- `engine/models.js` converts the active building and plan edits into a serializable model. Columns and shear walls contribute in both plan directions. For walls, the axis of the length carries full in-plane stiffness. Beams modify the frame stiffness through the existing build logic and appear in the render model, with no independent beam spring in the research solver.
- `engine/diaphragm.js` solves floor X/Y/θ motion with implicit Newmark and a block-tridiagonal Newton correction. Each member has two bilinear kinematic-hardening springs. Committed plastic offsets and energy modify stiffness, strength and pinching across steps. Gravity enters as negative geometric stiffness. `getDamageState()` and `setDamageState()` snapshot and restore committed state for the same model and parameters.
- `engine/sequences.js` runs consecutive shocks with the same damaged engine instance. Quiet intervals use zero ground input and allow free vibration to decay. It reports drift, base shear, hysteretic energy, member indices, event times, project-specific damage bins and a pre-design re-entry heuristic.
- `workers/sequence-worker.js` evaluates the nominal sequence, then the seeded Monte Carlo runs and five intensity levels. The UI cancels by terminating the worker. Sample variability uses bounded distributions for mass, concrete, steel, stiffness and damping, and local record selection or synthetic phase perturbations. The worker exports numerical failure counts.
- `research/lab.js` manages the Sequence Lab dialog, uploads, timeline, result summaries and exports. `research/view.js` owns a separate WebGL scene, shader, instanced members and ghosts, section caps, stereo composition and input. The original renderer pauses while the dialog is open.
- `study/study.js` balances condition and case assignment, collects voluntary responses in local storage, and exports JSON or CSV. `study/analysis.py` analyzes exports offline.
- `validation/models/frame.py` builds the OpenSees reference models. `motions.mjs` exports shared synthetic arrays. `export_to_json.py`, `compare.mjs` and `plot.py` reproduce the comparison.

## Conventions and limits

- Models use metres, kilograms, seconds, newtons and radians. The horizontal axes are X/Y in the solver and X/Z in Three.js. Rotational displacement at plan location `(x,y)` contributes `(yθ,−xθ)` in the linearized solve.
- The numerical state is deterministic for the same runtime, inputs and seed. Graphics frame timing, browser input, and wall-clock worker time naturally vary. The original collapse graphics remain separate from the research model, which freezes its response after crossing the drift cutoff.
- The sequence model estimates column and wall spring damage. Beam and slab surfaces provide visual context. Damage states use HAZUS-style names and custom thresholds. The model omits distributed joint failure, soil interaction beyond inherited effective properties, and 3D collapse mechanics.
- The study uses the nominal sequence model as the scoring reference for all conditions. The OpenSees comparison characterizes model discrepancy and supplies no ground truth about real building access.

## Verification by phase

Run `node --test tests/` from the project root and load the static server to exercise both views.

- **Foundation.** Compared all eight original presets in Chrome at seed 1 and a common 1/240 s step. Peak drift, roof displacement, and base shear matched the original source exactly. The two collapsing presets still collapsed. The dedicated Collapse Scenario reached the cutoff at 0.571 s. This comparison controls the time step and seed because the original animation scheduled integration from the render loop.
- **Nonlinear sequence and worker.** Tests cover nonzero torsion for an eccentric plan, saved-state resumption, energy conservation for the linear integrator, deterministic sequence outputs, and invalid residual reporting after collapse. Browser checks exercised local AT2/CSV fixtures, progress, cancellation and result download. The original simulation keeps its preset solver and the research path uses the new springs.
- **Graphics and immersion.** Chrome exercised orbit, plan, clipping, caps, comparisons, walk-through, red–cyan and split stereo. See [measured frame intervals](PERFORMANCE.md). A physical phone sensor test remains pending, and WebXR depends on the requested emulator verification.
- **OpenSees comparison.** All five reference jobs finished. The held-out cases include a +78.5% roof peak error and −83.779 percentage-point error on the shared damage proxy. The [validation report](../validation/REPORT.md) gives the full comparison.
- **Classroom study.** A scripted pilot completed all six cases, two per condition, and verified the local questionnaire, export, erase and offline analysis. The synthetic trial measured the software flow only. Classroom participant data are pending.
