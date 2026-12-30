/**
 * Pure UI-free unit solvers (INV-01, INV-02, INV-04).
 *
 * Unit 1 Surging Tank · Unit 2 Thermal Delay Loop · Unit 3 Runaway
 * Exothermic CSTR · Unit 4 Showdown (same CSTR, Manual / PID / MPC).
 * Every operator demand passes through the S-curve actuator
 * (actuator.ts). Hard trips end the run immediately; PV is never
 * clamped to hide a trip. Score = 10 pts/s inside the target band,
 * retained after a trip. Internal substeps are a fixed 0.05 s.
 * Constants and difficulty evidence: docs/DESIGN-BASIS.md.
 */
import {
  createActuator,
  stepActuator,
  type ActuatorState,
} from "./actuator.ts";
import {
  createPid,
  stepPid,
  createMpc,
  stepMpc,
  type PidState,
  type MpcState,
} from "./controllers.ts";

export type UnitId = 1 | 2 | 3 | 4;

export interface UnitState {
  unit: UnitId;
  tS: number;
  durationS: number;
  pv: number;
  sp: number;
  pvUnit: string;
  demandPct: number;
  stemPct: number;
  inSpec: boolean;
  score: number;
  tripped: boolean;
  tripReason: string | null;
  finished: boolean;
  mode: string;
  bandLow: number;
  bandHigh: number;
  tripLow: number;
  tripHigh: number;
  message: string;
  /** Internal solver state; UI reads only the fields above. */
  _s: Internal;
}

interface Internal {
  seed: number;
  carryS: number;
  actuator: ActuatorState;
  schedule: { tS: number; value: number }[]; // disturbance schedule (seeded)
  // Unit 1
  levelPct: number;
  // Unit 2
  tempC: number;
  delayBuf: number[];
  // Units 3/4
  caMolPerL: number;
  tempK: number;
  pid: PidState | null;
  mpc: MpcState | null;
  controlClockS: number;
  heldDemandPct: number;
}

const SUBSTEP_S = 0.05;
const SCORE_PTS_PER_S = 10;

/** Deterministic seeded RNG (mulberry32). Same seed ⇒ same disturbances. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const scheduleAt = (sched: { tS: number; value: number }[], tS: number): number => {
  let v = sched[0].value;
  for (const p of sched) if (tS >= p.tS) v = p.value;
  return v;
};

/* ------------------------------------------------------- design basis */

