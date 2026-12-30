/**
 * Pure controllers (INV-01, INV-05): anti-windup PID with derivative on
 * measurement, and a real constrained receding-horizon MPC that optimises
 * over the nonlinear CSTR model including actuator lag/slew and a
 * temperature safety constraint. No UI, no formatting, deterministic,
 * bounded compute (fixed evaluation budget per MPC call).
 */
import {
  createActuator,
  stepActuator,
  type ActuatorState,
} from "./actuator.ts";

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

/* ------------------------------------------------------------------ PID */

export interface PidConfig {
  /** Proportional gain, demand-% per PV unit of error. */
  kp: number;
  /** Integral gain, demand-% per (PV unit · s). */
  ki: number;
  /** Derivative gain, demand-% per (PV unit / s), on measurement. */
  kd: number;
  /** Output bias (steady-state demand at zero error), %. */
  biasPct: number;
  /**
   * false (direct): PV below SP raises demand (e.g. heater, inflow valve).
   * true (reverse): PV above SP raises demand (e.g. coolant valve).
   */
  reverse: boolean;
  outMinPct?: number; // default 0
  outMaxPct?: number; // default 100
  /** Derivative filter time constant, s. Default 1.0. */
  derivFilterTauS?: number;
}

/**
 * Unit 4 CSTR PID tuning (r6 Priority #0 pedagogy retune): Kp 8 %/K,
 * tau_I = Kp/Ki = 16 s, Kd 4 %/(K/s). The previous Ki 0.045 (tau_I ~78 s)
 * left a long offset after each feed step (PID ~706/1200, ~49 s out of
 * band); this tuning rejects each feed disturbance back into the +-3 K
 * band promptly (never trips, seeds 1/2/3/7) while the preview MPC
 * still wins on every seed. Anti-windup unchanged.
 */
export const CSTR_PID_CONFIG: PidConfig = Object.freeze({
  kp: 8, ki: 0.5, kd: 4, biasPct: 50, reverse: true,
});

export interface PidState {
  cfg: Required<PidConfig>;
  integral: number; // integral of signed error, PV·s
  prevPv: number | null;
  derivFilt: number; // filtered dPV/dt, PV/s
  outputPct: number;
  saturated: boolean;
}

export function createPid(cfg: PidConfig): PidState {
  return {
    cfg: {
      outMinPct: 0,
      outMaxPct: 100,
      derivFilterTauS: 1.0,
      ...cfg,
    },
    integral: 0,
    prevPv: null,
    derivFilt: 0,
    outputPct: clamp(cfg.biasPct, cfg.outMinPct ?? 0, cfg.outMaxPct ?? 100),
    saturated: false,
  };
}

/**
 * One PID step. Signed error e = reverse ? (pv - sp) : (sp - pv), so a
 * positive error always calls for more demand. Derivative acts on the
 * measurement only (an SP step produces no derivative kick):
 * u = bias + kp·e + ki·∫e dt + kd·de/dt, de/dt from filtered dPV/dt.
 * Anti-windup: conditional integration (integration freezes while the
 * output is saturated and the error would drive it deeper) plus a hard
 * clamp on the integral term's contribution.
 */
