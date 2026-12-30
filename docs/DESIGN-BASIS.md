# Design Basis — UC CHE Hands-On (pure solvers; M2 telemetry update 2026-12-30)

All constants live in `DESIGN` (`src/solver/units.ts`); this document records
them, the equations, steady states, disturbance schedules, and the simulated
difficulty evidence. Every operator demand passes through the S-curve
actuator (`src/solver/actuator.ts`: 3 × 0.55 s lags in series → 10 %/s stem
slew, clamped 0–100%). Internal substeps are a fixed 0.05 s (caller frame
rate does not change the physics; remainder is carried). Score = 10 pts/s
while PV is inside the target band, retained after a trip. Hard trips set
`tripped`/`finished` at the crossing substep; PV is never clamped.
Disturbances are seeded (mulberry32); same seed ⇒ identical schedule in
every mode, which is what makes Unit 4 a fair comparison.

## Unit 1 — The Surging Tank (90 s, level %)

- Equation: `dh/dt = 3.0·(stem/100) − q_out` (%/s). In − Out = Accumulation.
- Initial: level 45%, stem/demand 30% (inflow 0.9 %/s = base outflow, steady).
- SP schedule: 45% → 58% at **5 s** → 42% at 43 s → 54% at 65 s. Band ±3% (M2: first event at 4–5 s in every unit).
- Trips: ≥100% overflow, ≤0% run-dry.
- Seeded outflow steps (base 0.90 %/s): at 22 s +0.20…+0.38; at 52 s
  −0.30…−0.15; at 74 s +0.08…+0.22 (uniform in range, seeded).
- Steady state: stem% = 100·q_out/3.0 (30% at base outflow).
- Benchmark: constant-stem slope exact; accumulation = ∫(in−out) dt.

## Unit 2 — The Thermal Delay Loop (120 s, °C)

- Equation: plug-flow delay θ = **6.5 s** (ring buffer at substep
  resolution, exact to one substep) feeding a first-order lag τ = 18 s:
  `τ·dT/dt = Tss − T`, `Tss = 20 + 90·(stem_delayed/100) + d(t)` °C.
  Integrated by exact exponential per substep.
- Initial: 60 °C, stem/demand 44.4% (exact steady state), delay buffer
  pre-filled at 44.4% (no startup transient).
- SP schedule: 60 → 74 °C at **5 s** → 62 °C at 60 s. Band ±2 °C.
- Trip: ≥95 °C high temperature only. **No low trip (M2):** heater action alone only asymptotes to ambient 20 °C, so a low trip was unreachable; `tripLow = -Infinity` (no low bound) and copy must not promise one.
- Seeded inlet disturbance d(t): at 40 s +2…+4 °C; at 90 s −4…−2 °C.
- Steady state: T = 20 + 0.9·stem% + d. Gain 0.9 °C per heater-%.

## Units 3/4 — Runaway Exothermic CSTR (120 s, K)

Coupled mass/energy ODEs (RK2 midpoint, stem held per substep):

```
k(T)  = k0·exp(−Ea/R/T),        k0 = 1.3431e8 /s,  Ea/R = 8000 K   (k(360 K) = 0.03 /s)
dCA/dt = (CAf·f(t) − CA)/τr − k(T)·CA
dT/dt  = (Tf − T)/τr + ΔTad·k(T)·CA − β·(stem/100)·(T − Tc)
```

- τr = V/q = 60 s; CAf = 1.0 mol/L; Tf = 320 K; Tc = 300 K;
  ΔTad = 150 K·L/mol (adiabatic rise per mol/L reacted);
  β = 0.031349 /s, chosen so the operating point is an exact steady
  state at stem = 50%: β = [ΔTad·k·CA + (Tf−T)/τr] / [0.5·(T−Tc)].
- Operating point: T = 360 K, CA = 1/(1+60·0.03) = 0.3571 mol/L
  (64% conversion), stem/demand 50%. Derivatives there are ~0 (tested).
- **Open-loop unstable**: Jacobian eigenvalues at the operating point are
  approximately +0.026 /s and −0.006 /s (e-folding ≈ 39 s; tested
  numerically). Multiplicity note: at stem ≥ ~55% the hot steady states
  annihilate (saddle-node) and only the quenched steady state remains —
  over-cooling is a real failure mode, not a safe default.
- SP schedule: 360 K → 364 K at 55 s. Band ±3 K.
- Trips: ≥382 K thermal runaway; ≤338 K quench.
- Seeded feed-concentration factor f(t): 1.0, then at **5 s** +0.13…+0.20;
  at 50 s −0.19…−0.11; at 85 s +0.06…+0.14 (M2 boss-fight tightening:
  first hit 15 s earlier and slightly larger; attentive human still
  survives, do-nothing trips at ~44 s instead of ~60 s).