export const DESIGN = Object.freeze({
  substepS: SUBSTEP_S,
  scorePtsPerS: SCORE_PTS_PER_S,
  unit1: Object.freeze({
    durationS: 90,
    initialLevelPct: 45,
    initialStemPct: 30,
    /** Inflow at full stem, level-%/s. dh/dt = inflowMax·stem/100 − outflow. */
    inflowMaxPctPerS: 3.0,
    outflowBasePctPerS: 0.9,
    bandHalfWidthPct: 3,
    tripLowPct: 0,
    tripHighPct: 100,
    spSchedule: Object.freeze([
      { tS: 0, value: 45 },
      { tS: 10, value: 58 },
      { tS: 48, value: 42 },
      { tS: 70, value: 54 },
    ]),
    /** Seeded outflow steps: [time, min Δ, max Δ] relative to base. */
    outflowSteps: Object.freeze([
      { tS: 22, minDelta: 0.2, maxDelta: 0.38 },
      { tS: 52, minDelta: -0.3, maxDelta: -0.15 },
      { tS: 74, minDelta: 0.08, maxDelta: 0.22 },
    ]),
  }),
  unit2: Object.freeze({
    durationS: 120,
    initialTempC: 60,
    /** Plug-flow transport delay, s (in the 5-8 s North Star range). */
    delayS: 6.5,
    /** First-order thermal lag, s. */
    tauS: 18,
    ambientC: 20,
    /** Steady-state gain: Tss = ambient + gain·stem/100 + disturbance. */
    gainC: 90,
    bandHalfWidthC: 2,
    tripLowC: 20,
    tripHighC: 95,
    spSchedule: Object.freeze([
      { tS: 0, value: 60 },
      { tS: 10, value: 74 },
      { tS: 65, value: 62 },
    ]),
    /** Seeded inlet-temperature disturbance steps, °C added to Tss. */
    disturbanceSteps: Object.freeze([
      { tS: 40, minDelta: 2, maxDelta: 4 },
      { tS: 90, minDelta: -4, maxDelta: -2 },
    ]),
  }),
  cstr: Object.freeze({
    durationS: 120,
    /** Residence time V/q, s. */
    residenceTimeS: 60,
    feedConcMolPerL: 1.0,
    feedTempK: 320,
    coolantTempK: 300,
    /** Arrhenius: k(T) = k0·exp(−EaOverR/T), 1/s. k(360 K) = 0.03 /s. */
    k0PerS: 0.03 * Math.exp(8000 / 360),
    eaOverRK: 8000,
    /** Adiabatic temperature rise per mol/L reacted, K·L/mol. */
    deltaTAdKPerMolPerL: 150,
    /**
     * Coolant coefficient: heat removal = beta·(stem/100)·(T − Tcool), K/s.
     * Chosen so the operating point below is an exact steady state at
     * stem = 50%: beta = [ΔTad·k·CA + (Tf−T)/τr] / [0.5·(T−Tc)].
     */
    betaPerS:
      (150 * 0.03 * (1 / (1 + 60 * 0.03)) + (320 - 360) / 60) / (0.5 * (360 - 300)),
    operatingTempK: 360,
    operatingCaMolPerL: 1 / (1 + 60 * 0.03), // 0.3571 mol/L, 64% conversion
    operatingStemPct: 50,
    bandHalfWidthK: 3,
    tripLowK: 338,
    tripHighK: 382,
    spSchedule: Object.freeze([
      { tS: 0, value: 360 },
      { tS: 60, value: 364 },
    ]),
    /** Seeded feed-concentration factor offsets (1 = nominal). */
    feedSteps: Object.freeze([
      { tS: 20, minDelta: 0.12, maxDelta: 0.2 },
      { tS: 55, minDelta: -0.18, maxDelta: -0.1 },
      { tS: 90, minDelta: 0.06, maxDelta: 0.14 },
    ]),
    pid: Object.freeze({ kp: 3.5, ki: 0.045, kd: 2.0, biasPct: 50, reverse: true }),
    pidSampleS: 0.25,
    mpcControlIntervalS: 1.0,
    mpcHorizonS: 30,
  }),
});

export const UNIT_INFO: Record<
  UnitId,
  { title: string; subtitle: string; pvLabel: string; controlLabel: string; briefing: string }
> = {
  1: {
    title: "Unit 1 — The Surging Tank",
    subtitle: "Manual level control",
    pvLabel: "Level",
    controlLabel: "Inflow valve",
    briefing:
      "Keep the level inside the green band. Inflow minus outflow is accumulation — " +
      "and the valve stem lags behind your demand, so brake early. Trips: 100% overflow or 0% run-dry ends the run.",
  },
  2: {
    title: "Unit 2 — The Thermal Delay Loop",
    subtitle: "Dead time and overcorrection",
    pvLabel: "Outlet temperature",
    controlLabel: "Heater",
    briefing:
      "Two delays stack: the heater's actual power lags your slider (actuator lag, ~1.65 s mean), " +
      "then the heat takes 6.5 s to travel down the pipe before the sensor sees it. Correct, then wait — " +
      "chasing the temperature will make it oscillate. Setpoint and inlet disturbances will move — holding still will not hold the band. Trips: above 95 °C or below 20 °C ends the run.",
  },
  3: {
    title: "Unit 3 — The Runaway Reactor",
    subtitle: "Coupled exothermic CSTR",
    pvLabel: "Reactor temperature",
    controlLabel: "Coolant valve",
    briefing:
      "This reactor's operating point is open-loop unstable: hotter reacts faster, which makes it hotter. " +
      "Hold 360 K with the coolant valve — more coolant makes the temperature fall. " +
      "Feed disturbances will hit during the run and shove the temperature around. " +
      "Trips: runaway above 382 K or quench below 338 K ends the run.",
  },
  4: {
    title: "Unit 4 — Human vs. Machine Showdown",
    subtitle: "Manual vs. PID vs. MPC on the Unit 3 reactor",
    pvLabel: "Reactor temperature",
    controlLabel: "Coolant valve",
    briefing:
      "Same reactor, same seeded disturbances for all three — faint PID/MPC benchmark previews are shown before you start; during the run they reveal only up to the elapsed time. " +
      "More coolant makes the temperature fall. PID reacts to error; " +
      "MPC also knows the reactor model and previews the coming feed disturbances — that advantage is the point.",
  },
};

