# M1 interface contract (frozen for Wave 1 tracks, 2026-12-30)

Tracks build against this contract only. Changes need coordinator sign-off.

## Pure solver (`src/solver/`, UI-free, SI-ish canonical units, no DOM imports)
Existing: `actuator.ts` — `createActuator(stemPct)`, `stepActuator(state, demandPct, dtS)`,
constants `ACTUATOR_LAG_TAU_S=0.55`, `STEM_SLEW_PCT_PER_S=10`. Do not change its behaviour.

`units.ts` exports:
- `type UnitId = 1 | 2 | 3 | 4`
- `interface UnitState { unit: UnitId; tS: number; durationS: number; pv: number; sp: number;
  pvUnit: string; demandPct: number; stemPct: number; inSpec: boolean; score: number;
  tripped: boolean; tripReason: string | null; finished: boolean; mode: string;
  bandLow: number; bandHigh: number; tripLow: number; tripHigh: number; message: string }`
  (extra internal fields allowed; UI reads only these)
- `createUnit(unit: UnitId, seed?: number, mode?: string): UnitState`
  Unit 4 modes: `"manual" | "pid" | "mpc"`. Default seed 1. Same seed ⇒ identical disturbances.
- `stepUnit(state: UnitState, demandPct: number, dtS: number): UnitState`
  Advances in substeps ≤ 0.05 s internally. Demand ignored in Unit 4 pid/mpc modes.
  Hard trips set `tripped`, `finished`, `tripReason` immediately; never clamp PV to hide a trip.
  Score = time-in-spec points (10 pts/s in band), retained after a trip.
- `UNIT_INFO: Record<UnitId, { title: string; subtitle: string; pvLabel: string; controlLabel: string; briefing: string }>`
- `DESIGN` — frozen design-basis constants per unit (for docs/tests).

`controllers.ts` exports:
- `createPid(cfg)`, `stepPid(pid, pv, sp, dtS): number` (demand %, anti-windup by clamping/conditional integration, derivative on measurement)
- MPC used by Unit 4: real receding-horizon optimisation over the nonlinear CSTR model,
  actuator 0-100% + lag/slew in the prediction model, temperature safety constraint,
  deterministic, bounded compute. Export `createMpc(...)`, `stepMpc(...)` with documented shapes.

Physics (design basis, Track 1 tunes constants to hit these behaviours and records them in `docs/DESIGN-BASIS.md`):
- U1 Surging Tank: level %, inflow valve (S-curve actuator), outflow disturbance steps (seeded),
  SP steps, band ±3%, trips at 100% overflow / 0% run-dry, 90 s.
- U2 Thermal Delay Loop: heater %, plug-flow transport delay 5-8 s (state the value), first-order
  thermal lag, SP steps, band ±2 °C, high-temp trip, 120 s.
- U3 Runaway CSTR: coupled conversion/temperature ODEs, Arrhenius kinetics, coolant valve,
  SP temperature, band ±3 K, runaway trip high / quench trip low, 120 s, seeded feed disturbance.
  Manual control must be genuinely hard (open-loop unstable operating point) but not instant death.
- U4 Showdown: same CSTR, same seed/disturbances, manual vs PID vs MPC, 120 s each.

Benchmarks (INV-02): analytical steady states + step responses within 0.5% where analytical;
delay transport exact to one substep; CSTR steady state vs root-find of the algebraic equations.

## Sync seam (`src/sync/classroomSync.ts`)
Pure interface + no-op local adapter only. No teacher panel, no backend, no network.
Exports `ClassroomSync` interface and `createLocalSync(): ClassroomSync` with
`join(pseudonym)`, `reportScore(unit, score)`, `onDisturbance(cb)`, `dispose()` — all local/no-op.

## UI (`index.html`, `src/ui/`, build to `dist/`)
- Shared shell, one token file. Palette: #E00122, #000000, #FFFFFF, #F8FAFC, #15803D, #D97706 only
  (plus neutral greys derived from black/white). Inter/system-ui. No logo.
- HUD: unit switcher 1-4, timer, time-in-spec score, safety status pill.
- Left: animated SVG process mimic per unit. Centre: strip-chart canvas, emerald target band,
  crimson trip lines, PV + SP traces. Bottom: operator deck — slider demand vs actual stem
  (shaded stem catch-up), demand/stem readouts.
- Unit 4: mode selector Manual/PID/MPC + on-screen disclosure of MPC model/preview advantage.
- Start/Pause/Reset per unit; gated controls aria-disabled with visible reason, never dead.
- `data-calc-status="ready"` on root once first frame rendered; zero NaN readouts ever.
- Responsive 1280x720 and desktop; no page scroll at 1280x720.
- Build: `npm run build` strips TS types (node:module stripTypeScriptTypes) into `dist/`;
  `index.html` loads `dist/ui/app.js`. No external network assets.

## Harness (`harness/`, `tests/ux_regression.spec.ts`)
- `harness/01_FIX_LEDGER.json`: defect ledger, entries keyed by (surface_id, defect_class)
  with 2-touch hysteresis fields (touches, status, severity, regression_id).
- `harness/role1_capture.py`: Playwright (python) Role 1a captures 1280x720 + desktop per unit,
  waits for `data-calc-status="ready"`, asserts zero NaN text; Role 1b stress probes
  (rapid slider drags, extreme inputs, unit backtrack, pause/resume) non-blocking report.
  Captures to `harness/captures/` (gitignored PNGs + contact sheet html).
- `tests/ux_regression.spec.ts`: node:test regression ratchet — DOM contract, palette tokens,
  no-logo, ledger closed entries each carry a regression check.