- Benchmark: simulated steady state at stem 45% matches bisection
  root-find of the algebraic equations within 0.5% (tested).

## Unit 4 controllers (same CSTR, same seed/disturbances)

- **PID** (`controllers.ts`): reverse-acting (hot ⇒ more coolant),
  Kp = 8 %/K, Ki = 0.5 %/(K·s) (τI = Kp/Ki = 16 s), Kd = 4 %/(K/s), bias 50%,
  derivative on measurement (filtered, τf = 1 s; SP step = no kick),
  anti-windup by conditional integration + integral clamp, sampled 0.25 s.
- **MPC**: receding-horizon optimisation every 1.0 s over a 30 s horizon
  (0.5 s prediction steps, RK2), 6 move blocks, deterministic coordinate
  descent (step sizes 20/10/5/2.5/1.25%, ≤61 candidate evaluations per
  call — bounded compute). Prediction model = the nonlinear CSTR +
  actuator lag/slew; demand constrained 0–100% by construction;
  temperature safety constraint as a steep barrier inside the trip lines
  (500·excess² beyond trip∓4 K) plus band shaping beyond ±2 K and move
  suppression 0.002·Δmove². **Disclosed advantage**: MPC previews the
  seeded feed disturbances and the SP schedule; PID and the human do not.

## Difficulty evidence (scripted strategies, seed 1 unless stated)

Scripted "human" = proportional adjustment every 2 s (U1: demand =
34+4·(SP−PV); U2: feedforward bias + 1.2·(SP−PV); U3/U4: 50+3·(PV−SP)).
These are calibration probes, not student predictions.

| Run | Score | Outcome |
|---|---|---|
| U1 do-nothing | 67/900 | survives, mostly out of band |
| U1 human P | 497/900 | no trip — winnable |
| U2 do-nothing | 452/1200 | |
| U2 gentle (Kp 1.2) | 621/1200 | correct-and-wait wins |
| U2 aggressive (Kp 5) | 155/1200 | self-inflicted oscillation |
| U3 do-nothing | 242/1200 | **trips runaway at ~44 s** (hard, not instant) |
| U3 panic bang-bang (1 s) | 663/1200 | survives, poor score |
| U3 attentive human P (Kp 4) | 877/1200 | survives |
| U4 human P (Kp 4, seed 1) | 877/1200 | |
| U4 PID (seeds 1/2/3/7) | 1150/1152/1145/1159 | r6 retune Kp8/Ki0.5/Kd4: rejects each feed step back into band, never trips, ~5 s out of band |
| U4 MPC (seeds 1/2/3/7) | 1200/1200/1200/1200 | ≥ PID on every seed tested |

## Tests

`tests/solver_benchmarks.test.ts` (INV-02 analytical steady states/step
responses ≤0.5%, delay exact to substep, CSTR root-find, instability,
seed reproducibility, dt-independence, difficulty),
`tests/controller_benchmarks.test.ts` (INV-05 PID anti-windup/derivative
on measurement, MPC constraints/determinism/bounded evals, MPC ≥ PID),
`tests/safety_trip.test.ts` (INV-04 hard trips, no PV clamping, scoring).
Solver/controller/trip tests plus M2 telemetry tests (pipe profile, heat-rate balance, MPC trajectory, debrief metrics, fresh-seed timing).

## M2 telemetry & seeds (2026-12-30)

Additive `UnitState` fields (null where not applicable):
U1 `inflowRatePctPerS`, `outflowRatePctPerS`, `netAccumulationPctPerS`
(= inflow − outflow = dh/dt). U2 `pipeProfilePct`: 8 mean-stem-% slices
of the actual delay buffer, heater inlet → sensor outlet (slice 0
freshest, slice 7 about to be sensed). U3/U4 `caMolPerL`,
`conversionPct` (vs actual feed concentration), `heatGenKPerS`
(= ΔTad·k·CA), `heatRemKPerS` (total removal = coolant +
(T−Tf)/τr; equals heatGen at thermal steady state),
`coolantHeatRemKPerS`, `disturbanceActive` (all units: seeded
disturbance off nominal). U4 MPC `predictedTrajectory`:
`{tS offset, pv K}` 0–30 s from the optimised MPC rollout, refreshed
each MPC step; null in manual/PID. Debrief (all units):
`valveTravelPct` (cumulative |Δstem|), `closestTripMargin` (PV units),
`peakOvershoot` (max excursion beyond the band, PV units),
`causalDiagnosis` (deterministic string at finish/trip, null before).

Seeds: seed 1 is the benchmark schedule (nominal step times). Other
seeds deterministically vary disturbance magnitudes **and** step timing
(first step ±1 s, later ±4 s); same seed always reproduces exactly,
including across Unit 4 modes.
