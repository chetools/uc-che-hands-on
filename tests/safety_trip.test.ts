import { test } from "node:test";
import assert from "node:assert/strict";
import { createUnit, stepUnit, type UnitState } from "../src/solver/units.ts";

const run = (s: UnitState, demand: number): UnitState => {
  while (!s.finished) stepUnit(s, demand, 0.05);
  return s;
};

test("INV-04 U1: full inflow overflows — hard trip, PV not clamped, score penalised", () => {
  const s = run(createUnit(1, 1), 100);
  assert.equal(s.tripped, true);
  assert.equal(s.finished, true);
  assert.ok(s.pv >= 100, `PV ${s.pv} must show the overflow, not a clamp`);
  assert.match(s.tripReason ?? "", /overflow/i);
  const scoreAtTrip = s.score;
  stepUnit(s, 0, 1); // stepping a tripped run is a no-op
  assert.equal(s.score, scoreAtTrip);
});

test("INV-04 U1: zero inflow runs dry — hard trip at 0%", () => {
  const s = run(createUnit(1, 1), 0);
  assert.equal(s.tripped, true);
  assert.ok(s.pv <= 0, `PV ${s.pv}`);
  assert.match(s.tripReason ?? "", /dry/i);
});

test("INV-04 U2: full heater trips on high temperature", () => {
  const s = run(createUnit(2, 1), 100);
  assert.equal(s.tripped, true);
  assert.ok(s.pv >= 95, `PV ${s.pv}`);
  assert.match(s.tripReason ?? "", /high temperature/i);
  assert.ok(s.tS > 6.5, "trip cannot precede the transport delay");
});

test("INV-04 U3: zero coolant runs away; full coolant quenches", () => {
  const runaway = run(createUnit(3, 1), 0);
  assert.equal(runaway.tripped, true);
  assert.ok(runaway.pv >= 382, `PV ${runaway.pv}`);
  assert.match(runaway.tripReason ?? "", /runaway/i);

  const quench = run(createUnit(3, 1), 100);
  assert.equal(quench.tripped, true);
  assert.ok(quench.pv <= 338, `PV ${quench.pv}`);
  assert.match(quench.tripReason ?? "", /quench/i);
});

test("INV-04: trip is immediate at the crossing substep (no softening)", () => {
  const s = createUnit(1, 1);
  let prevPv = s.pv;
  while (!s.finished) {
    prevPv = s.pv;
    stepUnit(s, 100, 0.05);
  }
  assert.ok(prevPv < 100 && s.pv >= 100, `crossing ${prevPv} -> ${s.pv}`);
  // One substep of level rise at max inflow is < 0.16%: PV overshoot is
  // only the crossing substep, proving no clamp and no delay.
  assert.ok(s.pv < 100.2, `PV ${s.pv}`);
});

test("score is time-in-spec at 10 pts/s and only accrues in band", () => {
  const s = createUnit(1, 1);
  // Hold level at SP (demand = initial stem, outflow = inflow).
  for (let i = 0; i < 80; i++) stepUnit(s, 30, 0.05); // 4 s, before SP step at 5 s
  assert.ok(Math.abs(s.score - 40) < 1e-9, `score ${s.score}`);
  // Drive out of band: score must stop accruing.
  const before = s.score;
  for (let i = 0; i < 200; i++) stepUnit(s, 100, 0.05);
  assert.ok(s.score - before < 30, `accrued ${s.score - before} while leaving band`);
});

test("M2 U2: no low trip — heater off asymptotes to ambient, never trips low", () => {
  const s = createUnit(2, 1);
  assert.equal(s.tripLow, Number.NEGATIVE_INFINITY);
  while (!s.finished) stepUnit(s, 0, 0.05);
  assert.equal(s.tripped, false);
  assert.ok(s.pv < 40, `PV ${s.pv} falls toward ambient (disturbance may push below it), no low trip`);
});

test("trip penalty: -100 pts deducted once, floored at 0, timeInSpecS kept", () => {
  const s = createUnit(1, 1);
  for (let i = 0; i < 80; i++) stepUnit(s, 30, 0.05); // 4 s in band = 40 pts
  assert.ok(Math.abs(s.score - 40) < 1e-9 && Math.abs(s.timeInSpecS - 4) < 1e-9);
  while (!s.finished) stepUnit(s, 100, 0.05); // overflow trip
  assert.equal(s.tripped, true);
  const gross = s.timeInSpecS * 10;
  assert.ok(Math.abs(s.score - Math.max(0, gross - 100)) < 1e-9,
    `score ${s.score} vs gross ${gross} - 100 penalty`);
  assert.ok(s.timeInSpecS >= 4, "time-in-spec record survives the penalty");
});