/* ------------------------------------------------------------- CSTR model */

export function cstrRateK(tempK: number): number {
  return DESIGN.cstr.k0PerS * Math.exp(-DESIGN.cstr.eaOverRK / tempK);
}

/** Coupled mass/energy derivatives. Returns [dCA/dt (mol/L/s), dT/dt (K/s)]. */
export function cstrDerivs(
  caMolPerL: number,
  tempK: number,
  stemPct: number,
  feedFactor: number,
): [number, number] {
  const c = DESIGN.cstr;
  const k = cstrRateK(tempK);
  const dCa = (c.feedConcMolPerL * feedFactor - caMolPerL) / c.residenceTimeS - k * caMolPerL;
  const dT =
    (c.feedTempK - tempK) / c.residenceTimeS +
    c.deltaTAdKPerMolPerL * k * caMolPerL -
    c.betaPerS * (stemPct / 100) * (tempK - c.coolantTempK);
  return [dCa, dT];
}

/* ---------------------------------------------------------------- create */

function seededSchedule(
  seed: number,
  base: number,
  steps: readonly { tS: number; minDelta: number; maxDelta: number }[],
): { tS: number; value: number }[] {
  const rand = rng(seed);
  return [
    { tS: 0, value: base },
    ...steps.map((s) => ({
      tS: s.tS,
      value: base + s.minDelta + rand() * (s.maxDelta - s.minDelta),
    })),
  ];
}

