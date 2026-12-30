import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createUnit,
  stepUnit,
  cstrDerivs,
  cstrRateK,
  DESIGN,
  type UnitState,
} from "../src/solver/units.ts";

const runToEnd = (s: UnitState, demand: (s: UnitState) => number): UnitState => {
  while (!s.finished) stepUnit(s, demand(s), 0.05);
  return s;
};

/** Scripted plausible-human strategy: adjust every `reactS`, P on error. */
function human(unit: number, kp: number, reactS: number) {
  let dem = Number.NaN;
  return (s: UnitState): number => {
    if (Number.isNaN(dem)) dem = s.demandPct;
    if (Math.round(s.tS * 20) % Math.round(reactS * 20) === 0) {
      if (unit === 1) dem = 34 + kp * (s.sp - s.pv);
      else if (unit === 2) dem = (s.sp - 20) / 0.9 + kp * (s.sp - s.pv);
      else dem = 50 + kp * (s.pv - s.sp);
    }
    return dem;
  };
}

test("INV-02 U1: constant stem gives exact analytical level slope (mass balance)", () => {
  // Demand = initial stem 30% => stem constant; outflow base 0.9 %/s until 22 s.
  const s = createUnit(1, 1);
  for (let i = 0; i < 200; i++) stepUnit(s, 30, 0.05); // 10 s
  const expected = 45 + (3.0 * 0.3 - 0.9) * 10; // dh/dt = inflow - outflow = 0
  assert.ok(Math.abs(s.pv - expected) < 1e-9, `${s.pv} vs ${expected}`);
  assert.equal(s.stemPct, 30);
});

test("INV-02 U1: accumulation equals integral of (inflow - outflow)", () => {
  const s = createUnit(1, 3);
  let integral = 0;
  // Outflow schedule is internal; reconstruct from level balance per substep
  // using the recorded stem: level change must match stem-driven inflow
  // minus a piecewise-constant outflow in [0.6, 1.3] %/s.
  let prev = s.pv;
  while (!s.finished) {
    stepUnit(s, 34 + 4 * (s.sp - s.pv), 0.05);
    const inflow = 3.0 * (s.stemPct / 100);
    const impliedOutflow = inflow - (s.pv - prev) / 0.05;
    assert.ok(impliedOutflow > 0.55 && impliedOutflow < 1.35, `outflow ${impliedOutflow}`);
    integral += (s.pv - prev);
    prev = s.pv;
  }
  assert.ok(Math.abs(integral - (s.pv - 45)) < 1e-9);
});

test("INV-02 U2: plug-flow delay is exact — no PV response before 6.5 s", () => {
  const s = createUnit(2, 1);
  const pv0 = s.pv;
  for (let i = 0; i < Math.round(6.45 / 0.05); i++) stepUnit(s, 100, 0.05);
  assert.ok(Math.abs(s.pv - pv0) < 1e-9, `PV moved during dead time: ${s.pv}`);
  for (let i = 0; i < Math.round(1.5 / 0.05); i++) stepUnit(s, 100, 0.05);
  assert.ok(s.pv > pv0 + 0.05, `PV should respond after delay: ${s.pv}`);
});

test("INV-02 U2: steady state matches Tss = ambient + gain*stem/100 within 0.5%", () => {
  const s = createUnit(2, 1);
  // Hold stem at 44.44% (initial): PV must stay at 60 C until disturbance at 40 s.
  for (let i = 0; i < Math.round(39 / 0.05); i++) stepUnit(s, s.demandPct, 0.05);
  const tss = DESIGN.unit2.ambientC + DESIGN.unit2.gainC * (s.stemPct / 100);
  assert.ok(Math.abs(s.pv - tss) / tss < 0.005, `${s.pv} vs ${tss}`);
});

