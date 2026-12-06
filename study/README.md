# Classroom study

Serve the project and open `/?study=1`. The study is voluntary. For a course deployment, review the consent text and recruitment plan with the instructor. Follow the school’s procedures for participants who are minors. Keep individual exports private and report class-level aggregates.

Each participant sees six fictional cases, two in each display condition. A displays one deterministic sequence without its damage overlay or stage comparison. B adds that damage and timeline information. C adds ghost outcomes and numerical uncertainty. Case assignments rotate across participants, and the order is shuffled. The same nominal sequence determines the scoring key in all three conditions.

The nominal model labels lower concern when it ends below Moderate damage with less than 0.5% maximum residual story drift and has no failed numerical steps. The floor key is the floor with the highest combined simulated peak drift, residual drift and damage score. The frozen canonical cases use the fitted stiffness and yield multipliers in the OpenSees report, with scenario intensities chosen to give each condition one lower-concern and one flagged case. Both keys refer only to the simulation.

Participants can export JSON or CSV and delete the browser copy. Exports hold an anonymous study identifier, case choices, confidence, elapsed time, model labels, and the paraphrased SUS responses or score. No results are uploaded. To run the exploratory analysis, pass the export paths:

```bash
python study/analysis.py export-a.json export-b.csv
```

Analyze the completed sample against the course research question, with intervals and stated limitations. The paired sign-flip tests are exploratory. SUS wording was paraphrased and should not be compared directly with published norms. Any meaningful test of model-valid real-world judgment would require a different validation design.
