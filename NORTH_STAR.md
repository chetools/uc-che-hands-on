# NORTH STAR — UC CHE Hands-On | Branch: A (UI + Executable Physics) | Tier: 3

Received from Carlos, 2026-12-30 13:07 EST. Frozen as received; changes append, never silently edit locks.

## END_TO_END_ARC (4-Unit Competition Progression)
- Start (Lobby / Join Class)
  -> Unit 1: The Surging Tank (Manual Level Control & Dynamics; In - Out = Accumulation, valve lag, overflow/run-dry trips)
  -> Unit 2: The Thermal Delay Loop (Dead Time & Overcorrection; 5-8 s transport delay, self-inflicted oscillation)
  -> Unit 3: The Runaway Exothermic Reactor (Coupled CSTR Instability; Arrhenius thermal runaway vs quench — "humanly impossible")
  -> Unit 4: Human vs. Machine Showdown (Manual vs. PID, then Manual/PID vs. Modern Constrained MPC + Class Leaderboard)
  -> Exit Criteria: 0 P0/P1 UX defects, 100% physics/solver assertions green, Cross-Unit Continuity Audit PASS.
- Stakeholder Views: Student Operator View + Live Teacher Control Panel (unit unlock, synchronized disturbances, live leaderboard).

## DO_NOT_DUMB_DOWN_INVARIANTS (Pure UI-Free Solver Module + Automated Numeric Tests)
- INV-01 (Pure Solver Separation): All ODE integrators, delay buffers, PID, and MPC solvers live in a UI-free module (canonical SI units in -> canonical numbers out). Formatting/rounding occurs strictly at the render boundary. -> Check: unit test suite + static import check.
- INV-02 (Mass & Energy Conservation): Unit 1 tank balance, Unit 2 plug-flow delay transport, and Unit 3 coupled CSTR mass/energy ODEs match analytical steady-state and step-response benchmarks within <= 0.5% tolerance. -> Check: solver_benchmarks.test.ts.
- INV-03 (Authentic S-Curve Actuator Dynamics): Operator controls apply a smooth, monotonic, bounded S-curve response curve (no sudden jumps, zero NaN on rapid drag, preserves full physical control authority). -> Check: actuator_scurve.test.ts.
- INV-04 (Real Hard Safety Trips): Exceeding tank overflow/run-dry or CSTR runaway limits immediately triggers a hard safety trip and ends the run (never silently clamped or softened to keep charts pretty). -> Check: safety_trip.spec.ts.
- INV-05 (Authentic PID & Constrained MPC): Unit 4 PID uses real proportional-integral-derivative terms with anti-windup; MPC solves a real receding-horizon optimization respecting actuator and safety constraints (no scripted fake trajectories). -> Check: controller_benchmarks.test.ts + Role 6 Domain-Expert Auditor.

## TAXONOMY (Frozen surface_id List for 2-Touch Hysteresis)
- [global_chrome, lobby_join, process_mimic, trend_chart, operator_controls, competition_hud, teacher_panel]
- Defect Classes: {gating, layout, copy, sync, domain}

## SETTLED_DESIGN_LOCKS (Append-Only; Invisible to Role 2 Blind Auditors)
- LOCK-001: Hard safety trips (overflow/runaway ends run with dramatic alarm) + time-in-spec points OVER continuous IAE-only timer BECAUSE students must viscerally feel when manual control fails.
- LOCK-002: Live Teacher Control Panel (unlock units, fire synced disturbances, project leaderboard) OVER solo-only mode BECAUSE this is a live classroom competition.
- LOCK-003: Two-step Unit 4 finale (Manual vs. PID, then vs. Modern MPC) OVER MPC-only BECAUSE students should see both industrial PID and predictive MPC.
- LOCK-004: UC-style palette (#E00122 crimson, #000000 black, #FFFFFF crisp surfaces) and clean sans-serif typography (Inter/system-ui) with STRICTLY NO UC LOGO OVER generic colors or branded logos BECAUSE Carlos specified clean UC styling without institutional logo usage.
- LOCK-005: Smooth S-curve response behavior on operator controls OVER linear raw slider response BECAUSE Carlos specifically wants tactile S-curve control feel (implemented cleanly from first principles; zero MOETERM inspection).
- LOCK-006: Full AI creative autonomy on UI layout and experience OVER pre-specified wireframes, verified via Branch A Playwright + Blind Student/Teacher/Domain Auditors + Cross-Unit Continuity Audit.

## 5-MINUTE PROCESS PREMORTEM GUARDRAILS (UC CHE HANDS-ON SPECIFIC)
1. Mid-Compute Screenshot Flakiness -> Step 0 Capture-Readiness Gate waits for settled DOM, active canvas/SVG chart frames, and data-calc-status="ready" (zero NaN readouts) before spawning Role 2.
2. Live Teacher-Student Sync Races -> Role 1b Stress Probes automatically fire a Teacher disturbance + unit unlock while Student is mid-drag on S-curve controls and verify both views stay synced.
3. Multi-Unit Visual Drift -> Outer-Loop Shared Shell enforces one CSS token file + shared chrome component across Units 1-4, verified by a final blind Cross-Unit Continuity Auditor comparing all 4 units side-by-side.
4. S-Curve Input Edge Cases -> Role 1b Stress Probes sweep rapid min/max drags, double-clicks, and browser-tab pause/resume to ensure zero runaway dt spikes or stuck safety alarms.
5. Clean-Room Contamination -> Zero reads, imports, or references to any existing midterm/MOETERM repository or file.
