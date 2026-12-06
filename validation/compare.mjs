import { readFileSync, writeFileSync } from "node:fs";
import { canonicalFrame } from "../engine/models.js";
import { DiaphragmEngine } from "../engine/diaphragm.js";
import { runSequence } from "../engine/sequences.js";
import { inputs, settings } from "./motions.mjs";

const read = name => JSON.parse(readFileSync(new URL("./" + name, import.meta.url), "utf8"));
const write = (name, text) => writeFileSync(new URL("./" + name, import.meta.url), text);
const references = new Map(read("reference.json").map(row => [row.id, row]));
const archivedMotions = new Map(read("motions.json").map(row => [row.id, row]));
const relative = (actual, reference) => Math.abs(reference) > 1e-10 ? (actual - reference) / Math.abs(reference) : null;
const peakRoof = trace => Math.max(...trace.map(row => Math.hypot(row[1], row[2])));
const peakShear = trace => Math.max(...trace.map(row => row[4]));
const peakStory = trace => trace[0][5].map((_, i) => Math.max(...trace.map(row => row[5][i])));
const common = ({ trace }) => trace.map(([t, x, y, shear, , theta, drift]) => [t, x, y, -theta, shear, drift]);

for (const { spec, sequence } of inputs) {
  const archived = archivedMotions.get(spec.id);
  const run = runSequence(canonicalFrame(spec.count, spec.variant), sequence, settings);
  if (archived?.dt !== settings.dt || archived.angle !== settings.angle
    || archived.ag.length !== run.trace.length || run.trace.some((row, i) => row[4] !== archived.ag[i])) {
    throw new Error("Ground-motion inputs changed for " + spec.id + ". Re-run export_to_json.py.");
  }
}

function evaluate(input, calibration) {
  const { spec, sequence } = input;
  const model = canonicalFrame(spec.count, spec.variant, calibration);
  const run = runSequence(model, sequence, settings);
  const period = new DiaphragmEngine(model).fundamentalPeriod();
  return { spec, run, period, trace: common(run), reference: references.get(spec.id) };
}

function score(rows) {
  return rows.reduce((sum, item) => {
    const period = relative(item.period, item.reference.period);
    const roof = relative(peakRoof(item.trace), peakRoof(item.reference.trace));
    return sum + period ** 2 + 0.45 * roof ** 2;
  }, 0);
}

// The held-out IDs never enter this objective.
const training = inputs.filter(({ spec }) => spec.group === "calibration");
let best = { score: Infinity };
for (const stiffness of [0.3, 0.42, 0.56, 0.68, 0.8, 0.94, 1.1]) {
  for (const yieldScale of [0.44, 0.62, 0.8, 1, 1.2, 1.4]) {
    const calibration = { stiffness, yield: yieldScale };
    const error = score(training.map(input => evaluate(input, calibration)));
    if (error < best.score) best = { score: error, calibration };
  }
}

// A common cumulative drift-based proxy allows a comparison across different
// material states. A 0.75% excursion gate avoids counting elastic cycles.
function cumulative(trace, end) {
  const count = trace[0][5].length;
  let peak = Array(count).fill(0), excursion = Array(count).fill(0), last = trace[0][5];
  for (const row of trace) {
    if (row[0] > end + 1e-6) break;
    row[5].forEach((drift, i) => {
      excursion[i] += Math.abs(Math.max(0, drift - 0.0075) - Math.max(0, last[i] - 0.0075));
      peak[i] = Math.max(peak[i], drift);
    });
    last = row[5];
  }
  return Math.max(...peak.map((drift, i) => Math.min(1, Math.max(0, drift - 0.0075) / 0.0725 + excursion[i] / 0.25)));
}

function nrmse(a, b) {
  const length = Math.min(a.length, b.length);
  const roof = b.slice(0, length).map(row => row[1]);
  const range = Math.max(...roof) - Math.min(...roof);
  if (range <= 1e-10) return null;
  const squared = roof.reduce((sum, value, i) => sum + (a[i][1] - value) ** 2, 0);
  return Math.sqrt(squared / length) / range;
}

const rows = inputs.map(input => {
  const { spec, run, period, trace, reference } = evaluate(input, best.calibration);
  const ref = reference.trace;
  const state = run.state;
  const complete = reference.status === "complete" && !state.collapsed && !state.nonconverged;
  const js = state.collapsed ? trace.filter(row => row[0] <= state.events.collapse + 1e-7) : trace;
  const residual = complete ? trace.at(-1)[5] : null;
  const residualRef = complete ? ref.at(-1)[5] : null;
  const maxResidual = residual ? Math.max(...residual) : null;
  const maxResidualRef = residualRef ? Math.max(...residualRef) : null;
  const peakByStory = peakStory(js), peakRef = peakStory(ref);
  const mainTime = reference.mainEnd;
  const lastTime = Math.min(js.at(-1)[0], ref.at(-1)[0]);
  const mainDamage = cumulative(js, mainTime), mainDamageRef = cumulative(ref, mainTime);
  const damage = cumulative(js, lastTime), damageRef = cumulative(ref, lastTime);
  return {
    id: spec.id, group: spec.group, pga: spec.pga, period, periodRef: reference.period,
    periodError: relative(period, reference.period), roof: peakRoof(js), roofRef: peakRoof(ref), roofError: relative(peakRoof(js), peakRoof(ref)),
    baseShear: peakShear(js), baseShearRef: peakShear(ref), baseShearError: relative(peakShear(js), peakShear(ref)),
    peakByStory, peakStoryRef: peakRef, peakStoryErrors: peakByStory.map((value, i) => relative(value, peakRef[i])),
    residual, residualRef, maxResidual, maxResidualRef,
    residualError: complete ? maxResidual - maxResidualRef : null,
    displacementNRMSE: nrmse(js, ref), collapsed: state.collapsed, collapsedRef: reference.collapse,
    collapseAgreement: reference.status === "nonconverged" || state.nonconverged ? null : state.collapsed === reference.collapse,
    referenceStatus: reference.status, jsNonconvergedSteps: state.nonconverged,
    damage, damageRef, damageError: damage - damageRef, mainDamage, mainDamageRef,
    sequenceDamageDeltaError: lastTime > mainTime ? (damage - mainDamage) - (damageRef - mainDamageRef) : null,
    commonEnd: lastTime, trace: js.map(row => row.slice(0, 5)), referenceTrace: ref.map(row => row.slice(0, 5)),
  };
});
write("comparison.json", JSON.stringify({ ...best, rows }));

