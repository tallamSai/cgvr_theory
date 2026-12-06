import test from "node:test";
import assert from "node:assert/strict";
import { DiaphragmEngine } from "../engine/diaphragm.js";
import { canonicalFrame } from "../engine/models.js";
import { buildSequence, runSequence, sampleEnsembleCase, syntheticMotion } from "../engine/sequences.js";

test("a symmetric plan responds without torsion and eccentric columns introduce rotation", () => {
  const responses = ["regular", "torsion"].map(variant => {
    const engine = new DiaphragmEngine(canonicalFrame(3, variant));
    for (let i = 0; i < 150; i++) engine.step(0.01, 0, Math.sin(0.05 * i) * 2);
    assert.equal(engine.nonconverged, 0);
    return Math.abs(engine.u.at(-1));
  });
  assert.ok(responses[0] < 1e-12);
  assert.ok(responses[1] > 1e-5);
});

test("saved damage and dynamic state resume bit-for-bit", () => {
  const model = canonicalFrame(3, "soft");
  const a = new DiaphragmEngine(model), b = new DiaphragmEngine(model);
  for (let i = 0; i < 350; i++) a.step(0.01, 8 * Math.sin(i / 11), 0.6);
  assert.ok(a.getDamageState().energy > 0);
  b.setDamageState(a.getDamageState());
  for (let i = 0; i < 250; i++) {
    a.step(0.01, 3 * Math.sin(i / 8), 0);
    b.step(0.01, 3 * Math.sin(i / 8), 0);
  }
  assert.deepEqual(a.getDamageState(), b.getDamageState());
});

test("same seed and settings reproduce a full sequence; damage and dissipation persist", () => {
  const model = canonicalFrame(3, "soft");
  const synthetic = { key: "northridge_1994", pga: 0.9, duration: 5 };
  const motion = syntheticMotion(synthetic);
  const options = { synthetic, count: 2, gap: 0.4, settle: 0.8 };
  const run = seed => {
    const { varied, sequence } = sampleEnsembleCase(model, [motion], seed, options);
    return runSequence(varied, sequence, options);
  };
  const a = run(123);
  assert.deepEqual(a, run(123));
  assert.notDeepEqual(a.state.u, run(124).state.u);
  assert.equal(a.events.length, 3);
  assert.ok(a.state.energy >= a.firstState.energy);
  assert.ok(a.state.memberDamage.flat().some(damage => damage > 0));
  assert.ok(a.state.memberDamage.every((floor, i) => floor.every((damage, j) => damage >= a.firstState.memberDamage[i][j])));
});

test("zero motion does not generate drift, damage or artificial energy", () => {
  const motion = syntheticMotion({ pga: 0, duration: 1 });
  const result = runSequence(canonicalFrame(3), buildSequence(motion));
  assert.equal(result.state.energy, 0);
  assert.equal(result.state.peakRoof, 0);
  assert.equal(result.bin, 0);
});

test("a run halted by the collapse threshold never reports a settled residual or re-entry", () => {
  const motion = syntheticMotion({ pga: 0.5, duration: 2 });
  const result = runSequence(canonicalFrame(3), buildSequence(motion), {
    engineOptions: { collapseDrift: 1e-6 },
  });
  assert.equal(result.state.collapsed, true);
  assert.equal(result.damageState, "Complete");
  assert.equal(result.maxResidual, null);
  assert.equal(result.reentryHeuristic, false);
});
