<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/brand/aftershock-banner-dark.svg">
  <img src="images/brand/aftershock-banner.svg" width="100%" alt="AfterShock — interactive seismic simulator · Creative Computational Architecture">
</picture>

<a href="LICENSE"><img align="right" src="images/brand/license-mit-mini.svg" width="116" alt="License: MIT"></a>
<img align="right" src="images/brand/cca-mini.svg" width="120" alt="Creative Computational Architecture">

*🇬🇧 English · [🇹🇷 Türkçe](README.tr.md)*

[![Code: MIT](https://img.shields.io/badge/Code-MIT-666666?style=flat-square&labelColor=1A1A1A)](LICENSE) [![Built with Three.js](https://img.shields.io/badge/Built_with-Three.js_%2B_vanilla_JS-666666?style=flat-square&labelColor=1A1A1A)](#architecture) [![Seismic code](https://img.shields.io/badge/Seismic_code-TBDY--2018-666666?style=flat-square&labelColor=1A1A1A)](#the-physics-inside)

**AfterShock is a browser-based earthquake visualization for architectural pre-design and a Computer Graphics and Virtual Reality course.** Model a reinforced-concrete building and compare a single simulated shake with accumulated mainshock–aftershock damage and a range of plausible outcomes. Named built-in waveforms are labeled **Synthetic (record-inspired)**. Real accelerograms can be loaded locally.

> **The code is open source under the [MIT License](LICENSE).** Run it, fork it, break buildings with it.

![Collapse test — weak building under the synthetic Kahramanmaras-inspired waveform: pancake collapse with live damage events](media/collapse-pancake.jpg)

**This is a real, open, in-development tool — built by architects, for the pre-design phase.** It grew through 19 versions (the private repo is literally named v19) out of a simple frustration: architects make the decisions that matter most for seismic behavior — story count, spans, wall layout, soft ground floors — before any engineer runs a model. AfterShock makes those consequences visible in seconds, with real physics instead of hand-waving. We keep developing it and welcome issues, forks and contributions.

---

## Watch it shake

<p align="center">
  <a href="media/aftershock-collapse-kahramanmaras2023.mp4">
    <img src="media/collapse-early-events.jpg" width="640" alt="Collapse scenario preview — click for full MP4">
  </a>
</p>

*The collapse preset runs under the synthetic Kahramanmaras-inspired waveform. Click the preview to watch the MP4.*

| Film | What it shows |
|---|---|
| [`media/aftershock-collapse-kahramanmaras2023.mp4`](media/aftershock-collapse-kahramanmaras2023.mp4) | **Collapse test** — 5-story soft-story building with weak concrete and no shear walls, Kahramanmaras 2023, progressive failure to pancake collapse |
| [`media/aftershock-elastic-izmit1999.mp4`](media/aftershock-elastic-izmit1999.mp4) | **Elastic response** — 5-story apartment under a synthetic Izmit-inspired waveform |

---

## Try it

**Locally** (any static server works — the app is pure vanilla JS + Three.js from CDN, no build, no bundler, no package.json):

```bash
cd AfterShock
python3 -m http.server 8080 --bind 127.0.0.1
```

Open [AfterShock at 127.0.0.1:8080](http://127.0.0.1:8080/). On Windows, use `py` or `python` in place of `python3` if needed. Keep the terminal open while you use the simulator.

Quick start inside the app: **Build Structure → Start Test.** Then open **Settings** and start breaking things — pick the *Collapse Scenario* preset, cut columns at ground level, thin the stirrups, soften the soil.

---

## What you can do with it

- **Model a building in seconds** — story count, basement stories, grid spans (X/Y independently), column/beam sections, concrete class, reinforcement ratio, shear walls, elevator core, balconies, slab type. Eight ready presets from a 2-story shop to a 12-story tower.
- **Pick your earthquake** — six Turkey-inspired synthetic waveforms (Kahramanmaras 2023, Izmit 1999, Erzincan 1939, Bingol 2003, Van 2011, Elazig 2020), four other record-inspired synthetic waveforms (Northridge 1994, Kobe 1995, Chile/Maule 2010, Nepal 2015), or a synthetic spectrum wave. Set magnitude, fault proximity and soil class and let the tool derive PGA via an approximate GMPE.
- **Watch the response live** — roof displacement, interstory drift, base shear, ground acceleration, incoming wave type (P / S / Rayleigh / Love), resonance check, hysteresis loop on a fixed-scale force–displacement graph.
- **Explore simulated failure** — construction-defect presets (sparse stirrups, concrete variance, segregation, missing rebar), columns cut at ground level, soft ground floors, liquefaction-prone soil. Watch the damage-event log fill up: first crack, severe damage, member collapse, progressive structural failure.
- **Fix it** — add shear walls by clicking columns on the plan, add a basement, switch to a raft or pile foundation, or put the whole building on seismic isolators (LRB / FPS / HDRB) and watch base shear drop.
- **Read the verdict** — an architect-oriented performance report: safety factor, per-story drift table, damage timeline, weak direction with the reason, and TBDY-referenced retrofit tips.

| | |
|---|---|
| ![Elastic response — 5-story building, English HUD, wave band flowing](media/ui-overview-elastic.jpg) | ![Weak building built and ready — soft story flagged before the quake even starts](media/collapse-scenario-built.jpg) |
| **Elastic response** — the 5-story apartment under the Izmit-inspired waveform. | **Pre-flight warnings** — the weak scenario is flagged (soft story, no shear walls) before the shaking starts. |
| ![Damage events accumulating seconds into the test](media/collapse-early-events.jpg) | ![Aftermath — hysteresis loop and event log after collapse](media/collapse-aftermath.jpg) |
| **Collapse in progress** — the event log shows the order of damage and failure. | **Aftermath** — the event log and response graph remain visible. |

---

## The physics inside

This is not a canned animation — it is a live structural model. Each frame:

```
ground motion input   →  Newmark-Beta time integration (β=0.25, γ=0.5)
                          on a shear-frame MDOF model, story stiffness from
                          cracked sections (TBDY-2018 Table 4.2)
                       →  tridiagonal stiffness system solved with the
                          Thomas algorithm every step
                       →  member checks: column shear/axial capacity,
                          P-M interaction, beam & wall damage indices
                       →  TBDY-2018 irregularity checks: soft story
                          (Table 3.6), torsion (CR-CM eccentricity),
                          wall area ratio ΣAw/ΣAp, drift limit 2%
                       →  verdict + damage events + 3D visuals
```

Key modeling choices (original simulation):

| Topic | Approach |
|---|---|
| Dynamics | Newmark-Beta constant-average-acceleration, unconditionally stable |
| Stiffness | Cracked sections per TBDY-2018 Table 4.2 — column 0.70, beam 0.35, wall 0.50 |
| Solver | Thomas algorithm on the tridiagonal story-stiffness matrix, every time step |
| Column capacity | P-M interaction with a reinforcement-ratio-dependent balanced point |
| Soft story | Story stiffness ratios per TBDY-2018 Table 3.6, flagged live |
| Torsion | Center-of-rigidity vs center-of-mass eccentricity check |
| Soil | Vs30-based site class (ZA–ZE, TBDY-2018 Table 3.3), bearing check q_d vs q_allow, liquefaction index |
| Isolators | LRB / FPS / HDRB as period-shift + added damping + PGA reduction |
| Waves | P / S / Rayleigh / Love arrival visualization tied to the synthetic input |
| Damping | 5% default, user-adjustable |

**Honest limits:** this is a pre-design assessment tool, not a licensed analysis package. The GMPE-derived PGA is approximate — for real SS/S1 values use the official AFAD hazard map. Final structural design always requires a licensed engineer. The report says this in bold, on purpose.

---

## Sequence Lab

1. Build or edit a frame in the original view. Open **Sequence Lab** from the top bar.
2. Keep the synthetic input or open **Local motion files** to upload PEER AT2 or uniformly sampled CSV. Choose one or more mainshock candidates and an optional aftershock file. Otherwise the aftershock is a scaled copy. See [ground-motion inputs](data/records/README.md).
3. Set the seed in **Settings → Earthquake** or use the URL parameter `?seed=123`. Set the number of aftershocks, amplitude multiplier, quiet gap, and optional onset delay. Choose **Run sequence** or **Run ensemble** and use the timeline to inspect the outcome.
4. Compare stages, clip the model, inspect a floor, or walk through it with mouse-look and WASD. The plan editor stays in the original building view. The research model reads the current building and plan edits when the lab opens.
5. Press **P** for performance. Use **Section, stereo, and feedback** to switch geometry detail and export metrics. Red–cyan and split-screen stereo are optional. Phone gyro uses browser permission and needs a secure context. The mouse, touch and keyboard modes work without a headset.

The sequence solver represents a floor as X, Y and rotation with direction-dependent springs at column and shear-wall positions. Spring history retains plastic deformation and hysteretic energy. The ensemble varies concrete strength, steel yield, damping, mass, stiffness and excitation. Result probabilities are conditional on those assumptions and this run's inputs. IDA-lite is a five-level exploratory scaling plot, and the HAZUS-style bins use project-specific thresholds.

The original simulation and the research solver share the plan but use different modeling assumptions. The research model visualizes beam and slab geometry and estimates damage in column and wall springs. Quiet gaps permit free vibration and carry forward material state. The re-entry indicator is a simulated pre-design heuristic. **Do not use it for access or retrofit decisions.**

## Tests and OpenSees comparison

Run the app with the static server above and use Node.js 22 or newer for the dependency-free tests.

```bash
node --test tests/
```

The offline validation environment needs Python 3.12 and the pinned packages in [validation/requirements.txt](validation/requirements.txt). From the project root, run:

```bash
python -m pip install -r validation/requirements.txt
python validation/export_to_json.py
node validation/compare.mjs
python validation/plot.py
```

Five canonical RC frames received identical synthetic arrays in AfterShock and OpenSeesPy, each with a mainshock and a scaled aftershock. Only the regular 3- and 5-story frames were used for calibration.

| Held-out case | Period error | Peak roof error | Residual drift error | End damage proxy error |
|---|---:|---:|---:|---:|
| Regular, 8 stories | −27.4% | +78.5% | +0.007 pp | +4.697 pp |
| Soft story, 5 stories | −2.1% | +1.2% | −0.003 pp | −80.733 pp |
| Torsional irregularity, 5 stories | −2.3% | +7.4% | +0.159 pp | −83.779 pp |

See the [full report](validation/REPORT.md), [per-story errors](validation/per-story.csv) and [roof traces](validation/roof-response.png). Large errors limit the damage-memory and re-entry claims. See [performance results](docs/PERFORMANCE.md) for integrated-GPU frame intervals and resource estimates.

## Classroom study and project materials

Open `?study=1`. The study uses consent, six fictional cases, counterbalanced display conditions, and local exports. It measures agreement with model outcomes. The study has no participant results yet. Analyze exported files with `python study/analysis.py path/to/exports/*.json` (or pass files explicitly on Windows).

- [Architecture](docs/ARCHITECTURE.md)
- [CGVR syllabus map](docs/SYLLABUS_MAP.md)
- [Paper outline](docs/PAPER_OUTLINE.md)
- [Prior-art search checklist](docs/PRIOR_ART_TODO.md)
- [Five-minute demo script](docs/DEMO.md)

---

## Deploy your own

The repo ships with a Cloudflare Workers config:

```bash
pip install jsmin && python3 build.py   # minified copy in ./dist
npx wrangler deploy                     # serves ./dist as static assets
```

The default deployment uses the workers.dev address. To use a custom domain, add a route for it in the Wrangler config. Any static host (GitHub Pages, Netlify) works too. Deploy the repo root directly if you skip minification.

---

## Roadmap (open — contributions welcome)

- ~~English-only interface.~~
- **Translate remaining code comments** (a few hundred Turkish inline comments survive; they don't affect behavior).
- **Post-test report polish** — export the performance report as PDF.
- **Pushover curve** — static nonlinear capacity curve alongside the time-history run.
- **Study benchmarks** — more legally usable ground motions and longer settling windows.
- **Mobile UX** — the panels work on phones, but the 3D scene deserves touch-first controls.
- **Validation coverage** — common section-level damage measures and positive reference collapse cases.

If you are a structural engineer and something offends you — please open an issue. That is exactly the review this tool wants.

---

## Tools & Credits

| Tool | Role |
|---|---|
| [Three.js](https://threejs.org/) (0.161.0) | 3D rendering |
| Vanilla JavaScript | Engine, UI, charts and Web Worker |
| [OpenSeesPy](https://openseespydoc.readthedocs.io/en/latest/) | Offline finite-element reference |
| [Vamvatsikos and Cornell](https://doi.org/10.1002/eqe.141) | Incremental dynamic analysis reference |
| [FEMA HAZUS](https://www.fema.gov/sites/default/files/2020-10/fema_hazus_earthquake_technical_manual_4-2.pdf) | Damage-state terminology |
| [John Brooke](https://hci-studies.org/methods-and-measures/downloads/SUS_Brooke1996.pdf) | System Usability Scale, paraphrased in the study |
| [TBDY-2018](https://www.resmigazete.gov.tr/eskiler/2018/03/20180318M1-2.htm) | Turkish Building Earthquake Code — the rule base |
| Claude / Claude Code (Anthropic) | AI pair-engineer across all 19 versions |
| [jsmin](https://pypi.org/project/jsmin/) · Python | Optional build/minify step |
| [Cloudflare Workers](https://workers.cloudflare.com/) | Hosting for the live demo |

---

## License

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/brand/cca-mono-dark.svg">
    <img src="images/brand/cca-mono.svg" width="120" alt="Creative Computational Architecture — CCA">
  </picture>
</p>

<p align="center">
  <a href="LICENSE"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/brand/license-mit-dark.svg">
    <img src="images/brand/license-mit.svg" width="400" alt="License: MIT">
  </picture>
</p>

[MIT](LICENSE) — free for any use, including commercial. Attribution appreciated.

<p align="center"><sub>© 2026 Creative Computational Architecture — Caglar Celik Architects (CCA)</sub></p>
