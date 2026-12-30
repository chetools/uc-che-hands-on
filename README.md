# UC CHE Hands-On

A 4-unit process-control competition for UC chemical-engineering students.
Branch A: UI + executable physics. Tier 3.

Lobby / Join Class → Unit 1 The Surging Tank → Unit 2 The Thermal Delay
Loop → Unit 3 The Runaway Exothermic Reactor → Unit 4 Human vs. Machine
Showdown (Manual vs. PID, then vs. constrained MPC) + class leaderboard.

**Sequencing (2026-12-30):** student feel first — each unit is built and
judged from the student perspective before any teacher panel, leaderboard,
or multi-device sync is connected. The architecture keeps a sync seam;
nothing syncs yet.

**Physics honesty:** all ODE integrators, delay buffers, PID, and MPC live
in a pure, UI-free solver module (`src/solver/`, canonical SI in/out,
formatting only at the render boundary). Hard safety trips end runs; they
are never clamped away. Operator controls use S-curve actuator dynamics
(3 × 0.55 s lags in series → 10 %/s stem slew) — see `AMENDMENTS.md`.

**Style:** UC palette (#E00122 crimson, #000000 black, #FFFFFF surfaces),
Inter/system-ui, strictly no UC logo.

## Documents
- `NORTH_STAR.md` — frozen spec as received (locks append-only, withheld from blind auditors)
- `AMENDMENTS.md` — dated amendments, incl. the narrow S-curve clean-room exception
- `WORKFLOW.md` — acceptance battery, pattern, stopping rules
- `STEP0-PLAN.md` — Step 0 plan and open decisions

## Checks
```sh
npm test                  # solver benchmark/invariant tests (node:test)
npm run check:clean-room  # no prior-codebase references in src/
```