test("INV-02 U2: first-order lag step response matches analytical FOPDT shape", () => {
  // After the delay, with stem slammed to 100 the delayed input is a ramp
  // (actuator), so check the lag directly: long-run PV approaches
  // Tss(100%) = 110 C but trips at 95 first; instead hold 70% demand and
  // compare PV at t = delay + tau against the analytical response to the
  // (near-step) delayed stem, allowing actuator ramp slack.
  const s = createUnit(2, 1);
  const stem0 = s.stemPct;
  const tEnd = DESIGN.unit2.delayS + DESIGN.unit2.tauS;
  for (let i = 0; i < Math.round(tEnd / 0.05); i++) stepUnit(s, 70, 0.05);
  const tssNew = 20 + 90 * 0.7;
  const analytical = tssNew + (60 - tssNew) * Math.exp(-1); // one tau after delay
  assert.ok(stem0 > 44 && stem0 < 45);
  assert.ok(Math.abs(s.pv - analytical) < 1.5, `${s.pv} vs analytical ${analytical}`);
});

test("INV-02 CSTR: operating point is an exact steady state", () => {
  const c = DESIGN.cstr;
  const [dCa, dT] = cstrDerivs(c.operatingCaMolPerL, c.operatingTempK, c.operatingStemPct, 1);
  assert.ok(Math.abs(dCa) < 1e-12, `dCA/dt=${dCa}`);
  assert.ok(Math.abs(dT) < 1e-9, `dT/dt=${dT}`);
  assert.ok(Math.abs(cstrRateK(360) - 0.03) < 1e-12);
});

test("INV-02 CSTR: simulated steady state matches algebraic root-find within 0.5%", () => {
  // Algebraic steady state at stem=70%, feed=1: CA(T) from mass balance,
  // bisect energy balance residual.
  const c = DESIGN.cstr;
  const stem = 45; // upper (stable) steady state
  const residual = (T: number): number => {
    const k = cstrRateK(T);
    const ca = c.feedConcMolPerL / (1 + c.residenceTimeS * k);
    return cstrDerivs(ca, T, stem, 1)[1];
  };
  let lo = 365, hi = 395;
  assert.ok(residual(lo) > 0 && residual(hi) < 0, "bracket");
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (residual(mid) > 0) lo = mid; else hi = mid;
  }
  const tRoot = (lo + hi) / 2;
  // Integrate the ODEs (RK2, stem held) to steady state.
  let ca = c.operatingCaMolPerL, temp = c.operatingTempK;
  const h = 0.05;
  for (let i = 0; i < 20000; i++) {
    const [a1, b1] = cstrDerivs(ca, temp, stem, 1);
    const [a2, b2] = cstrDerivs(ca + 0.5 * h * a1, temp + 0.5 * h * b1, stem, 1);
    ca += h * a2; temp += h * b2;
  }
  assert.ok(Math.abs(temp - tRoot) / tRoot < 0.005, `sim ${temp} vs root ${tRoot}`);
});

test("CSTR operating point is open-loop unstable (positive eigenvalue)", () => {
  const c = DESIGN.cstr;
  const eps = 1e-6;
  const f = (ca: number, T: number) => cstrDerivs(ca, T, c.operatingStemPct, 1);
  const [a11, a21] = [
    (f(c.operatingCaMolPerL + eps, c.operatingTempK)[0] - f(c.operatingCaMolPerL - eps, c.operatingTempK)[0]) / (2 * eps),
    (f(c.operatingCaMolPerL + eps, c.operatingTempK)[1] - f(c.operatingCaMolPerL - eps, c.operatingTempK)[1]) / (2 * eps),
  ];
  const a12 = (f(c.operatingCaMolPerL, c.operatingTempK + eps)[0] - f(c.operatingCaMolPerL, c.operatingTempK - eps)[0]) / (2 * eps);
  const a22 = (f(c.operatingCaMolPerL, c.operatingTempK + eps)[1] - f(c.operatingCaMolPerL, c.operatingTempK - eps)[1]) / (2 * eps);
  const tr = a11 + a22, det = a11 * a22 - a12 * a21;
  const disc = (tr / 2) ** 2 - det;
  assert.ok(disc > 0, "real eigenvalues expected");
  const eigMax = tr / 2 + Math.sqrt(disc);
  assert.ok(eigMax > 0.01, `unstable eigenvalue ${eigMax} /s (e-fold ${(1 / eigMax).toFixed(0)} s)`);
});

