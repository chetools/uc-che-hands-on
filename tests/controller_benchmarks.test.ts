import { test } from "node:test";
import assert from "node:assert/strict";
import { createPid, stepPid, createMpc, stepMpc } from "../src/solver/controllers.ts";
import { createActuator } from "../src/solver/actuator.ts";
import { createUnit, stepUnit, cstrDerivs, DESIGN, type UnitState } from "../src/solver/units.ts";

const runToEnd = (s: UnitState): UnitState => {
  while (!s.finished) stepUnit(s, 50, 0.05); // demand ignored in pid/mpc modes
  return s;
};

test("INV-05 PID: derivative on measurement — SP step causes no derivative kick", () => {
  const pid = createPid({ kp: 2, ki: 0, kd: 5, biasPct: 50, reverse: false });
  for (let i = 0; i < 20; i++) stepPid(pid, 60, 60, 0.25);
  const before = pid.outputPct;
  const after = stepPid(pid, 60, 70, 0.25); // SP step, PV unchanged
  assert.ok(Math.abs(after - before - 2 * 10) < 1e-9, `kick: ${before} -> ${after}`);
});

test("INV-05 PID: anti-windup — integral freezes in saturation, recovery is prompt", () => {
  const pid = createPid({ kp: 3.5, ki: 0.045, kd: 2, biasPct: 50, reverse: true });
  // PV far above SP for 60 s: output saturates at 100 (full coolant).
  for (let i = 0; i < 240; i++) stepPid(pid, 390, 360, 0.25);
  assert.equal(pid.outputPct, 100);
  const integralAtSaturation = pid.integral;
  for (let i = 0; i < 240; i++) stepPid(pid, 390, 360, 0.25);
  assert.equal(pid.integral, integralAtSaturation, "integral must not wind up while saturated");
  // PV returns to SP: output must come off saturation immediately, not
  // stay pinned by a wound-up integral.
  const recovered = stepPid(pid, 360, 360, 0.25);
  assert.ok(recovered < 90, `recovered output ${recovered}`);
});

test("INV-05 PID: reverse action and output limits respected", () => {
  const pid = createPid({ kp: 3.5, ki: 0.045, kd: 2, biasPct: 50, reverse: true });
  assert.ok(stepPid(pid, 365, 360, 0.25) > 50, "hot reactor => more coolant");
  const pid2 = createPid({ kp: 3.5, ki: 0.045, kd: 2, biasPct: 50, reverse: true });
  assert.ok(stepPid(pid2, 355, 360, 0.25) < 50, "cold reactor => less coolant");
  for (let i = 0; i < 100; i++) {
    const u = stepPid(pid, 300 + i, 360, 0.25);
    assert.ok(u >= 0 && u <= 100);
  }
});

test("INV-05 MPC: demand constrained 0-100, bounded deterministic compute", () => {
  const mk = () =>
    createMpc({
      spK: 360,
      tripLowK: DESIGN.cstr.tripLowK,
      tripHighK: DESIGN.cstr.tripHighK,
      derivs: cstrDerivs,
      previewFeedFactor: () => 1.15,
    });
  const meas = {
    caMolPerL: DESIGN.cstr.operatingCaMolPerL,
    tempK: 372, // hot: MPC must call for strong coolant
    actuator: createActuator(50),
    tS: 10,
  };
  const mpc = mk();
  const demand = stepMpc(mpc, meas);
  assert.ok(demand >= 0 && demand <= 100);
  assert.ok(demand > 65, `hot reactor demand ${demand}`);
  assert.ok(mpc.lastEvalCount > 0 && mpc.lastEvalCount <= 1 + 6 * 2 * 5, `evals ${mpc.lastEvalCount}`);
  // Determinism: identical fresh MPC + measurement => identical demand.
  assert.equal(stepMpc(mk(), meas), demand);
});

test("INV-05 MPC: cold reactor backs coolant off (safety constraint both ways)", () => {
  const mpc = createMpc({
    spK: 360,
    tripLowK: DESIGN.cstr.tripLowK,
    tripHighK: DESIGN.cstr.tripHighK,
    derivs: cstrDerivs,
    previewFeedFactor: () => 0.85,
  });
  const demand = stepMpc(mpc, {
    caMolPerL: 0.45,
    tempK: 346,
    actuator: createActuator(50),
    tS: 10,
  });
  assert.ok(demand < 35, `cold reactor demand ${demand}`);
});

test("Unit 4: PID stabilises the unstable CSTR, MPC scores at least PID (same seed)", () => {
  for (const seed of [1, 2, 3]) {
    const pid = runToEnd(createUnit(4, seed, "pid"));
    const mpc = runToEnd(createUnit(4, seed, "mpc"));
    assert.equal(pid.tripped, false, `PID tripped seed ${seed}`);
    assert.equal(mpc.tripped, false, `MPC tripped seed ${seed}`);
    assert.ok(pid.score > 650, `PID score seed ${seed}: ${pid.score}`);
    assert.ok(mpc.score >= pid.score, `seed ${seed}: MPC ${mpc.score} < PID ${pid.score}`);
  }
});

test("Unit 4: identical seeded disturbances across manual/PID/MPC", () => {
  // Manual run holding demand at the operating stem must trace exactly the
  // Unit 3 do-nothing run with the same seed (same plant, same schedule).
  const u3 = createUnit(3, 4);
  const u4 = createUnit(4, 4, "manual");
  while (!u3.finished && !u4.finished) {
    stepUnit(u3, 50, 0.05);
    stepUnit(u4, 50, 0.05);
    assert.equal(u4.pv, u3.pv);
  }
  assert.equal(u4.tripped, u3.tripped);
});

test("M2 MPC predictedTrajectory: 30 s horizon, tracks actual, null in manual/PID", () => {
  assert.equal(createUnit(4, 1, "manual").predictedTrajectory, null);
  assert.equal(createUnit(4, 1, "pid").predictedTrajectory, null);
  const mpc = createUnit(4, 1, "mpc");
  const traj = mpc.predictedTrajectory ?? [];
  assert.equal(traj.length, 61); // 0..30 s at 0.5 s prediction steps
  assert.equal(traj[0].tS, 0);
  assert.ok(Math.abs(traj[traj.length - 1].tS - 30) < 1e-9);
  assert.ok(Math.abs(traj[0].pv - mpc.pv) < 1e-9);
  const predicted30 = traj[traj.length - 1].pv;
  for (let i = 0; i < 600; i++) stepUnit(mpc, 50, 0.05); // 30 s actual
  assert.ok(Math.abs(mpc.pv - predicted30) < 1.5,
    `actual ${mpc.pv} vs predicted ${predicted30} (replanning slack only)`);
  // Trajectory refreshes on later MPC steps and stays a 30 s horizon.
  assert.equal(mpc.predictedTrajectory?.length, 61);
  assert.ok(Math.abs((mpc.predictedTrajectory?.[0].pv ?? -1) - mpc.pv) < 1.5);
});
