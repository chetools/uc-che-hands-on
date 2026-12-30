/**
 * Pure S-curve actuator dynamics (INV-01, INV-03).
 *
 * Behaviour copied exactly from the current MoeTerm slider dynamics per
 * Carlos's 2026-12-30 amendment — the one narrow clean-room exception.
 * Nothing else is carried over; this module is written from the ODE.
 *
 * Model: demand (%) -> three first-order lags in series, tau = 0.55 s
 * each (mean lag 1.65 s, no true deadtime; the stem creeps almost
 * immediately, gathers speed, then eases in) -> stem slew cap 10 %/s.
 * Demand and stem are clamped to 0-100 %. All lag stages initialise at
 * the starting stem position, so a fresh actuator is at steady state.
 *
 * Integration: each lag stage advances by its exact exponential under
 * held demand, so the response is independent of the caller's dt
 * (within the slew cap's own discretisation). Canonical units in,
 * canonical numbers out; no UI, no formatting.
 */

export const ACTUATOR_LAGS = 3;
export const ACTUATOR_LAG_TAU_S = 0.55;
export const ACTUATOR_MEAN_LAG_S = ACTUATOR_LAGS * ACTUATOR_LAG_TAU_S; // 1.65 s
export const STEM_SLEW_PCT_PER_S = 10;
export const DEMAND_MIN_PCT = 0;
export const DEMAND_MAX_PCT = 100;

export interface ActuatorState {
  /** Internal lag-stage positions, %. */
  lagPct: [number, number, number];
  /** Actual stem position, %. This is what the process sees. */
  stemPct: number;
  /** True when the slew cap, not the lag, limited the last step. */
  rateSaturated: boolean;
}

const clampPct = (v: number): number =>
  Math.min(DEMAND_MAX_PCT, Math.max(DEMAND_MIN_PCT, v));

export function createActuator(stemPct: number): ActuatorState {
  if (!Number.isFinite(stemPct)) {
    throw new RangeError(`stemPct must be finite, got ${stemPct}`);
  }
  const stem = clampPct(stemPct);
  return { lagPct: [stem, stem, stem], stemPct: stem, rateSaturated: false };
}

/**
 * Advance the actuator by dtS seconds under a held demand.
 * Mutates and returns `state`. Throws on non-finite input rather than
 * letting NaN into the process (INV-03: zero NaN on rapid drag — the
 * UI boundary sanitises pointer input; the solver fails loud).
 */
export function stepActuator(
  state: ActuatorState,
  demandPct: number,
  dtS: number,
): ActuatorState {
  if (!Number.isFinite(demandPct) || !Number.isFinite(dtS) || dtS < 0) {
    throw new RangeError(
      `demandPct and dtS must be finite with dtS >= 0, got demand=${demandPct} dt=${dtS}`,
    );
  }
  if (dtS === 0) return state;

  let x = clampPct(demandPct);
  const k = 1 - Math.exp(-dtS / ACTUATOR_LAG_TAU_S);
  for (let i = 0; i < ACTUATOR_LAGS; i++) {
    state.lagPct[i] += (x - state.lagPct[i]) * k;
    x = state.lagPct[i];
  }
  const maxMove = STEM_SLEW_PCT_PER_S * dtS;
  const wanted = x - state.stemPct;
  state.rateSaturated = Math.abs(wanted) > maxMove;
  state.stemPct = clampPct(
    state.stemPct + Math.min(maxMove, Math.max(-maxMove, wanted)),
  );
  return state;
}