test("seed reproducibility: same seed identical trace, different seed diverges", () => {
  const trace = (seed: number): number[] => {
    const s = createUnit(1, seed);
    const out: number[] = [];
    while (!s.finished) {
      stepUnit(s, 40, 0.05);
      if (Math.round(s.tS * 20) % 100 === 0) out.push(s.pv);
    }
    return out;
  };
  assert.deepEqual(trace(5), trace(5));
  assert.notDeepEqual(trace(5), trace(6));
});

test("caller dt does not change physics (fixed internal substeps)", () => {
  const a = createUnit(3, 2);
  const b = createUnit(3, 2);
  for (let i = 0; i < 600; i++) stepUnit(a, 55, 0.05);
  for (let i = 0; i < 180; i++) stepUnit(b, 55, 1 / 6);
  assert.ok(Math.abs(a.pv - b.pv) < 1e-9, `${a.pv} vs ${b.pv}`);
  assert.ok(Math.abs(a.tS - b.tS) < 1e-9);
});

test("difficulty U1: winnable manually, do-nothing scores poorly", () => {
  const idle = runToEnd(createUnit(1, 1), (s) => s.demandPct);
  const manual = runToEnd(createUnit(1, 1), human(1, 4, 2));
  assert.equal(manual.tripped, false);
  assert.ok(manual.score > 400, `manual score ${manual.score}`);
  assert.ok(idle.score < manual.score * 0.6, `idle ${idle.score} vs manual ${manual.score}`);
});

test("difficulty U2: aggressive correction oscillates and scores far worse than gentle", () => {
  const gentle = runToEnd(createUnit(2, 1), human(2, 1.2, 2));
  const aggressive = runToEnd(createUnit(2, 1), human(2, 5, 2));
  assert.ok(gentle.score > 500, `gentle ${gentle.score}`);
  assert.ok(aggressive.score < gentle.score * 0.55, `aggressive ${aggressive.score} vs gentle ${gentle.score}`);
});

test("difficulty U3: do-nothing trips (not instantly), panic scores poorly, attentive survives", () => {
  const idle = runToEnd(createUnit(3, 1), (s) => s.demandPct);
  assert.equal(idle.tripped, true);
  assert.ok(idle.tS > 30 && idle.tS < 70, `trip at ${idle.tS} s — hard, not instant death`);
  let panicDem = 50;
  const panic = runToEnd(createUnit(3, 1), (s) => {
    if (Math.round(s.tS * 20) % 20 === 0) panicDem = s.pv > s.sp ? 100 : 0; // 1 s reaction
    return panicDem;
  });
  const attentive = runToEnd(createUnit(3, 1), human(3, 4, 2));
  assert.equal(attentive.tripped, false);
  assert.ok(panic.score < attentive.score, `panic ${panic.score} vs attentive ${attentive.score}`);
});

test("M2 telemetry U1: inflow/outflow/net accumulation rates exposed and consistent", () => {
  const s = createUnit(1, 1);
  assert.ok(Math.abs((s.inflowRatePctPerS ?? -1) - 0.9) < 1e-9);
  assert.ok(Math.abs((s.outflowRatePctPerS ?? -1) - 0.9) < 1e-9);
  assert.ok(Math.abs(s.netAccumulationPctPerS ?? 1) < 1e-9);
  for (let i = 0; i < 100; i++) stepUnit(s, 100, 0.05);
  assert.ok((s.netAccumulationPctPerS ?? 0) > 1, "full inflow => positive accumulation");
  assert.ok(
    Math.abs((s.inflowRatePctPerS ?? 0) - (s.outflowRatePctPerS ?? 0) - (s.netAccumulationPctPerS ?? 0)) < 1e-12,
  );
  assert.equal(createUnit(2, 1).inflowRatePctPerS, null);
});

