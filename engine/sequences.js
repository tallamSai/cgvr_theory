import { DiaphragmEngine } from "./diaphragm.js";
import { mulberry32 } from "./random.js";
import { GRAVITY, motionAt, recordPeak } from "./records.js";
import { EARTHQUAKE_RECORDS, sampleRecordWave } from "./synthetic.js";

export const DAMAGE_STATES = ["None", "Slight", "Moderate", "Extensive", "Complete"];
export const damageBin = (damage, collapsed) => collapsed ? 4 : damage >= 0.65 ? 3
  : damage >= 0.3 ? 2 : damage > 0 ? 1 : 0;

export function syntheticMotion({ key = "synthetic", dt = 0.02, pga = 0.38, duration = 12, phase = 0, period } = {}) {
  const descriptor = EARTHQUAKE_RECORDS[key] ?? EARTHQUAKE_RECORDS.synthetic;
  const frequency = 2 * Math.PI / (period ?? descriptor.defaultT);
  const size = Math.max(2, Math.round(duration / dt) + 1);
  const acceleration = Float64Array.from({ length: size }, (_, i) => {
    const time = i * dt;
    const taper = Math.min(1, time / 0.4, (size - 1 - i) * dt / 0.4);
    return taper * sampleRecordWave(descriptor.style, Math.max(0, time + phase), frequency, duration, 1).x;
  });
  const peak = recordPeak(acceleration);
  if (peak > 0) for (let i = 0; i < size; i++) acceleration[i] *= pga * GRAVITY / peak;
  return { name: descriptor.name, type: "synthetic", dt, acceleration, pga: recordPeak(acceleration) };
}

export function runSequence(model, sequence, {
  dt = 0.02, gap = 3, settle = 5, mainScale = 1, angle = 0, snapshots = true,
  snapshotStride = 4, history = true, driftHistory = false, reducedSnapshots = false, engineOptions,
} = {}) {
  const engine = new DiaphragmEngine(model, engineOptions);
  const factorX = Math.cos(angle), factorY = Math.sin(angle);
  const samples = [], trace = [], events = [];
  const count = engine.count;
  let firstState;
  let step = 0;
  const sample = ag => {
    if (history) {
      const row = [step * dt, engine.u.at(-3), engine.u.at(-2), engine.baseShear, ag, engine.u.at(-1)];
      if (driftHistory) row.push(Array.from(engine.currentDrift));
      trace.push(row);
    }
    if (!snapshots || (step % snapshotStride !== 0 && step !== 0)) return;
    samples.push({
      time: step * dt, u: Array.from(engine.u), ag,
      damage: reducedSnapshots ? undefined : engine.mem.map(story => story.map(pair => Math.max(pair[0].damage, pair[1].damage))),
    });
  };
  const stepWith = ag => {
    engine.step(dt, ag * factorX, ag * factorY);
    step++;
    sample(ag);
  };
  const pause = duration => {
    const steps = Math.round(duration / dt);
    for (let i = 0; i < steps; i++) stepWith(0);
  };
  sample(0);
  for (let i = 0; i < sequence.length; i++) {
    const { motion, scale = 1, delay = 0 } = sequence[i];
    const start = step * dt;
    const duration = (motion.acceleration.length - 1) * motion.dt + delay;
    const length = Math.ceil(duration / dt - 1e-9);
    const label = i === 0 ? "Mainshock" : "Aftershock " + i;
    for (let index = 1; index <= length; index++) stepWith(motionAt(motion, index * dt - delay) * mainScale * scale);
    events.push({ label, start, end: step * dt, motion: motion.name, pga: motion.pga * mainScale * scale / GRAVITY });
    if (i + 1 < sequence.length) pause(gap);
    if (i === 0) firstState = engine.getDamageState();
  }
  pause(settle);
  if (snapshots && step % snapshotStride !== 0) {
    samples.push({ time: step * dt, u: Array.from(engine.u), ag: 0,
      damage: reducedSnapshots ? undefined : engine.mem.map(story => story.map(pair => Math.max(pair[0].damage, pair[1].damage))) });
  }
  const state = engine.getDamageState();
  const perStoryDamage = state.memberDamage.map(values => Math.max(0, ...values));
  const maxDamage = Math.max(...perStoryDamage);
  const maxResidual = state.collapsed || state.nonconverged ? null : Math.max(...state.residualDrift);
  const bin = damageBin(maxDamage, state.collapsed);
  const score = state.peakDrift.map((drift, i) => drift / 0.08 + perStoryDamage[i] + state.residualDrift[i] / 0.02);
  const worstFloor = score.indexOf(Math.max(...score));
  return {
    count, state, firstState, samples, trace, events, bin, damageState: DAMAGE_STATES[bin],
    duration: step * dt, roofDrift: state.peakRoof / model.stories.reduce((height, story) => height + story.height, 0),
    worstFloor, perStoryDamage, maxResidual, reentryHeuristic: maxResidual != null && bin <= 1 && maxResidual < 0.005,
  };
}

