/**
 * Pedagogy physics gate (r6 Priority #0): the Unit 4 PID opponent must
 * genuinely reject feed disturbances (return to band, never trip), the
 * preview MPC must still beat it on every seed, naive constant demand
 * must be far worse, and live trace labels must never swap order.
 * Full 120 s horizon, seeds 1/2/3/7, real solver only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createUnit, stepUnit, type UnitState } from "../src/solver/units.ts";
import { CSTR_PID_CONFIG } from "../src/solver/controllers.ts";
import { sortTraceLabels } from "../src/ui/traceLabels.ts";

const SEEDS = [1, 2, 3, 7];
// Feed steps land near 5/50/85 s (seed 1 exact; others jittered +-1/+-4 s)
// and SP steps 360->364 K at 55 s. Return = first time at/after the
// event the PV is back in band and stays in band for 3 s.
const EVENTS = [5, 50, 55, 85];

function runFull(seed: number, mode: string): { s: UnitState; hist: { t: number; pv: number; sp: number }[] } {
  const s = createUnit(4, seed, mode);
  const hist: { t: number; pv: number; sp: number }[] = [];
  while (!s.finished && !s.tripped) {
    stepUnit(s, 50, 0.05);
    hist.push({ t: s.tS, pv: s.pv, sp: s.sp });
  }
  return { s, hist };
}

function returnAfter(hist: { t: number; pv: number; sp: number }[], eventT: number): number {
  for (let j = 0; j + 60 < hist.length; j++) {
    if (hist[j].t < eventT) continue;
    if (hist.slice(j, j + 60).every((p) => Math.abs(p.pv - p.sp) <= 3)) {
      return hist[j].t - eventT;
    }
  }
  return Number.POSITIVE_INFINITY;
}

test("pedagogy gate: PID tuning is the r6 retune (Kp 8, tau_I 16 s, Kd 4)", () => {
  assert.equal(CSTR_PID_CONFIG.kp, 8);
  assert.equal(CSTR_PID_CONFIG.ki, 0.5);
  assert.equal(CSTR_PID_CONFIG.kd, 4);
  assert.equal(CSTR_PID_CONFIG.kp / CSTR_PID_CONFIG.ki, 16, "tau_I = Kp/Ki = 16 s");
});

test("pedagogy gate: PID rejects disturbances, 0 trips, MPC > PID, naive far worse (seeds 1/2/3/7)", () => {
  for (const seed of SEEDS) {
    const pid = runFull(seed, "pid");
    const mpc = runFull(seed, "mpc");
    const naive = runFull(seed, "manual"); // constant 50% demand
    assert.equal(pid.s.tripped, false, `seed ${seed}: PID must not trip`);
    assert.equal(pid.s.finished, true, `seed ${seed}: PID completes 120 s`);
    assert.ok(pid.s.score >= 1100, `seed ${seed}: PID score ${pid.s.score} >= 1100`);
    for (const ev of EVENTS) {
      const ret = returnAfter(pid.hist, ev);
      assert.ok(ret <= 18, `seed ${seed} event ${ev}s: PID back in band within 18 s (got ${ret.toFixed(1)} s)`);
    }
    const outS = pid.hist.filter((p) => Math.abs(p.pv - p.sp) > 3).length * 0.05;
    assert.ok(outS <= 8, `seed ${seed}: PID out-of-band ${outS.toFixed(1)} s <= 8 s`);
    assert.equal(mpc.s.tripped, false, `seed ${seed}: MPC must not trip`);
    assert.ok(mpc.s.score > pid.s.score,
      `seed ${seed}: MPC ${mpc.s.score} > PID ${pid.s.score} (preview still wins)`);
    assert.ok(naive.s.score < pid.s.score - 500,
      `seed ${seed}: naive constant ${naive.s.score} far worse than PID ${pid.s.score}`);
  }
});

test("pedagogy gate: trace labels sorted strictly by live y, >=14 px apart, never swapped", () => {
  // Crossing traces: input order deliberately scrambled vs y order.
  const placed = sortTraceLabels(
    [{ id: "mpc", y: 100 }, { id: "you", y: 104 }, { id: "pid", y: 98 }],
    36, 300, 14,
  );
  assert.deepEqual(placed.map((p) => p.id), ["pid", "mpc", "you"],
    "label order follows live y, not input/identity order");
  for (let i = 1; i < placed.length; i++) {
    assert.ok(placed[i].labelY - placed[i - 1].labelY >= 14,
      `separation ${placed[i].labelY - placed[i - 1].labelY} >= 14 px`);
    assert.ok(placed[i].labelY > placed[i - 1].labelY, "strictly increasing label y");
  }
  // Identical y (traces coincident): deterministic tie-break, still separated.
  const tied = sortTraceLabels(
    [{ id: "you", y: 150 }, { id: "pid", y: 150 }, { id: "mpc", y: 150 }],
    36, 300, 14,
  );
  for (let i = 1; i < tied.length; i++) {
    assert.ok(tied[i].labelY - tied[i - 1].labelY >= 14);
  }
  // Stack at the bottom bound is pulled up inside, order preserved.
  const bottom = sortTraceLabels(
    [{ id: "you", y: 298 }, { id: "pid", y: 300 }, { id: "mpc", y: 296 }],
    36, 300, 14,
  );
  assert.deepEqual(bottom.map((p) => p.id), ["mpc", "you", "pid"]);
  assert.ok(bottom[bottom.length - 1].labelY <= 300, "inside bottom bound");
  for (let i = 1; i < bottom.length; i++) {
    assert.ok(bottom[i].labelY - bottom[i - 1].labelY >= 14);
  }
  // Displaced flag: separation moved at least the outer labels >4 px.
  assert.ok(placed.some((p) => p.displaced), "leader tick needed when displaced");
  const spread = sortTraceLabels([{ id: "you", y: 100 }, { id: "pid", y: 140 }], 36, 300, 14);
  assert.ok(spread.every((p) => !p.displaced), "well-spread labels undisplaced");
});

test("pedagogy gate: no moving SP cursor label; unified sorted label pass in app", () => {
  const app = readFileSync(new URL("../src/ui/app.ts", import.meta.url), "utf8");
  assert.ok(!app.includes('haloText("SP"'), "moving SP cursor label removed");
  assert.ok(app.includes("sortTraceLabels("), "labels placed via sortTraceLabels");
  assert.ok(app.includes("padT + 12, padT + plotH - 4, 14"), ">=14 px separation at call site");
  assert.ok(app.includes("pl.displaced"), "leader tick when displaced");
  // Drawer gains text synced verbatim with the solver tuning.
  assert.ok(app.includes("Kp 8 %/K, Ki 0.5 %/(K·s) (τI = Kp/Ki = 16 s), Kd 4 %/(K/s)"),
    "drawer PID gains match CSTR_PID_CONFIG");
});
