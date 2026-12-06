# Preliminary OpenSees comparison

This is a course-project comparison between two numerical models. It supplies no basis for building access, retrofit, permits or structural design.

Five fixed-base RC frames use four columns and four perimeter beams per floor. OpenSees uses Concrete02 and Steel02 fibers, force-based elements, gravity loading, rigid diaphragms and P-Δ columns. AfterShock condenses each floor to three degrees of freedom with distributed story springs. These models can disagree for substantive reasons.

Both tools use the same synthetic, record-inspired acceleration arrays at 0.02 s, followed by a 0.65-amplitude copy. Motions were generated for this comparison and are not real records. The sequence includes a three-second quiet gap and an eight-second final settling window.

Grid calibration minimized squared relative period and peak roof-displacement errors on the regular 3- and 5-story frames only. Chosen stiffness multiplier 0.3 and yield multiplier 0.44. The remaining cases were held out.

| Case | Split | Period error | Peak roof error | Base shear error | Roof X NRMSE | Residual drift error | End damage proxy error | Aftershock damage increment error | Collapse agreement | OpenSees status / JS failed steps |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| regular-3 | calibration | -6.7% | 48.9% | 177.0% | 20.5% | -0.001 pp | 0.000 pp | 0.000 pp | Yes | complete / 0 |
| regular-5 | calibration | -19.5% | -6.9% | 7.8% | 10.4% | -0.003 pp | -1.142 pp | 0.000 pp | Yes | complete / 0 |
| regular-8 | held-out | -27.4% | 78.5% | 38.6% | 31.2% | 0.007 pp | 4.697 pp | 0.000 pp | Yes | complete / 0 |
| soft-5 | held-out | -2.1% | 1.2% | -43.0% | 13.6% | -0.003 pp | -80.733 pp | -8.162 pp | Yes | complete / 0 |
| torsion-5 | held-out | -2.3% | 7.4% | -15.7% | 14.6% | 0.159 pp | -83.779 pp | -11.207 pp | Yes | complete / 0 |

Relative errors are signed (AfterShock − OpenSees) / |OpenSees|. NRMSE is divided by the OpenSees X-displacement range over the shared trace. Residual error is the difference between maximum interstory drift magnitudes at the last step. It is omitted when either solution fails or reaches the collapse threshold. Residuals after eight seconds can still include vibration.

Damage errors use a shared cumulative proxy. For each story it sums peak drift above 0.75% normalized by 7.25%, plus cumulative drift excursions beyond 0.75% divided by 25%, capped at one. The table compares the worst story in each model. This proxy is not the JS material state, fiber damage, a validated loss model, or an observed building outcome. End error uses the common observation window. Aftershock increment is measured from the quiet-gap endpoint.

Collapse agreement refers only to a shared 8% interstory drift cutoff. Numerical nonconvergence is reported separately and does not imply physical collapse. A match on these cases does not estimate general collapse classification accuracy.

The cutoff was reached by AfterShock in 0 cases and by OpenSees in 0 cases. The comparison provides no sensitivity estimate for reference collapse.

Raw metrics: [comparison CSV](comparison.csv), [per-story CSV](per-story.csv). Plots: [Roof response](roof-response.png), [Residual drift](residual-drift.png).
