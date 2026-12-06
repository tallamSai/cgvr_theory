import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mulberry32, parseSeed } from "../engine/random.js";
import { integrateDirection } from "../engine/legacy.js";
import { GRAVITY, motionAt, parseRecord } from "../engine/records.js";

test("Mulberry32 yields a repeatable sequence, including seed zero", () => {
  const first = mulberry32(0);
  const second = mulberry32(0);
  assert.equal(first(), 0.26642920868471265);
  second();
  for (let index = 0; index < 1000; index++) assert.equal(first(), second());
  assert.equal(parseSeed("0"), 0);
  assert.equal(parseSeed(null), 1);
  assert.equal(parseSeed("-1"), 1);
});

test("undamped Newmark preserves oscillator energy at small and large time steps", () => {
  for (const dt of [0.004, 0.3]) {
    const u = [0.1], v = [0], a = [-10];
    for (let index = 0; index < 700; index++) integrateDirection(u, v, a, [1], [0], [100], 0, dt);
    assert.ok(Math.abs(0.5 * v[0] ** 2 + 50 * u[0] ** 2 - 0.5) < 1e-10);
  }
});

test("AT2 and two-column CSV fixtures describe the same SI samples", () => {
  const fixture = ext => readFileSync(new URL("./fixtures/synthetic-pulse." + ext, import.meta.url), "utf8");
  const at2 = parseRecord(fixture("at2"));
  const csv = parseRecord(fixture("csv"));
  assert.deepEqual(at2.acceleration, csv.acceleration);
  assert.equal(at2.dt, 0.02);
  assert.equal(csv.pga, 0.1 * GRAVITY);
  assert.ok(Math.abs(motionAt(csv, 0.03) - csv.pga / 2) < 1e-12);
  assert.throws(() => parseRecord(fixture("at2").replace("NPTS= 5", "NPTS= 6")), /sample count/);
});

test("one-column CSV converts explicit units, and baseline correction removes a linear trend", () => {
  const result = parseRecord("a\n2\n4\n6", { dt: 0.05, units: "cm/s2", correct: true });
  assert.ok(result.pga < 1e-14);
  assert.throws(() => parseRecord("0,2\n1,4\n3,6"), /uniformly/);
  assert.throws(() => parseRecord("0,2\n1,\n"), /missing/);
  assert.throws(() => parseRecord("1\n2"), /positive/);
});
