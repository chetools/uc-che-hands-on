import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createActuator,
  stepActuator,
  STEM_SLEW_PCT_PER_S,
} from "../src/solver/actuator.ts";

/** Step demand from `from` to `to`, return stem trace at dt resolution. */
function stepTrace(from: number, to: number, seconds: number, dt = 0.005) {
  const a = createActuator(from);
  const trace: { t: number; stem: number }[] = [{ t: 0, stem: a.stemPct }];
  for (let t = dt; t <= seconds + 1e-12; t += dt) {
    stepActuator(a, to, dt);
    trace.push({ t, stem: a.stemPct });
  }
  return trace;
}

function timeToFraction(trace: { t: number; stem: number }[], from: number, to: number, frac: number) {
  const target = from + frac * (to - from);
  const hit = trace.find((p) => (to > from ? p.stem >= target : p.stem <= target));
  assert.ok(hit, `never reached ${frac} of the move`);
  return hit.t;
}

test("INV-03: 45->65% step matches the reference S-curve feel (10/50/90%)", () => {
  const trace = stepTrace(45, 65, 8);
  // Reference behaviour measured 2026-12-30: ~0.61 / 1.47 / 2.93 s.
  assert.ok(Math.abs(timeToFraction(trace, 45, 65, 0.1) - 0.61) < 0.05);
  assert.ok(Math.abs(timeToFraction(trace, 45, 65, 0.5) - 1.47) < 0.05);
  assert.ok(Math.abs(timeToFraction(trace, 45, 65, 0.9) - 2.93) < 0.08);
});

test("INV-03: smooth, monotonic, bounded, full authority at the endpoints", () => {
  for (const [from, to] of [[0, 100], [100, 0], [45, 65], [65, 45]] as const) {
    const trace = stepTrace(from, to, 20);
    for (let i = 1; i < trace.length; i++) {
      const d = trace[i].stem - trace[i - 1].stem;
      assert.ok(to > from ? d >= -1e-12 : d <= 1e-12, "monotonic");
      assert.ok(trace[i].stem >= 0 && trace[i].stem <= 100, "bounded");
    }
    assert.ok(Math.abs(trace.at(-1)!.stem - to) < 0.01, "reaches demand");
  }
});

test("INV-03: stem slew never exceeds 10 %/s, even on a full-range slam", () => {
  const dt = 0.005;
  const trace = stepTrace(0, 100, 15, dt);
  for (let i = 1; i < trace.length; i++) {
    const rate = Math.abs(trace[i].stem - trace[i - 1].stem) / dt;
    assert.ok(rate <= STEM_SLEW_PCT_PER_S + 1e-9, `rate ${rate} %/s`);
  }
});

test("INV-03: rapid min/max drag sweep stays finite and inside 0-100%", () => {
  const a = createActuator(50);
  let demand = 0;
  for (let i = 0; i < 20000; i++) {
    if (i % 37 === 0) demand = demand === 0 ? 100 : 0; // slam back and forth
    stepActuator(a, demand, 1 / 240);
    assert.ok(Number.isFinite(a.stemPct));
    assert.ok(a.stemPct >= 0 && a.stemPct <= 100);
    assert.ok(a.lagPct.every(Number.isFinite));
  }
});

test("INV-03: response is dt-independent (exact stage integration)", () => {
  const fine = stepTrace(45, 85, 6, 0.001).at(-1)!.stem;
  const coarse = stepTrace(45, 85, 6, 0.05).at(-1)!.stem;
  assert.ok(Math.abs(fine - coarse) < 0.05, `${fine} vs ${coarse}`);
});

test("solver fails loud on non-finite input instead of propagating NaN", () => {
  const a = createActuator(50);
  assert.throws(() => stepActuator(a, Number.NaN, 0.05), RangeError);
  assert.throws(() => stepActuator(a, 60, -0.05), RangeError);
  assert.throws(() => createActuator(Number.POSITIVE_INFINITY), RangeError);
});

test("fresh actuator is at steady state (no startup transient)", () => {
  const a = createActuator(63);
  stepActuator(a, 63, 1);
  assert.equal(a.stemPct, 63);
  assert.equal(a.rateSaturated, false);
});
