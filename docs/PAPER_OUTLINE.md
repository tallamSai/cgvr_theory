# Paper outline

## Abstract

Describe the comparison between deterministic animation, persistent-damage visualization, and probabilistic outcome visualization. Fill in participant and effect estimates only after collecting responses. Include a leading model discrepancy from the held-out benchmark.

## Introduction

Ask whether showing accumulated seismic damage and a range of plausible outcomes changes how accurately non-engineers judge the fictional re-entry scenarios. Define re-entry scoring as agreement with an explicitly stated simulation rubric. Discuss confidence and decision time separately.

## Related work

- Position the numerical reference against [OpenSeesPy](https://openseespydoc.readthedocs.io/en/latest/).
- Distinguish the exploratory PGA curves from [Vamvatsikos and Cornell's incremental dynamic analysis](https://doi.org/10.1002/eqe.141) and discuss the limits of using [HAZUS damage-state names](https://www.fema.gov/sites/default/files/2020-10/fema_hazus_earthquake_technical_manual_4-2.pdf).
- Review empirical and numerical work on mainshock–aftershock residual capacity and residual drift. Record the datasets and validation conditions for each paper.
- Review uncertainty ensembles, interval plots, color accessibility, and perception of spread. Compare them with three-stage viewports and translucent geometry.

## Method

Specify the diaphragm degrees of freedom, spring return mapping, energy accumulation, P-Δ approximation, and damage scoring. State acceleration provenance, scaling, baseline correction and sampled distributions. Describe the fixed seed, worker, GPU attributes, ghost dither, section caps, and mouse, keyboard and stereo controls.

## Validation

Report the calibration split, held-out test errors, observation window for residual drift and definition of the shared damage proxy. Include per-story peak drift, roof time-history NRMSE and all nonconvergence and collapse observations. Report browser, renderer, resolution, warm-up, sample window, draw counts, triangles and estimated memory. Separate frame intervals from GPU time.

## User study

Use the seeded six-case schedule with two cases per condition. Aim for 15–30 voluntary participants, with class and school approval as applicable. Report judgment and floor-choice accuracy against model labels, response-time median, confidence reliability and exploratory paired tests. Report the paraphrased SUS score separately. Log withdrawals and excluded cases without names or identifying details. Start with a small pilot to catch instructions or visual modes participants misunderstand.

## Discussion and limitations

Current evidence can establish numeric reproducibility within the tested runtime, measured discrepancies on the five selected frames, and observed rendering performance on the test hardware. Participant data could support a comparison of these interfaces on these fictional cases, with uncertainty intervals and likely case and sample effects.

The study cannot establish safe real-world re-entry, retrofit effectiveness, generalization to actual structures, absolute hazard or collapse probabilities, or improved judgment before any participant data exists. Matched synthetic accelerations, simplified section behavior, short settling windows, and limited collapse cases restrict the structural comparison.

## Future work

Benchmark with licensed data and a wider intensity range. Investigate reference section-level damage, residual drift after longer settling, device coverage, and the independent effects of damage visualization and uncertainty. Document preregistration and wider participation if the class project is extended.
