import { writeFileSync } from "node:fs";
import { CASES, canonicalFrame } from "../engine/models.js";
import { buildSequence, runSequence, syntheticMotion } from "../engine/sequences.js";

export const settings = { dt: 0.02, gap: 3, settle: 8, angle: Math.PI / 6, snapshots: false, driftHistory: true };

export const inputs = CASES.map(spec => {
  const motion = syntheticMotion({ key: "northridge_1994", duration: 8, pga: spec.pga, dt: settings.dt });
  const sequence = buildSequence(motion, null, { ratio: 0.65 });
  return { spec, sequence };
});

if (process.argv[2] === "--write") {
  const rows = inputs.map(({ spec, sequence }) => {
    const run = runSequence(canonicalFrame(spec.count, spec.variant), sequence, settings);
    return { ...spec, dt: settings.dt, angle: settings.angle, ag: run.trace.map(row => row[4]),
      mainEnd: run.events[1].start, source: sequence[0].motion.name };
  });
  writeFileSync(new URL("./motions.json", import.meta.url), JSON.stringify(rows));
}