export function createUnit(unit: UnitId, seed = 1, mode = "manual"): UnitState {
  const internal: Internal = {
    seed,
    carryS: 0,
    actuator: createActuator(50),
    schedule: [{ tS: 0, value: 0 }],
    levelPct: 0,
    tempC: 0,
    delayBuf: [],
    caMolPerL: 0,
    tempK: 0,
    pid: null,
    mpc: null,
    controlClockS: 0,
    heldDemandPct: 50,
  };

  let durationS: number, pv: number, pvUnit: string;
  let bandHalf: number, tripLow: number, tripHigh: number, sp0: number;

  if (unit === 1) {
    const d = DESIGN.unit1;
    durationS = d.durationS;
    internal.levelPct = d.initialLevelPct;
    internal.actuator = createActuator(d.initialStemPct);
    internal.heldDemandPct = d.initialStemPct;
    internal.schedule = seededSchedule(seed, d.outflowBasePctPerS, d.outflowSteps);
    pv = d.initialLevelPct;
    pvUnit = "%";
    bandHalf = d.bandHalfWidthPct;
    tripLow = d.tripLowPct;
    tripHigh = d.tripHighPct;
    sp0 = d.spSchedule[0].value;
  } else if (unit === 2) {
    const d = DESIGN.unit2;
    durationS = d.durationS;
    internal.tempC = d.initialTempC;
    const stem0 = ((d.initialTempC - d.ambientC) / d.gainC) * 100;
    internal.actuator = createActuator(stem0);
    internal.heldDemandPct = stem0;
    internal.delayBuf = new Array(Math.round(d.delayS / SUBSTEP_S)).fill(stem0);
    internal.schedule = seededSchedule(seed, 0, d.disturbanceSteps);
    pv = d.initialTempC;
    pvUnit = "°C";
    bandHalf = d.bandHalfWidthC;
    tripLow = d.tripLowC;
    tripHigh = d.tripHighC;
    sp0 = d.spSchedule[0].value;
  } else {
    const c = DESIGN.cstr;
    durationS = c.durationS;
    internal.caMolPerL = c.operatingCaMolPerL;
    internal.tempK = c.operatingTempK;
    internal.actuator = createActuator(c.operatingStemPct);
    internal.heldDemandPct = c.operatingStemPct;
    internal.schedule = seededSchedule(seed, 1, c.feedSteps);
    pv = c.operatingTempK;
    pvUnit = "K";
    bandHalf = c.bandHalfWidthK;
    tripLow = c.tripLowK;
    tripHigh = c.tripHighK;
    sp0 = c.spSchedule[0].value;
    if (unit === 4 && mode === "pid") {
      internal.pid = createPid({ ...c.pid });
    } else if (unit === 4 && mode === "mpc") {
      const sched = internal.schedule;
      internal.mpc = createMpc(
        {
          spK: sp0,
          tripLowK: c.tripLowK,
          tripHighK: c.tripHighK,
          derivs: cstrDerivs,
          previewFeedFactor: (tS) => scheduleAt(sched, tS),
          previewSpK: (tS) => spAt(4, tS),
          horizonS: c.mpcHorizonS,
        },
        c.operatingStemPct,
      );
    }
  }

  return {
    unit,
    tS: 0,
    durationS,
    pv,
    sp: sp0,
    pvUnit,
    demandPct: internal.heldDemandPct,
    stemPct: internal.actuator.stemPct,
    inSpec: Math.abs(pv - sp0) <= bandHalf,
    score: 0,
    tripped: false,
    tripReason: null,
    finished: false,
    mode: unit === 4 ? mode : "manual",
    bandLow: sp0 - bandHalf,
    bandHigh: sp0 + bandHalf,
    tripLow,
    tripHigh,
    message: UNIT_INFO[unit].briefing,
    _s: internal,
  };
}

/* ------------------------------------------------------------------ step */

function spAt(unit: UnitId, tS: number): number {
  const sched =
    unit === 1 ? DESIGN.unit1.spSchedule : unit === 2 ? DESIGN.unit2.spSchedule : DESIGN.cstr.spSchedule;
  return scheduleAt(sched as { tS: number; value: number }[], tS);
}

function bandHalfWidth(unit: UnitId): number {
  return unit === 1
    ? DESIGN.unit1.bandHalfWidthPct
    : unit === 2
      ? DESIGN.unit2.bandHalfWidthC
      : DESIGN.cstr.bandHalfWidthK;
}

function tripReasonFor(state: UnitState): string {
  if (state.unit === 1) {
    return state.pv >= state.tripHigh
      ? "SAFETY TRIP — tank overflow (100%). Run ended."
      : "SAFETY TRIP — tank ran dry (0%). Run ended.";
  }
  if (state.unit === 2) return "SAFETY TRIP — high temperature. Run ended.";
  return state.pv >= state.tripHigh
    ? "SAFETY TRIP — thermal runaway. Run ended."
    : "SAFETY TRIP — reactor quenched. Run ended.";
}

