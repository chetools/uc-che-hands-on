# WORKFLOW — UC CHE Hands-On, Branch A (UI + Executable Physics), Tier 3

Frozen spec: `NORTH_STAR.md` (received 2026-12-30 13:07 EST). Locks append-only; invisible to Role 2 blind auditors.
Clean-room: zero reads/imports/references to any existing midterm/MoeTerm repository or file (guardrail 5). Enforce by grep checker, not prose alone.

## Outcome
Lobby/Join -> Unit 1 Surging Tank -> Unit 2 Thermal Delay Loop (5-8 s dead time) -> Unit 3 Runaway Exothermic CSTR -> Unit 4 Manual vs PID, then vs constrained MPC + class leaderboard. Student Operator View + Live Teacher Control Panel (unlock, synchronized disturbances, leaderboard).

## Acceptance battery (defined before building)
Deterministic first:
- INV-01 pure solver: static import check (solver module imports no UI/DOM), SI in/out, formatting only at render boundary.
- INV-02 `solver_benchmarks.test.ts`: tank / plug-flow delay / coupled CSTR vs analytical steady-state + step response, <=0.5%.
- INV-03 `actuator_scurve.test.ts`: smooth, monotonic, bounded, endpoints exact (full authority), zero NaN on rapid drag sweep.
- INV-04 `safety_trip.spec.ts`: overflow / run-dry / runaway trip immediately, end run, never clamp.
- INV-05 `controller_benchmarks.test.ts`: real PID + anti-windup; real receding-horizon MPC respecting actuator + safety constraints; no scripted trajectories. Plus Role 6 Domain-Expert Auditor.
- Palette/no-logo checker: tokens #E00122/#000000/#FFFFFF, Inter/system-ui, no UC logo asset/reference.
- Clean-room checker: grep for forbidden repo names/imports in source + build output.
- Seeded reproducibility: same seed + same inputs -> identical disturbance sequence and scores (fair Unit 4 comparison).
- dt/pause guard: tab pause/resume and rapid drag produce no dt spike, no NaN, no stuck alarm (Role 1b).
- Capture-readiness: settled DOM, active chart frames, `data-calc-status="ready"`, zero NaN readouts before any Role 2 capture.
- Sync race probe: teacher disturbance + unlock fired while student mid-drag; both views stay synced (Role 1b).
- Browser: Playwright click-through every control in every state (no dead buttons; gated = aria-disabled + visible reason), layout-stability sampling, Firefox slider render check. Heavy Playwright/Monte Carlo on nvidia4060, overflow lg-laptop, uv only.
Judgment layer (after deterministic green): Blind Student / Teacher / Domain auditors (Role 2, locks withheld), Cross-Unit Continuity Audit side-by-side, Carlos playtest for S-curve feel + difficulty (auditors cannot judge tactile feel).

Exit: 0 P0/P1 UX defects, 100% physics/solver assertions green, Cross-Unit Continuity Audit PASS. Bounded audit: clean = tests pass + 0 blockers + 0 majors; minors to backlog; max 2 full rounds per milestone, checkpoint counts each round.

## Bottleneck / pattern
Breadth (4 units + teacher panel + solver + sync) with a hard dependent core (shared shell + pure solver + sync contract first). Pattern: Teamwork outer loop, Swarm inside each milestone once the core contracts freeze. Single-agent only for Step 0 design-basis drafting (dependent chain).
Speed objective: parallelise unit builds + audits once shell/solver/sync contracts are frozen; never parallelise across an unfrozen seam.

## Round freeze / stopping
Round 0 = Step 0 only (design basis + contracts + capture gate). No unit UI built against unfrozen physics/scoring/sync parameters. Mid-round requirements -> backlog below. Stop/report at each milestone gate with counts + continue/stop recommendation.

## Status 2026-12-30 13:17 EST
Step 0 started in a fresh local git repository (public repo `chetools/uc-che-hands-on`). Carlos's sequencing: student feel first per unit, teacher/leaderboard/sync connected after. S-curve dynamics copied exactly from current MoeTerm behaviour under the narrow amendment in `AMENDMENTS.md`; everything else fresh, Gemini guidelines to govern design. First code: pure solver actuator (`src/solver/actuator.ts`) + INV-03 tests 7/7 green + clean-room checker green. No UI yet — awaiting Gemini guidelines before design work.

## Open decisions blocking Step 0 freeze (see STEP0-PLAN.md)
1. ~~Sync reality~~ DECIDED 2026-12-30: sync later; student feel first, teacher/leaderboard after. Keep a sync seam, build no sync yet.
2. Unit 4 plant: same Unit 3 CSTR (recommended, fair seeded rematch) vs Unit 2 delay loop vs new plant.
3. S-curve meaning: static slider-position -> valve mapping vs temporal actuator lag, or both composed.
4. Devices/viewports + class size; names vs pseudonyms (no student PII by default).
5. Repo/hosting target and stack; whether a Tier 3 harness brief (Roles 1a/1b/2/6, 2-touch hysteresis) already exists to follow.

## Backlog
- (empty)

## M1 status 2026-12-30
M1 student-feel build complete on `feat/m1-student-feel`, fast-forwarded to main: pure solvers Units 1-4 + PID/MPC, shared shell UI, sync seam stub, Tier 3 harness. Gates: 58/58 tests, clean-room PASS, Role 1a 8/8 + Role 1b 4/4 on nvidia4060. Blind audit round 1 P0=0/P1=16/P2=10, all P1 fixed + ratcheted (UC-001..016); blind re-audit P0=0/P1=16/P2=12, all P1 fixed in a targeted third pass (UC-017..032, deviation from 2-pass cap recorded in the M1 return) and verified by recapture + coordinator inspection; no third blind round per bounded-audit rule, residual P2s backlogged. Next: Carlos playtest for feel/difficulty; teacher panel/leaderboard/sync after.