export function stepPid(pid: PidState, pv: number, sp: number, dtS: number): number {
  if (!Number.isFinite(pv) || !Number.isFinite(sp) || !Number.isFinite(dtS) || dtS < 0) {
    throw new RangeError(`stepPid: non-finite input pv=${pv} sp=${sp} dt=${dtS}`);
  }
  const { kp, ki, kd, biasPct, reverse, outMinPct, outMaxPct, derivFilterTauS } = pid.cfg;
  const sign = reverse ? -1 : 1; // e = sign * (sp - pv)
  const e = sign * (sp - pv);

  if (dtS > 0 && pid.prevPv !== null) {
    const rawDeriv = (pv - pid.prevPv) / dtS;
    const a = dtS / (derivFilterTauS + dtS);
    pid.derivFilt += a * (rawDeriv - pid.derivFilt);
  }
  pid.prevPv = pv;
  const dTerm = kd * (-sign * pid.derivFilt); // kd * de/dt, measurement only

  const unsat = biasPct + kp * e + ki * pid.integral + dTerm;
  const out = clamp(unsat, outMinPct, outMaxPct);
  pid.saturated = out !== unsat;

  // Conditional integration: do not integrate further into saturation.
  const drivingDeeper = pid.saturated && Math.sign(e) === Math.sign(unsat - out);
  if (dtS > 0 && !drivingDeeper && ki !== 0) {
    pid.integral += e * dtS;
    const iMax = (outMaxPct - outMinPct) / Math.abs(ki);
    pid.integral = clamp(pid.integral, -iMax, iMax);
  }

  pid.outputPct = clamp(biasPct + kp * e + ki * pid.integral + dTerm, outMinPct, outMaxPct);
  return pid.outputPct;
}

/* ------------------------------------------------------------------ MPC */

/** CSTR state for prediction: concentration mol/L, temperature K. */
export interface CstrPlantState {
  caMolPerL: number;
  tempK: number;
}

export interface MpcConfig {
  spK: number;
  tripLowK: number;
  tripHighK: number;
  /**
   * Nonlinear plant derivatives: given state, actual stem %, and feed
   * factor (1 = nominal), return [dCA/dt, dT/dt]. Supplied by units.ts
   * so the prediction model is exactly the simulated plant.
   */
  derivs: (caMolPerL: number, tempK: number, stemPct: number, feedFactor: number) => [number, number];
  /**
   * Disturbance preview (the disclosed MPC advantage): feed factor at a
   * future absolute time. PID and the human do not get this.
   */
  previewFeedFactor: (tS: number) => number;
  /** Setpoint preview over the horizon (known schedule). Default: constant spK. */
  previewSpK?: (tS: number) => number;
  /** Prediction horizon, s. Default 30. */
  horizonS?: number;
  /** Prediction step, s. Default 0.5. */
  predStepS?: number;
  /** Number of move blocks spanning the horizon. Default 6. */
  moveBlocks?: number;
  /** Move-suppression weight. Default 0.002. */
  moveWeight?: number;
}

export interface MpcState {
  cfg: Required<Omit<MpcConfig, "derivs" | "previewFeedFactor" | "previewSpK">> &
    Pick<MpcConfig, "derivs" | "previewFeedFactor" | "previewSpK">;
  /** Warm-started move sequence, demand % per block. */
  movesPct: number[];
  lastDemandPct: number;
  /** Evaluations used by the most recent optimisation (bounded compute evidence). */
  lastEvalCount: number;
  lastCost: number;
  /**
   * Optimised prediction from the most recent stepMpc call: PV (K) at
   * tS seconds ahead of the measurement, 0..horizonS inclusive.
   * Empty until the first stepMpc call.
   */
  lastPredictedTrajectory: { tS: number; pv: number }[];
}

export function createMpc(cfg: MpcConfig, initialDemandPct = 50): MpcState {
  const moveBlocks = cfg.moveBlocks ?? 6;
  return {
    cfg: {
      horizonS: 30,
      predStepS: 0.5,
      moveBlocks,
      moveWeight: 0.002,
      ...cfg,
    },
    movesPct: new Array(moveBlocks).fill(clamp(initialDemandPct, 0, 100)),
    lastDemandPct: clamp(initialDemandPct, 0, 100),
    lastEvalCount: 0,
    lastCost: Number.POSITIVE_INFINITY,
    lastPredictedTrajectory: [],
  };
}

export interface MpcMeasurement {
  caMolPerL: number;
  tempK: number;
  /** Current actuator state (lag stages + stem), copied, never mutated. */
  actuator: ActuatorState;
  tS: number;
}