const header = ["id", "group", "pga", "period", "periodRef", "periodError", "roof", "roofRef", "roofError",
  "baseShear", "baseShearRef", "baseShearError", "displacementNRMSE", "maxResidual", "maxResidualRef", "residualError",
  "damage", "damageRef", "damageError", "mainDamage", "mainDamageRef", "sequenceDamageDeltaError", "collapsed",
  "collapsedRef", "collapseAgreement", "referenceStatus", "jsNonconvergedSteps", "commonEnd"];
write("comparison.csv", [header.join(","), ...rows.map(row => header.map(key => row[key] ?? "").join(","))].join("\n") + "\n");
write("per-story.csv", ["case,floor,peakDrift,referencePeakDrift,relativeError,residualDrift,referenceResidualDrift",
  ...rows.flatMap(row => row.peakByStory.map((value, i) => [row.id, i + 1, value,
    row.peakStoryRef[i], row.peakStoryErrors[i], row.residual?.[i], row.residualRef?.[i]].join(",")))].join("\n") + "\n");

const pp = value => value == null ? "—" : (100 * value).toFixed(3) + " pp";
const pct = value => value == null ? "—" : (100 * value).toFixed(1) + "%";
const lines = rows.map(row => "| " + [row.id, row.group, pct(row.periodError), pct(row.roofError), pct(row.baseShearError),
  pct(row.displacementNRMSE), pp(row.residualError), pp(row.damageError), pp(row.sequenceDamageDeltaError),
  row.collapseAgreement == null ? "Unavailable" : row.collapseAgreement ? "Yes" : "No",
  row.referenceStatus + " / " + row.jsNonconvergedSteps].join(" | ") + " |");
write("REPORT.md", [
  "# Preliminary OpenSees comparison", "",
  "This is a course-project comparison between two numerical models. It supplies no basis for building access, retrofit, permits or structural design.", "",
  "Five fixed-base RC frames use four columns and four perimeter beams per floor. OpenSees uses Concrete02 and Steel02 fibers, force-based elements, gravity loading, rigid diaphragms and P-Δ columns. AfterShock condenses each floor to three degrees of freedom with distributed story springs. These models can disagree for substantive reasons.", "",
  "Both tools use the same synthetic, record-inspired acceleration arrays at 0.02 s, followed by a 0.65-amplitude copy. Motions were generated for this comparison and are not real records. The sequence includes a three-second quiet gap and an eight-second final settling window.", "",
  "Grid calibration minimized squared relative period and peak roof-displacement errors on the regular 3- and 5-story frames only. Chosen stiffness multiplier " + best.calibration.stiffness + " and yield multiplier " + best.calibration.yield + ". The remaining cases were held out.", "",
  "| Case | Split | Period error | Peak roof error | Base shear error | Roof X NRMSE | Residual drift error | End damage proxy error | Aftershock damage increment error | Collapse agreement | OpenSees status / JS failed steps |",
  "|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|",
  ...lines, "",
  "Relative errors are signed (AfterShock − OpenSees) / |OpenSees|. NRMSE is divided by the OpenSees X-displacement range over the shared trace. Residual error is the difference between maximum interstory drift magnitudes at the last step. It is omitted when either solution fails or reaches the collapse threshold. Residuals after eight seconds can still include vibration.", "",
  "Damage errors use a shared cumulative proxy. For each story it sums peak drift above 0.75% normalized by 7.25%, plus cumulative drift excursions beyond 0.75% divided by 25%, capped at one. The table compares the worst story in each model. This proxy is not the JS material state, fiber damage, a validated loss model, or an observed building outcome. End error uses the common observation window. Aftershock increment is measured from the quiet-gap endpoint.", "",
  "Collapse agreement refers only to a shared 8% interstory drift cutoff. Numerical nonconvergence is reported separately and does not imply physical collapse. A match on these cases does not estimate general collapse classification accuracy.", "",
  "The cutoff was reached by AfterShock in " + rows.filter(row => row.collapsed).length
    + " cases and by OpenSees in " + rows.filter(row => row.collapsedRef).length
    + " cases. The comparison provides no sensitivity estimate for reference collapse.", "",
  "Raw metrics: [comparison CSV](comparison.csv), [per-story CSV](per-story.csv). Plots: [Roof response](roof-response.png), [Residual drift](residual-drift.png).",
].join("\n") + "\n");
console.log(best, rows.map(({ id, periodError, roofError, referenceStatus }) => ({ id, periodError, roofError, referenceStatus })));