export function buildSequence(main, aftershock, { count = 1, ratio = 0.65, copied = true, delay = 0 } = {}) {
  return [{ motion: main }, ...Array.from({ length: count }, () => ({
    motion: aftershock || main, scale: copied ? ratio : 1, delay,
  }))];
}

function percentile(values, fraction) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  const index = fraction * (sorted.length - 1);
  const lo = Math.floor(index);
  return sorted[lo] + (index - lo) * ((sorted[lo + 1] ?? sorted[lo]) - sorted[lo]);
}

const band = values => [0.16, 0.5, 0.84].map(fraction => percentile(values, fraction));
const jitter = (rng, span) => 1 + (rng() + rng() + rng() - 1.5) * span;
export const IDA_SCALES = [0.5, 0.75, 1, 1.35, 1.75];

export function sampleEnsembleCase(model, motions, seed, options) {
  const rng = mulberry32(seed);
  const concrete = jitter(rng, 0.20), steel = jitter(rng, 0.16);
  const mass = jitter(rng, 0.18), stiffness = jitter(rng, 0.25), damping = jitter(rng, 0.35);
  const varied = {
    ...model, damping: model.damping * damping,
    stories: model.stories.map(story => ({
      ...story, mass: story.mass * mass, inertia: story.inertia * mass,
      members: story.members.map(member => ({
        ...member, k: member.k.map(k => k * Math.sqrt(concrete) * stiffness),
        yield: member.yield.map(fy => fy * (0.7 * steel + 0.3 * Math.sqrt(concrete))),
      })),
    })),
  };
  let main = motions[Math.floor(rng() * motions.length)];
  if (main.type === "synthetic" && options.synthetic) {
    main = syntheticMotion({ ...options.synthetic, phase: (rng() - 0.5) * 0.65 });
  }
  if (main.pga > 0 && motions[0].pga > 0 && main.pga !== motions[0].pga) {
    const ratio = motions[0].pga / main.pga;
    main = { ...main, pga: motions[0].pga, acceleration: main.acceleration.map(value => value * ratio) };
  }
  return { varied, sequence: buildSequence(main, options.aftershock, options) };
}

export function summarizeEnsemble(runs, fragility) {
  const valid = runs.filter(run => !run.state.nonconverged);
  return {
    count: runs.length, invalid: runs.length - valid.length, fragility,
    collapse: valid.length ? valid.filter(run => run.state.collapsed).length / valid.length : null,
    states: DAMAGE_STATES.map((label, i) => [label, valid.length ? valid.filter(run => run.bin === i).length / valid.length : null]),
    roof: valid.length ? band(valid.map(run => run.roofDrift)) : [],
    stories: valid.length ? valid[0].state.peakDrift.map((_, story) => band(valid.map(run => run.state.peakDrift[story]))) : [],
    ghosts: runs.filter(run => !run.state.nonconverged && run.samples.length).map(run => run.samples),
  };
}