test("M2 telemetry U2: pipeProfilePct reflects the delay buffer, filling inlet -> outlet", () => {
  const s = createUnit(2, 1);
  assert.equal(s.pipeProfilePct?.length, 8);
  assert.ok(s.pipeProfilePct?.every((v) => Math.abs(v - 44.444) < 0.01));
  for (let i = 0; i < 40; i++) stepUnit(s, 100, 0.05); // 2 s of full heater
  const p2 = s.pipeProfilePct ?? [];
  assert.ok(p2[0] > 55, `inlet slice hot: ${p2[0]}`);
  assert.ok(Math.abs(p2[7] - 44.444) < 0.01, `outlet slice untouched before delay: ${p2[7]}`);
  for (let i = 0; i < 120; i++) stepUnit(s, 100, 0.05); // 8 s total > 6.5 s delay
  const p8 = s.pipeProfilePct ?? [];
  assert.ok(p8[7] > 55, `outlet slice now hot: ${p8[7]}`);
  assert.ok(p8.every((v, i) => i === 0 || v <= p8[i - 1] + 1e-9), "profile monotone inlet->outlet");
});

test("M2 telemetry U3: CA/conversion/heat rates exposed, heatGen = heatRem at operating point", () => {
  const s = createUnit(3, 1);
  assert.ok(Math.abs((s.caMolPerL ?? -1) - 0.3571) < 1e-3);
  assert.ok(Math.abs((s.conversionPct ?? -1) - 64.29) < 0.1);
  assert.ok(Math.abs((s.heatGenKPerS ?? -1) - (s.heatRemKPerS ?? -2)) < 1e-9,
    `gen ${s.heatGenKPerS} vs rem ${s.heatRemKPerS}`);
  assert.ok((s.coolantHeatRemKPerS ?? 9) < (s.heatRemKPerS ?? 0), "coolant is part of total removal");
  assert.equal(s.disturbanceActive, false);
  for (let i = 0; i < 120; i++) stepUnit(s, 50, 0.05); // 6 s, feed hit at 5 s
  assert.equal(s.disturbanceActive, true);
});

test("M2 first event at 4-5 s in every unit (benchmark seed)", () => {
  const u1 = createUnit(1, 1);
  for (let i = 0; i < 110; i++) stepUnit(u1, 30, 0.05); // 5.5 s
  assert.equal(u1.sp, 58);
  const u2 = createUnit(2, 1);
  for (let i = 0; i < 110; i++) stepUnit(u2, u2.demandPct, 0.05);
  assert.equal(u2.sp, 74);
  const u3 = createUnit(3, 1);
  for (let i = 0; i < 90; i++) stepUnit(u3, 50, 0.05); // 4.5 s
  assert.equal(u3.disturbanceActive, false);
  for (let i = 0; i < 20; i++) stepUnit(u3, 50, 0.05); // 5.5 s
  assert.equal(u3.disturbanceActive, true);
});

test("M2 fresh seed varies disturbance timing and magnitude; seed 1 is benchmark", () => {
  const onset = (seed: number): number => {
    const s = createUnit(3, seed);
    while (!s.disturbanceActive && s.tS < 30) stepUnit(s, 50, 0.05);
    return s.tS;
  };
  assert.ok(Math.abs(onset(1) - 5) < 0.1, `benchmark onset ${onset(1)}`);
  const onsets = [2, 3, 4, 5, 6].map(onset);
  assert.ok(onsets.some((t) => Math.abs(t - 5) > 0.2), `fresh-seed onsets ${onsets}`);
  assert.equal(onset(4), onset(4), "same seed => same timing");
});

test("M2 debrief metrics: valve travel, trip margin, overshoot, causal diagnosis", () => {
  const s = runToEnd(createUnit(1, 1), () => 100);
  assert.equal(s.tripped, true);
  assert.ok(s.valveTravelPct > 60, `travel ${s.valveTravelPct}`);
  assert.ok(s.closestTripMargin <= 0, "margin reaches <=0 at trip");
  assert.ok(s.peakOvershoot > 30, `overshoot ${s.peakOvershoot}`);
  assert.match(s.causalDiagnosis ?? "", /Overflow/);
  const calm = createUnit(3, 1);
  assert.equal(calm.causalDiagnosis, null, "no diagnosis before finish");
  assert.ok(Math.abs(calm.closestTripMargin - 22) < 1e-9);
});