/**
 * Receding-horizon optimisation by deterministic coordinate descent over
 * move blocks. Every candidate is simulated through the nonlinear plant
 * + actuator lag/slew with the disturbance preview; cost is squared
 * temperature error plus move suppression plus steep barrier penalties
 * approaching the safety trips (the temperature safety constraint).
 * Demand is constrained to 0-100% by construction. Fixed budget:
 * 1 + moveBlocks × 2 × 5 candidate evaluations per call.
 */
export function stepMpc(mpc: MpcState, meas: MpcMeasurement): number {
  const { cfg } = mpc;
  const steps = Math.round(cfg.horizonS / cfg.predStepS);
  const stepsPerBlock = Math.max(1, Math.floor(steps / cfg.moveBlocks));
  let evals = 0;

  const cost = (moves: number[], record?: { tS: number; pv: number }[]): number => {
    if (!record) evals++;
    let ca = meas.caMolPerL;
    let temp = meas.tempK;
    if (record) record.push({ tS: 0, pv: temp });
    const act = createActuator(meas.actuator.stemPct);
    act.lagPct = [...meas.actuator.lagPct] as [number, number, number];
    let total = 0;
    for (let i = 0; i < steps; i++) {
      const block = Math.min(cfg.moveBlocks - 1, Math.floor(i / stepsPerBlock));
      const demand = moves[block];
      stepActuator(act, demand, cfg.predStepS);
      const tAbs = meas.tS + (i + 0.5) * cfg.predStepS;
      const feed = cfg.previewFeedFactor(tAbs);
      // Midpoint (RK2) on the plant, stem held over the prediction step.
      const [dCa1, dT1] = cfg.derivs(ca, temp, act.stemPct, feed);
      const [dCa2, dT2] = cfg.derivs(
        ca + 0.5 * cfg.predStepS * dCa1,
        temp + 0.5 * cfg.predStepS * dT1,
        act.stemPct,
        feed,
      );
      ca += cfg.predStepS * dCa2;
      temp += cfg.predStepS * dT2;
      if (record) record.push({ tS: (i + 1) * cfg.predStepS, pv: temp });
      const err = temp - (cfg.previewSpK ? cfg.previewSpK(tAbs) : cfg.spK);
      total += err * err;
      // Safety constraint as a steep barrier inside the trip lines.
      const hi = Math.max(0, temp - (cfg.tripHighK - 4));
      const lo = Math.max(0, cfg.tripLowK + 4 - temp);
      total += 500 * (hi * hi + lo * lo);
      // Band shaping: leaving the ±3 K scoring band costs extra.
      const soft = Math.max(0, Math.abs(err) - 2);
      total += 40 * soft * soft;
    }
    for (let b = 0; b < moves.length; b++) {
      const prev = b === 0 ? mpc.lastDemandPct : moves[b - 1];
      total += cfg.moveWeight * (moves[b] - prev) ** 2;
    }
    return total;
  };

  let best = cost(mpc.movesPct);
  for (const stepSize of [20, 10, 5, 2.5, 1.25]) {
    for (let b = 0; b < cfg.moveBlocks; b++) {
      for (const dir of [1, -1]) {
        const trial = [...mpc.movesPct];
        trial[b] = clamp(trial[b] + dir * stepSize, 0, 100);
        if (trial[b] === mpc.movesPct[b]) continue;
        const c = cost(trial);
        if (c < best - 1e-12) {
          best = c;
          mpc.movesPct = trial;
        }
      }
    }
  }

  // One extra rollout of the optimised moves records the prediction the
  // UI may display; it is not a candidate evaluation.
  const trajectory: { tS: number; pv: number }[] = [];
  cost(mpc.movesPct, trajectory);
  mpc.lastPredictedTrajectory = trajectory;
  mpc.lastEvalCount = evals;
  mpc.lastCost = best;
  mpc.lastDemandPct = mpc.movesPct[0];
  return mpc.lastDemandPct;
}