function substep(state: UnitState, demandPct: number): void {
  const s = state._s;
  const h = SUBSTEP_S;
  const tMid = state.tS + h / 2;

  // Unit 4 machine modes compute their own demand; manual demand ignored.
  let demand = demandPct;
  if (state.unit === 4 && state.mode === "pid" && s.pid) {
    s.controlClockS += h;
    if (s.controlClockS >= DESIGN.cstr.pidSampleS - 1e-12) {
      s.controlClockS = 0;
      s.heldDemandPct = stepPid(s.pid, state.pv, spAt(4, state.tS), DESIGN.cstr.pidSampleS);
    }
    demand = s.heldDemandPct;
  } else if (state.unit === 4 && state.mode === "mpc" && s.mpc) {
    s.controlClockS += h;
    if (s.controlClockS >= DESIGN.cstr.mpcControlIntervalS - 1e-12 || state.tS === 0) {
      s.controlClockS = 0;
      s.mpc.cfg.spK = spAt(4, state.tS);
      s.heldDemandPct = stepMpc(s.mpc, {
        caMolPerL: s.caMolPerL,
        tempK: s.tempK,
        actuator: s.actuator,
        tS: state.tS,
      });
    }
    demand = s.heldDemandPct;
  }

  stepActuator(s.actuator, demand, h);
  const stem = s.actuator.stemPct;

  if (state.unit === 1) {
    const outflow = scheduleAt(s.schedule, tMid);
    s.levelPct += (DESIGN.unit1.inflowMaxPctPerS * (stem / 100) - outflow) * h;
    state.pv = s.levelPct;
  } else if (state.unit === 2) {
    const d = DESIGN.unit2;
    s.delayBuf.push(stem);
    const delayedStem = s.delayBuf.shift() as number;
    const disturbance = scheduleAt(s.schedule, tMid);
    const tss = d.ambientC + d.gainC * (delayedStem / 100) + disturbance;
    s.tempC += (tss - s.tempC) * (1 - Math.exp(-h / d.tauS));
    state.pv = s.tempC;
  } else {
    const feed = scheduleAt(s.schedule, tMid);
    const [dCa1, dT1] = cstrDerivs(s.caMolPerL, s.tempK, stem, feed);
    const [dCa2, dT2] = cstrDerivs(
      s.caMolPerL + 0.5 * h * dCa1,
      s.tempK + 0.5 * h * dT1,
      stem,
      feed,
    );
    s.caMolPerL += h * dCa2;
    s.tempK += h * dT2;
    state.pv = s.tempK;
  }

  state.tS += h;
  state.sp = spAt(state.unit, state.tS);
  const half = bandHalfWidth(state.unit);
  state.bandLow = state.sp - half;
  state.bandHigh = state.sp + half;
  state.demandPct = demand;
  state.stemPct = stem;
  state.inSpec = Math.abs(state.pv - state.sp) <= half;
  if (state.inSpec) state.score += SCORE_PTS_PER_S * h;

  if (state.pv >= state.tripHigh || state.pv <= state.tripLow) {
    state.tripped = true;
    state.finished = true;
    state.tripReason = tripReasonFor(state);
    state.message = state.tripReason;
  } else if (state.tS >= state.durationS - 1e-9) {
    state.finished = true;
    state.message = "Run complete.";
  } else {
    state.message = state.inSpec ? "In spec." : "Outside the target band.";
  }
}

/**
 * Advance by dtS in fixed 0.05 s substeps (remainder carried, so caller
 * frame rate does not change the physics). No-op once finished/tripped.
 */
export function stepUnit(state: UnitState, demandPct: number, dtS: number): UnitState {
  if (!Number.isFinite(dtS) || dtS < 0) {
    throw new RangeError(`stepUnit: dtS must be finite and >= 0, got ${dtS}`);
  }
  const machineDriven = state.unit === 4 && (state.mode === "pid" || state.mode === "mpc");
  if (!machineDriven && !Number.isFinite(demandPct)) {
    throw new RangeError(`stepUnit: demandPct must be finite, got ${demandPct}`);
  }
  if (state.finished || dtS === 0) return state;

  const s = state._s;
  s.carryS += Math.min(dtS, state.durationS - state.tS + SUBSTEP_S);
  while (s.carryS >= SUBSTEP_S - 1e-12 && !state.finished) {
    s.carryS -= SUBSTEP_S;
    substep(state, demandPct);
  }
  if (state.finished) s.carryS = 0;
  return state;
}
