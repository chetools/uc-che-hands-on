/**
 * UC CHE Hands-On — shared student shell for Units 1-4.
 * Consumes only the frozen solver contract (createUnit/stepUnit/UNIT_INFO)
 * and the sync seam. All formatting/rounding happens here, at the render
 * boundary; the solver stays pure. No external assets.
 */
import { createUnit, stepUnit, UNIT_INFO, DESIGN } from "../solver/units.ts";
import type { UnitId, UnitState } from "../solver/units.ts";
import { createLocalSync } from "../sync/classroomSync.ts";

type Phase = "idle" | "running" | "paused" | "finished";
interface Point { t: number; pv: number; sp: number; demand: number; stem: number }
interface Ghost { mode: "pid" | "mpc"; points: { t: number; pv: number }[]; score: number; tripped: boolean }

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const sync = createLocalSync();

let unit: UnitId = 1;
let mode = "manual";
let phase: Phase = "idle";
let state: UnitState = createUnit(unit, 1, mode);
let demand = state.demandPct;
let history: Point[] = [];
let ghosts: Ghost[] | null = null;
let reported = false;
let lastTs = 0;
/* M2 cockpit state */
let speed = 1;
let seedMode: "benchmark" | "fresh" = "benchmark";
let currentSeed = 1;
let muted = false;
let stage2Unlocked = false;
let scorecardDismissed = false;
let prevInSpec = true;
let prevDisturbance = false;
let audioCtx: AudioContext | null = null;
let practice = false; // rehearsed run: paused, speed != 1x, or reset after finish on same seed
let practiceNotice = ""; // explains the scored -> practice demotion in the banner/hint
let streakS = 0; // current continuous in-spec streak, seconds

const MISSION: Record<UnitId, string> = {
  1: "Mission: keep level in the green band — brake early. Beat par.",
  2: "Mission: hold outlet in band — correct once, then wait. Beat par.",
  3: "Mission: hold the band as setpoint steps 360 to 364 K. Beat par.",
  4: "Mission: hold the band 360→364 K — beat PID (it sees error only).",
};
const OBJECTIVE =
  "\nScoring objective: time-in-band only (10 pts/s), minus a 100 pt penalty if you trip (trip also forfeits the remaining run; score floored at 0 — the scorecard shows gross − penalty = final). Valve travel and overshoot are reported on the scorecard but unscored, so slamming the valve is free in points and costly only through the physics.";
/* Attainable par = scripted attentive-human benchmark, seed 1
   (docs/DESIGN-BASIS.md difficulty evidence). The theoretical max
   (duration x 10) needs every second in band including SP steps and
   disturbance hits, so the surface shows par, not the unattainable max. */
const PAR_PTS: Record<UnitId, number> = { 1: 497, 2: 621, 3: 877, 4: 877 };
const parText = (unit: UnitId, maxPts: number): string =>
  `\nPar ~${PAR_PTS[unit]} pts = scripted attentive-human benchmark (seed 1) — the attainable target (tick on the score bar). Theoretical max ${maxPts} pts (every second in band, including setpoint steps) is shown here only, not as the surface target.`;
const PRACTICE_TEXT =
  "\nAttempt rules: a scored attempt is 1× speed, no pause, first attempt on the seed, drawer closed once running (reading it before Start is free). Pausing, 2×/4× speed, opening the drawer mid-run, or repeating the same seed makes it practice. Scored ranking redraws the seed — rehearsed runs don't count, so memorising benchmark seed #1 cannot buy a ranking score. Benchmark seed = same disturbances for every driver (fair comparison); fresh seed = new disturbances each reset.";
const DRAWER: Record<UnitId, string> = {
  1: "Under the hood: dh/dt = inflow − outflow (accumulation). Inflow = 3.0 %/s × stem/100 (inflow gain 0.030 %/s per stem-%; stem 30 % ⇒ 0.90 %/s). Outflow is level-independent (no sqrt(h) term — a pumped/controlled outflow, not gravity drain): base 0.90 %/s with seeded outflow steps in the ranges +0.20…+0.38, −0.30…−0.15 and +0.08…+0.22 %/s (exact times/magnitudes are not shown; opening this drawer once running reclassifies a scored attempt as practice); the mimic shows the live disturbance magnitude Δout. Demand reaches the stem through three 0.55 s lags + 10 %/s slew (mean lag 1.65 s). SP schedule 45→58 % at 5 s →42 % at 43 s →54 % at 65 s (future band outlined on the chart — schedule known to you). Band = setpoint ±3 %; trips 0 % / 100 %." + OBJECTIVE + parText(1, 900) + PRACTICE_TEXT,
  2: "Under the hood: plug-flow transport dead time θ = 6.5 s feeding a first-order lag τ = 18 s: τ·dT/dt = Tss − T, Tss = 20 + 90 × power/100 + disturbance (°C). Inlet/ambient temperature 20 °C; heater gain 90 °C at full power = 0.9 °C per heater-% (44.4 % holds 60 °C). Seeded inlet disturbances in the ranges +2…+4 °C and −4…−2 °C (exact times/magnitudes not shown); the mimic shows the live magnitude Δinlet. Delay accounting: heater actuator lag ~1.65 s mean sits before the pipe; the 6.5 s transport dead time is pipe only — total ~8.15 s before the sensor first responds. Holding 74 °C needs (74−20)/0.9 = 60 % power at steady state (before disturbances). SP schedule 60→74 °C at 5 s →62 °C at 60 s (future band outlined — known to you). Band ±2 °C. No low trip — heater off cools toward 20 °C ambient; only high trip 95 °C ends run (cold costs score, not safety). Pipe slices show the real delay buffer, heater inlet → sensor; slice colour is the heater power in transit." + OBJECTIVE + parText(2, 1200) + PRACTICE_TEXT,
  3: "Under the hood: coupled CSTR ODEs dCA/dt = (CAf·f − CA)/τr − k(T)·CA and dT/dt = (Tf − T)/τr + ΔTad·k(T)·CA − β·(stem/100)·(T − Tc), with k(T) = k0·exp(−Ea/R/T), k0 = 1.3431e8 /s, Ea/R = 8000 K (k(360 K) = 0.03 /s), ΔTad = 150 K·L/mol, τr = 60 s, CAf = 1.0 mol/L, Tf = 320 K, Tc = 300 K, β = 0.031349 /s scaled linearly by stem/100 (stem 50 % ⇒ β/2). Actuator: demand → three 0.55 s lags → 10 %/s stem slew, clamp 0–100 %. Operating point 360 K, CA = 0.357 mol/L, stem 50 % is open-loop unstable (eigenvalue +0.026 /s). Conversion is vs the actual disturbed feed: conv = 1 − CA/(CAf·f), so a feed step moves conversion even before CA responds. Seeded feed factor f steps in the ranges +0.13…+0.20, −0.19…−0.11 and +0.06…+0.14 (exact times/magnitudes not shown); mimic shows live Δf. SP 360→364 K at 55 s (future band outlined — known to you). GEN = ΔTad·k·CA (K/s). REM bar is split: jacket cooling β·(stem/100)·(T−Tc) plus feed sensible heat (T−Tf)/τr carried out by flow; GEN = REM means dT/dt ≈ 0. Band ±3 K; trips 382 K runaway / 338 K quench." + OBJECTIVE + parText(3, 1200) + PRACTICE_TEXT,
  4: "Under the hood: same CSTR ODEs as Unit 3 — dCA/dt = (CAf·f − CA)/τr − k(T)·CA, dT/dt = (Tf − T)/τr + ΔTad·k(T)·CA − β·(stem/100)·(T − Tc), k(T) = k0·exp(−Ea/R/T), k0 = 1.3431e8 /s, Ea/R = 8000 K, ΔTad = 150 K·L/mol, τr = 60 s, Tf = 320 K, Tc = 300 K, β = 0.031349 /s × stem/100, actuator three 0.55 s lags + 10 %/s slew. Conversion vs actual disturbed feed CAf·f. REM = jacket cooling + feed sensible heat (split bar). \nWho sees what: human sees T, CA, GEN/REM, disturbance flag + live magnitude, SP schedule; PID sees temperature error only; MPC sees exact model + CA/T/actuator state + feed preview. \nRules: finish a Stage 1 run you drive to unlock Stage 2; a PID-drive run is a demonstration and does not unlock; the MPC predicted path is shown only while the MPC drives, never during your run. \nPID reproducibility: u = 50 + Kp·e + Ki·∫e dt + Kd·dT/dt, e = T − SP, Kp 3.5 %/K, Ki 0.045 %/(K·s), Kd 2.0 %/(K/s), sample 0.25 s, derivative on measurement through a first-order filter τf = 1.0 s (a = dt/(τf+dt), no setpoint kick), initial integral 0, bias 50 %, derivative filter initialised 0; anti-windup = conditional integration (freeze while saturated and error drives deeper) + integral clamp |integral| ≤ 100/|Ki| ≈ 2222 K·s. \nMPC reproducibility: 30 s horizon, 0.5 s RK2 prediction steps, 6 move blocks of 5 s, re-optimised every 1 s by deterministic coordinate descent (step sizes 20/10/5/2.5/1.25 %, warm-started, ≤61 evaluations); cost per step = err² + 40·max(0,|err|−2)² + 500·(barrier excess beyond trip∓4 K)², plus move suppression 0.002·Δmove²; no terminal cost; demand constrained 0–100 %; prediction includes actuator lag/slew; perfect measurement (exact CA, T, actuator state), exact model (prediction = plant equations), zero compute delay (optimised demand applies in the same 1 s interval). \nFeed preview: an analyzer measuring feed concentration upstream with transport time ≥ the 30 s horizon, so the MPC knows the exact future feed factor f(t) and SP schedule over the full horizon; you and the PID get no preview. \nBenchmark traces reveal only to elapsed time; pace chips show score-so-far, final scores at finish. \nScoring objective: your score is time-in-band only (10 pts/s) minus 100 if you trip (floored at 0), valve travel/overshoot reported unscored; the MPC minimises temperature error + move penalty — not the identical objective — while the PID is tuned for tracking, so neither opponent optimises your exact score." + parText(4, 1200) + PRACTICE_TEXT,
};

/* Web Audio cues: created only after a user gesture, headless-safe. */
function ensureAudio(): void {
  if (audioCtx || muted) return;
  try {
    const AC = window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AC) audioCtx = new AC();
  } catch { audioCtx = null; }
}
function blip(freq: number, seconds = 0.09): void {
  if (muted || !audioCtx) return;
  try {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.05;
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(); osc.stop(audioCtx.currentTime + seconds);
  } catch { /* audio is a cue, never a blocker */ }
}

const finite = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);
const fmt = (v: number, digits: number, suffix = ""): string => {
  if (!Number.isFinite(v)) return "—";
  const text = v.toFixed(digits);
  // Negative zero is a formatting artefact: "-0.00" reads as a real sign.
  return `${parseFloat(text) === 0 ? (0).toFixed(digits) : text}${suffix}`;
};
const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, finite(v, lo)));

/* ---------------- Operator-deck vocabulary per unit ----------------
   A heater is not a valve: Unit 2 speaks commanded vs actual power.
   Coolant units state the reverse action where the hand is. */

interface DeckCopy {
  demandLabel: string; actualLabel: string; note: string;
  scaleLow: string; scaleHigh: string; aria: string; mvLabel: string;
}
const DECK: Record<UnitId, DeckCopy> = {
  1: {
    demandLabel: "Demand", actualLabel: "Stem",
    note: "Thumb = demand · shaded bar = stem lagging behind",
    scaleLow: "0% closed", scaleHigh: "100% open",
    aria: "Inflow valve demand percent", mvLabel: "Valve demand vs stem (0–100%)",
  },
  2: {
    demandLabel: "Commanded power", actualLabel: "Actual power",
    note: "Thumb = command · shaded bar = actual power lagging",
    scaleLow: "0% off", scaleHigh: "100% full power",
    aria: "Heater commanded power percent", mvLabel: "Heater command vs actual power (0–100%)",
  },
  3: {
    demandLabel: "Demand", actualLabel: "Stem",
    note: "Thumb = demand · shaded bar = stem · more coolant = colder",
    scaleLow: "0% closed · warmer", scaleHigh: "100% open · colder",
    aria: "Coolant valve demand percent — more coolant makes the reactor colder",
    mvLabel: "Coolant demand vs stem (0–100%)",
  },
  4: {
    demandLabel: "Demand", actualLabel: "Stem",
    note: "Thumb = demand · shaded bar = stem · more coolant = colder",
    scaleLow: "0% closed · warmer", scaleHigh: "100% open · colder",
    aria: "Coolant valve demand percent — more coolant makes the reactor colder",
    mvLabel: "Coolant demand vs stem (0–100%)",
  },
};

/* ---------------- Mimics (inline SVG, palette colours only) ----------------
   One drawing language across units: 5px process pipes with flow arrows,
   3px vessel outlines, 12px grey uppercase stream labels inset clear of
   every line, one bold PV value. viewBox 320x370; nothing crosses a label. */

const INK = "#000000", CRIMSON = "#E00122", EMERALD = "#15803D", AMBER = "#D97706";
const GREY = "#737373", DGREY = "#404040", LGREY = "#D4D4D4", SURFACE = "#F8FAFC", WHITE = "#FFFFFF";
// M2 r4 trace identity: one colour per driver, everywhere (chart,
// end labels/dots, pace pills, legend). You/PV blue, PID teal,
// MPC purple, SP slate. MV strip keeps demand crimson / stem amber.
const YOU_BLUE = "#1d4ed8", PID_TEAL = "#0d9488", MPC_PURPLE = "#7c3aed", SP_SLATE = "#475569";

const pipe = (d: string, colour = INK): string =>
  `<path d="${d}" fill="none" stroke="${colour}" stroke-width="5" stroke-linejoin="round"/>`;
const label = (x: number, y: number, text: string, anchor = "start", colour = GREY, size = 12, weight = 400): string =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" fill="${colour}">${text}</text>`;
/** Flow arrowhead at (x,y) pointing in direction deg (0 = right, 90 = down). */
const arrow = (x: number, y: number, deg: number): string =>
  `<path d="M -7 -6 L 8 0 L -7 6 Z" fill="${INK}" transform="translate(${x} ${y}) rotate(${deg})"/>`;

const disturbanceLamp = (x: number, y: number, name: string): string =>
  `<g id="m-disturbance" opacity="0.25"><circle cx="${x}" cy="${y}" r="6" fill="${GREY}"/>` +
  `<text x="${x + 10}" y="${y + 4}" font-size="10" font-weight="700" fill="${GREY}">${name}</text></g>`;

function valveSvg(x: number, y: number, id: string): string {
  return `<g stroke="${INK}" stroke-width="2" fill="${WHITE}">
    <path d="M ${x - 16} ${y - 11} L ${x + 16} ${y + 11} L ${x + 16} ${y - 11} L ${x - 16} ${y + 11} Z"/>
    <line x1="${x}" y1="${y}" x2="${x}" y2="${y - 26}"/>
    <path d="M ${x - 14} ${y - 26} A 14 10 0 0 1 ${x + 14} ${y - 26} Z" fill="${LGREY}"/>
  </g><text id="${id}" x="${x}" y="${y + 30}" text-anchor="middle" font-size="12" fill="${INK}">stem —</text>`;
}

function tankMimic(): string {
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Tank with inflow valve and outflow">
    ${disturbanceLamp(16, 18, "OUTFLOW DISTURBANCE")}
    <text id="m-disturbance-mag" x="306" y="22" text-anchor="end" font-size="11" font-weight="700" fill="${INK}">Δout 0.00 %/s</text>
    ${label(16, 50, "INFLOW")}
    ${pipe("M 16 84 L 205 84 L 205 114")}
    ${arrow(34, 84, 0)}${arrow(205, 108, 90)}
    ${valveSvg(76, 84, "m-valve-label")}
    <rect x="130" y="120" width="150" height="200" fill="${SURFACE}" stroke="${INK}" stroke-width="3"/>
    <rect id="m-level" x="133" y="230" width="144" height="87" fill="${EMERALD}" opacity="0.55"/>
    <line id="m-sp-line" x1="126" y1="230" x2="286" y2="230" stroke="${INK}" stroke-width="2.5" stroke-dasharray="7 5"/>
    <text id="m-sp-label" x="122" y="234" text-anchor="end" font-size="11" font-weight="700" fill="${INK}">SP 45%</text>
    <text id="m-trip-high-label" x="205" y="142" text-anchor="middle" font-size="12" font-weight="700" fill="${CRIMSON}">100% TRIP</text>
    <text id="m-pv-label" x="205" y="171" text-anchor="middle" font-size="16" font-weight="700" fill="${INK}">level —</text>
    ${pipe("M 280 290 L 302 290 L 302 320")}
    <circle cx="302" cy="302" r="10" fill="${WHITE}" stroke="${INK}" stroke-width="2.5"/>
    <text x="302" y="306" text-anchor="middle" font-size="11" font-weight="800" fill="${INK}">P</text>
    ${arrow(302, 322, 90)}
    <text id="m-inflow-rate" x="16" y="150" font-size="12" font-weight="700" fill="${INK}">in — %/s</text>
    ${label(122, 338, "0% TRIP", "end", CRIMSON, 12, 700)}
    ${label(306, 338, "OUTFLOW (disturbance)", "end")}
    <text id="m-net-rate" x="16" y="362" font-size="12" font-weight="800" fill="${INK}">net — %/s</text>
    <text id="m-outflow-rate" x="306" y="362" text-anchor="end" font-size="12" font-weight="700" fill="${INK}">out — %/s</text>
  </svg>`;
}

function thermalMimic(): string {
  let segs = "";
  for (let i = 0; i < 8; i++) {
    segs += `<rect class="m-pipe-seg" data-seg="${i}" x="${128 + i * 20.5}" y="178" width="18" height="38" fill="${LGREY}"/>`;
  }
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Heated pipe with transport delay">
    ${label(16, 124, "INLET")}
    ${label(196, 92, "PLUG-FLOW PIPE", "middle")}
    ${label(196, 115, "heat takes ~6.5 s to arrive", "middle", GREY, 11)}
    ${pipe("M 14 197 L 304 197")}
    ${segs}
    <rect x="122" y="174" width="176" height="46" fill="none" stroke="${INK}" stroke-width="3"/>
    <rect x="28" y="146" width="94" height="102" rx="10" fill="${SURFACE}" stroke="${INK}" stroke-width="3"/>
    ${pipe("M 14 197 L 122 197")}
    ${label(75, 168, "HEATER", "middle")}
    <path d="M 42 228 q 9 -30 18 0 q 9 -30 18 0 q 9 -30 18 0" fill="none" stroke="${AMBER}" stroke-width="5"/>
    ${arrow(112, 197, 0)}${arrow(300, 197, 0)}
    <circle cx="292" cy="140" r="16" fill="${WHITE}" stroke="${INK}" stroke-width="3"/>
    <text x="292" y="145" text-anchor="middle" font-size="13" font-weight="700" fill="${INK}">T</text>
    <line x1="292" y1="156" x2="292" y2="174" stroke="${INK}" stroke-width="2.5"/>
    ${label(270, 144, "SENSOR", "end")}
    ${label(306, 270, "OUTLET", "end", GREY, 12, 700)}
    <text id="m-valve-label" x="75" y="270" text-anchor="middle" font-size="12" fill="${INK}">power —</text>
    ${label(75, 301, "heater lag ~1.65 s", "middle", GREY, 11)}
    <path d="M 122 276 L 122 286 L 292 286 L 292 276" fill="none" stroke="${GREY}" stroke-width="2"/>
    ${label(207, 304, "6.5 s transport dead time", "middle", GREY, 11)}
    <g id="m-heat-front" opacity="0">
      <line x1="0" y1="168" x2="0" y2="226" stroke="${CRIMSON}" stroke-width="3"/>
      <path d="M -6 160 L 6 160 L 0 170 Z" fill="${CRIMSON}"/>
      <text x="0" y="152" text-anchor="middle" font-size="10" font-weight="800" fill="${CRIMSON}">heat front</text>
    </g>
    <text id="m-slice-label" x="122" y="238" font-size="10" fill="${GREY}">slice colour = power in transit:</text>
    <rect class="m-slice-swatch" x="122" y="246" width="12" height="9" fill="${LGREY}"/>
    <rect class="m-slice-swatch" x="138" y="246" width="12" height="9" fill="${AMBER}"/>
    <rect class="m-slice-swatch" x="154" y="246" width="12" height="9" fill="${CRIMSON}"/>
    <text id="m-slice-scale-low" x="122" y="268" font-size="9" fill="${GREY}">0%</text>
    <text id="m-slice-scale-high" x="172" y="268" font-size="9" fill="${GREY}">100%</text>
    ${disturbanceLamp(16, 30, "INLET DISTURBANCE")}
    <text id="m-disturbance-mag" x="306" y="34" text-anchor="end" font-size="11" font-weight="700" fill="${INK}">Δinlet 0.0 °C</text>
    <text id="m-pv-label" x="160" y="332" text-anchor="middle" font-size="16" font-weight="700" fill="${INK}">outlet —</text>
  </svg>`;
}

function cstrMimic(): string {
  return `<svg viewBox="0 0 320 384" role="img" aria-label="Exothermic reactor with cooling jacket">
    ${label(160, 26, "More coolant → temperature falls", "middle", INK, 12.5, 700)}
    ${disturbanceLamp(16, 50, "FEED CONC. DISTURBANCE")}
    <text id="m-disturbance-mag" x="306" y="54" text-anchor="end" font-size="11" font-weight="700" fill="${INK}">feed ×1.00</text>
    ${label(16, 84, "FEED")}
    ${label(304, 84, "PRODUCT", "end")}
    ${pipe("M 16 100 L 140 100 L 140 122")}
    ${arrow(52, 100, 0)}${arrow(140, 116, 90)}
    ${pipe("M 190 126 L 190 100 L 302 100")}
    ${arrow(262, 100, 0)}
    <rect x="100" y="126" width="128" height="170" rx="24" fill="${SURFACE}" stroke="${GREY}" stroke-width="9"/>
    <rect id="m-glow" x="116" y="138" width="96" height="146" rx="16" fill="${AMBER}" opacity="0.35"/>
    <rect x="112" y="138" width="104" height="146" rx="16" fill="none" stroke="${INK}" stroke-width="3"/>
    <g id="m-agitator" stroke="${INK}" stroke-width="4">
      <line x1="164" y1="126" x2="164" y2="262"/>
      <line x1="136" y1="246" x2="192" y2="246"/>
      <line x1="142" y1="262" x2="186" y2="262"/>
    </g>
    <rect x="118" y="140" width="92" height="110" rx="8" fill="${WHITE}" opacity="0.94"/>
    <text id="m-pv-label" x="164" y="162" text-anchor="middle" font-size="15" font-weight="800" fill="${INK}">—</text>
    ${label(164, 182, "REACTOR TEMP", "middle", GREY, 9.5)}
    <text id="m-ca-label" x="164" y="202" text-anchor="middle" font-size="10.5" font-weight="700" fill="${INK}">CA — mol/L</text>
    <text id="m-conv-label" x="164" y="222" text-anchor="middle" font-size="10.5" font-weight="700" fill="${INK}">conv —</text>
    ${label(164, 240, "vs current feed", "middle", GREY, 9)}
    ${pipe("M 228 170 L 288 170 L 288 326", LGREY)}
    ${arrow(288, 324, 90)}
    <text x="306" y="238" text-anchor="middle" font-size="11" fill="${GREY}" transform="rotate(-90 306 238)">JACKET OUT</text>
    ${label(14, 254, "COOLANT")}
    ${pipe("M 14 292 L 124 292 L 124 284")}
    ${arrow(96, 292, 0)}${arrow(124, 286, -90)}
    <g stroke="${INK}" stroke-width="2" fill="${WHITE}">
      <path d="M 36 281 L 68 303 L 68 281 L 36 303 Z"/>
      <line x1="52" y1="292" x2="52" y2="266"/>
      <path d="M 38 266 A 14 10 0 0 1 66 266 Z" fill="${LGREY}"/>
    </g>
    <text id="m-valve-label" x="52" y="326" text-anchor="middle" font-size="12" fill="${INK}">stem —</text>
    ${label(118, 318, "GEN", "end", GREY, 10, 700)}
    <rect x="124" y="308" width="96" height="10" fill="${GREY}" opacity="0.18"/>
    <rect id="m-heat-gen" x="124" y="308" width="48" height="10" fill="${CRIMSON}"/>
    <text id="m-heat-gen-val" x="226" y="318" font-size="11" font-weight="700" fill="${INK}">— K/s</text>
    ${label(118, 340, "REM", "end", GREY, 10, 700)}
    <rect x="124" y="330" width="96" height="10" fill="${GREY}" opacity="0.18"/>
    <rect id="m-heat-rem-jacket" x="124" y="330" width="40" height="10" fill="${EMERALD}"/>
    <rect id="m-heat-rem-sensible" x="164" y="330" width="16" height="10" fill="${DGREY}"/>
    <text id="m-heat-rem-val" x="226" y="340" font-size="11" font-weight="700" fill="${INK}">— K/s</text>
    <text x="124" y="359" font-size="9.5" fill="${GREY}">REM = jacket + feed sensible heat</text>
    <text id="m-imbalance" x="164" y="379" text-anchor="middle" font-size="10.5" font-weight="700" fill="${GREY}">GEN − REM = — K/s</text>
  </svg>`;
}

const MIMICS: Record<UnitId, () => string> = { 1: tankMimic, 2: thermalMimic, 3: cstrMimic, 4: cstrMimic };
const CAPTIONS: Record<UnitId, string> = {
  1: "Metered outflow (pump) — level-independent by design. In − Out = Accumulation; brake early.",
  2: "Slice colour = power in transit — watch the heat front travel. Correct once, wait 6.5 s.",
  3: "Hotter reacts faster. More coolant → colder. Quench trips too.",
  4: "Same reactor, same disturbances. PID sees error only; MPC also gets model + feed preview — watch what extra information is worth.",
};

function updateMimic(): void {
  const pv = finite(state.pv), stem = finite(state.stemPct);
  const lamp = document.getElementById("m-disturbance");
  if (lamp) {
    lamp.setAttribute("opacity", state.disturbanceActive ? "1" : "0.25");
    const dot = lamp.querySelector("circle");
    if (dot) dot.setAttribute("fill", state.disturbanceActive ? AMBER : GREY);
  }
  const magEl = document.getElementById("m-disturbance-mag");
  if (magEl) {
    const mag = finite(state.disturbanceMagnitude ?? 0);
    const signed = `${mag >= 0 ? "+" : ""}${fmt(mag, unit === 2 ? 1 : 2)}`;
    magEl.textContent = unit === 1 ? `Δout ${signed} %/s`
      : unit === 2 ? `Δinlet ${signed} °C`
      : `feed ×${fmt(1 + mag, 2)} (Δ${signed})`;
    magEl.setAttribute("fill", state.disturbanceActive ? AMBER : GREY);
  }
  const valve = document.getElementById("m-valve-label");
  if (valve) valve.textContent = `${unit === 2 ? "power" : "stem"} ${fmt(stem, 0, "%")}`;
  const pvLabel = document.getElementById("m-pv-label");
  if (unit === 1) {
    const level = document.getElementById("m-level");
    const h = clamp(pv, 0, 100) / 100 * 194;
    if (level) {
      level.setAttribute("y", String(317 - h)); level.setAttribute("height", String(h));
      const netRate = finite(state.netAccumulationPctPerS ?? 0);
      const secsToTrip = netRate > 0.01 ? (100 - pv) / netRate
        : netRate < -0.01 ? pv / -netRate : Infinity;
      const headingForTrip = secsToTrip < 20;
      level.setAttribute("fill", state.tripped ? CRIMSON
        : state.inSpec && !headingForTrip ? EMERALD : AMBER);
      level.setAttribute("opacity", state.tripped ? "0.85" : "0.55");
      const tripLabel = document.getElementById("m-trip-high-label");
      if (tripLabel) tripLabel.setAttribute("fill", pv > 86 ? WHITE : CRIMSON);
    }
    // SP dashed line tracks the CURRENT setpoint (steps at 5/43/65 s).
    const spY = 317 - clamp(state.sp, 0, 100) / 100 * 194;
    const spLine = document.getElementById("m-sp-line");
    if (spLine) { spLine.setAttribute("y1", String(spY)); spLine.setAttribute("y2", String(spY)); }
    const spLabel = document.getElementById("m-sp-label");
    if (spLabel) {
      spLabel.setAttribute("y", String(spY + 4));
      spLabel.textContent = `SP ${fmt(state.sp, 0, "%")}`;
    }
    if (pvLabel) pvLabel.textContent = `level ${fmt(pv, 1, "%")}`;
    const setText = (id: string, text: string): void => {
      const el = document.getElementById(id); if (el) el.textContent = text;
    };
    setText("m-inflow-rate", `in ${fmt(state.inflowRatePctPerS ?? NaN, 2)} %/s`);
    setText("m-outflow-rate", `out ${fmt(state.outflowRatePctPerS ?? NaN, 2)} %/s`);
    const net = state.netAccumulationPctPerS;
    setText("m-net-rate",
      `net ${net !== null && net > 0 ? "+" : ""}${fmt(net ?? NaN, 2)} %/s ${net !== null && net > 0.01 ? "▲ filling" : net !== null && net < -0.01 ? "▼ draining" : "= steady"}`);
  } else if (unit === 2) {
    // Diegetic: each of the 8 pipe slices is coloured 1-to-1 from the
    // solver delay buffer (pipeProfilePct[0]=heater inlet, [7]=sensor).
    const profile = state.pipeProfilePct ?? [];
    document.querySelectorAll(".m-pipe-seg").forEach((seg, i) => {
      const pct = clamp(finite(profile[i], 0), 0, 100);
      // Strong temperature-proxy scale: cold grey -> amber -> crimson.
      // 44% (the 60 C holding power) already reads heated amber, so a
      // uniform pipe is visibly a heated pipe, not a dead grey slug.
      seg.setAttribute("fill", pct > 62 ? CRIMSON : pct > 34 ? AMBER : pct > 16 ? DGREY : LGREY);
      seg.setAttribute("opacity", String(0.45 + 0.55 * pct / 100));
      seg.setAttribute("stroke", WHITE);
      seg.setAttribute("stroke-width", "1.5");
    });
    // Heat-front marker at the largest profile step between slices.
    const front = document.getElementById("m-heat-front");
    if (front) {
      let bestI = -1, bestD = 3;
      for (let i = 1; i < profile.length; i++) {
        const d = Math.abs(finite(profile[i]) - finite(profile[i - 1]));
        if (d > bestD) { bestD = d; bestI = i; }
      }
      if (bestI > 0) {
        const fx = 128 + bestI * 20.5 - 1.25;
        front.setAttribute("opacity", "1");
        front.setAttribute("transform", `translate(${fx} 0)`);
      } else front.setAttribute("opacity", "0");
    }
    if (pvLabel) pvLabel.textContent = `outlet ${fmt(pv, 1)} ${state.pvUnit}`;
  } else {
    const glow = document.getElementById("m-glow");
    const danger = clamp((pv - state.bandHigh) / Math.max(1, state.tripHigh - state.bandHigh), 0, 1);
    const cold = clamp((state.bandLow - pv) / Math.max(1, state.bandLow - state.tripLow), 0, 1);
    if (glow) {
      glow.setAttribute("fill", state.tripped ? CRIMSON : danger > 0.05 ? CRIMSON : cold > 0.05 ? LGREY : state.inSpec ? EMERALD : AMBER);
      glow.setAttribute("opacity", String(state.tripped ? 0.9 : 0.3 + 0.55 * Math.max(danger, cold, state.inSpec ? 0.25 : 0.4)));
    }
    const agitator = document.getElementById("m-agitator");
    if (agitator) agitator.setAttribute("transform", `rotate(${Math.sin(finite(state.tS) * 3) * 10} 164 230)`);
    if (pvLabel) pvLabel.textContent = `${fmt(pv, 1)} ${state.pvUnit}`;
    const ca = document.getElementById("m-ca-label");
    const caVal = state.caMolPerL ?? NaN;
    const caArrow = caVal > 0.362 ? "▲" : caVal < 0.352 ? "▼" : "●";
    if (ca) ca.textContent = `CA ${fmt(caVal, 3)} mol/L`;
    const conv = document.getElementById("m-conv-label");
    if (conv) conv.textContent = `conv ${fmt(state.conversionPct ?? NaN, 0, "%")} ${caArrow}`;
    const gen = finite(state.heatGenKPerS ?? NaN), rem = finite(state.heatRemKPerS ?? NaN);
    const jacket = finite(state.coolantHeatRemKPerS ?? NaN);
    const sensible = rem - jacket; // feed sensible heat (T-Tf)/tau_r, signed
    const scale = 96 / 2.4; // fixed common scale: equal values = equal bars
    const genBar = document.getElementById("m-heat-gen");
    if (genBar) genBar.setAttribute("width", String(clamp(gen * scale, 0, 96)));
    const jacketBar = document.getElementById("m-heat-rem-jacket");
    const sensibleBar = document.getElementById("m-heat-rem-sensible");
    const jacketW = clamp(jacket * scale, 0, 96);
    if (jacketBar) jacketBar.setAttribute("width", String(jacketW));
    if (sensibleBar) {
      sensibleBar.setAttribute("x", String(124 + jacketW));
      sensibleBar.setAttribute("width", String(clamp(sensible * scale, 0, 96 - jacketW)));
    }
    const genVal = document.getElementById("m-heat-gen-val");
    const remVal = document.getElementById("m-heat-rem-val");
    if (genVal) genVal.textContent = `${fmt(gen, 3)} K/s`;
    if (remVal) remVal.textContent = `${fmt(rem, 3)} K/s`;
    const imb = document.getElementById("m-imbalance");
    if (imb) {
      const d = gen - rem;
      imb.textContent = `GEN − REM = ${d >= 0 ? "+" : ""}${fmt(d, 3)} K/s ${d > 0.002 ? "▲ T rising" : d < -0.002 ? "▼ T falling" : "= steady T"}`;
      imb.setAttribute("fill", d > 0.002 ? CRIMSON : d < -0.002 ? DGREY : GREY);
    }
  }
}

/* ---------------- Unit 4 ghost benchmarks ----------------
   PID and MPC runs on the same seed, precomputed headlessly once and
   cached: the showdown evidence is on screen before the student starts. */

function ensureGhosts(): Ghost[] {
  if (ghosts) return ghosts;
  ghosts = (["pid", "mpc"] as const).map((ghostMode) => {
    let s = createUnit(4, currentSeed, ghostMode);
    const points = [{ t: 0, pv: finite(s.pv) }];
    while (!s.finished && !s.tripped) {
      s = stepUnit(s, 50, 0.2);
      points.push({ t: finite(s.tS), pv: finite(s.pv) });
    }
    return { mode: ghostMode, points, score: finite(s.score), tripped: s.tripped };
  });
  return ghosts;
}

/** Opponent pace: benchmark score-so-far at elapsed time, integrated
    from the ghost trace in-band time x 10 pts/s (U4 band = SP ±3 K). */
function ghostScoreSoFar(ghost: Ghost, elapsedS: number): number {
  const sched = DESIGN.cstr.spSchedule;
  const spAt = (t: number): number =>
    sched.reduce((v, step) => (t >= step.tS ? step.value : v), sched[0].value);
  let inBandS = 0;
  for (let i = 1; i < ghost.points.length; i++) {
    const a = ghost.points[i - 1], b = ghost.points[i];
    if (a.t >= elapsedS) break;
    const dt = Math.min(b.t, elapsedS) - a.t;
    if (dt <= 0) continue;
    const midPv = (a.pv + b.pv) / 2;
    if (Math.abs(midPv - spAt((a.t + b.t) / 2)) <= DESIGN.cstr.bandHalfWidthK) inBandS += dt;
  }
  const penalty = ghost.tripped && elapsedS >= ghost.points[ghost.points.length - 1].t
    ? DESIGN.tripPenaltyPts : 0;
  return Math.max(0, Math.floor(inBandS * 10) - penalty);
}

/* ---------------- Strip charts ----------------
   PV axis is zoomed per unit, centred on the setpoint schedule, so the
   scoring band occupies a substantial fraction of the height. Trips
   outside the span become labelled crimson edge markers. Ticks are
   round and evenly spaced. The MV strip shares the time axis. */

const AXIS: Record<UnitId, { lo: number; hi: number; tick: number }> = {
  1: { lo: 30, hi: 70, tick: 10 },
  2: { lo: 54, hi: 82, tick: 7 },
  3: { lo: 346, hi: 378, tick: 8 },
  4: { lo: 346, hi: 378, tick: 8 },
};
const PAD_L = 58, PAD_R = 14;

function setupCanvas(id: string): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const canvas = $(id) as HTMLCanvasElement;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w < 40 || h < 24) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

const timeTickStep = (dur: number): number =>
  [5, 10, 15, 20, 30, 60].find((s) => dur / s <= 6) ?? 60;

function drawChart(): void {
  const setup = setupCanvas("chart");
  if (!setup) return;
  const { ctx, w, h } = setup;
  // Reserved annotation strips OUTSIDE the plot: off-scale trip markers
  // live there, never on a gridline implying that gridline's value.
  const padT = 24, padB = 38;
  const plotW = w - PAD_L - PAD_R, plotH = h - padT - padB;
  const dur = Math.max(1, finite(state.durationS, 90));
  const { lo, hi, tick } = AXIS[unit];
  const x = (t: number): number => PAD_L + clamp(t / dur, 0, 1) * plotW;
  const y = (v: number): number =>
    padT + (1 - clamp((finite(v, lo) - lo) / (hi - lo), 0, 1)) * plotH;
  const haloText = (text: string, tx: number, ty: number, colour: string): void => {
    ctx.save();
    ctx.lineJoin = "round";
    ctx.strokeStyle = WHITE; ctx.lineWidth = 4;
    ctx.strokeText(text, tx, ty);
    ctx.fillStyle = colour;
    ctx.fillText(text, tx, ty);
    ctx.restore();
  };

  ctx.font = "11px Inter, system-ui, sans-serif";
  // Target band follows the setpoint history (stepped), extended at the
  // current setpoint to the right edge so the scoring region is explicit.
  const halfBand = Math.max(0, (state.bandHigh - state.bandLow) / 2);
  // No future leak: band and setpoint are drawn only up to elapsed time,
  // ending in a current-value marker; nothing extends flat into the future.
  const elapsedT = history.length ? history[history.length - 1].t : 0;
  const bandPts = history.length
    ? history.map((pt) => ({ t: pt.t, sp: pt.sp }))
    : [{ t: 0, sp: finite(state.sp) }];
  // SP schedule preview: the schedule is known to every controller
  // (fair), drawn faint across the full duration; the scoring BAND
  // stays elapsed-only so future band position is not pre-shaded.
  const sched = (unit === 1 ? DESIGN.unit1.spSchedule
    : unit === 2 ? DESIGN.unit2.spSchedule : DESIGN.cstr.spSchedule) as readonly { tS: number; value: number }[];
  ctx.save();
  ctx.strokeStyle = SP_SLATE; ctx.lineWidth = 1.4; ctx.setLineDash([3, 5]); ctx.globalAlpha = 0.55;
  ctx.beginPath();
  sched.forEach((step, i) => {
    const nextT = i + 1 < sched.length ? sched[i + 1].tS : dur;
    if (i === 0) ctx.moveTo(x(0), y(step.value));
    else ctx.lineTo(x(step.tS), y(step.value));
    ctx.lineTo(x(Math.min(nextT, dur)), y(step.value));
  });
  ctx.stroke();
  ctx.restore();
  // Future scoring band: faint OUTLINE only (elapsed band below is solid),
  // following the known SP schedule; numeric SP value labelled at each step.
  ctx.save();
  ctx.strokeStyle = EMERALD; ctx.lineWidth = 1.4; ctx.setLineDash([4, 4]); ctx.globalAlpha = 0.65;
  for (const edge of [halfBand, -halfBand]) {
    ctx.beginPath();
    sched.forEach((step, i) => {
      const nextT = i + 1 < sched.length ? sched[i + 1].tS : dur;
      const fromT = Math.max(step.tS, elapsedT);
      if (fromT >= Math.min(nextT, dur)) return;
      ctx.moveTo(x(fromT), y(step.value + edge));
      ctx.lineTo(x(Math.min(nextT, dur)), y(step.value + edge));
      if (i + 1 < sched.length && nextT > elapsedT) {
        ctx.lineTo(x(nextT), y(sched[i + 1].value + edge));
      }
    });
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.font = "700 10.5px Inter, system-ui, sans-serif";
  ctx.textAlign = "left";
  const halfBandPx = halfBand / (hi - lo) * plotH;
  for (const step of sched) {
    haloText(`SP ${fmt(step.value, 0)}`,
      clamp(x(step.tS) + 5, PAD_L + 4, PAD_L + plotW - 46),
      clamp(y(step.value) - halfBandPx - 7, padT + 11, padT + plotH - 4), SP_SLATE);
  }
  ctx.restore();
  ctx.fillStyle = EMERALD; ctx.globalAlpha = 0.34;
  ctx.beginPath();
  bandPts.forEach((pt, i) => {
    const px = x(pt.t), py = y(pt.sp + halfBand);
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  });
  [...bandPts].reverse().forEach((pt) => ctx.lineTo(x(pt.t), y(pt.sp - halfBand)));
  ctx.closePath(); ctx.fill();
  ctx.globalAlpha = 1;
  // Current-value marker: band span at elapsed time.
  ctx.strokeStyle = EMERALD; ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x(elapsedT), y(finite(state.sp) + halfBand));
  ctx.lineTo(x(elapsedT), y(finite(state.sp) - halfBand));
  ctx.stroke();
  // grid + round PV ticks (plot area only)
  ctx.strokeStyle = LGREY; ctx.fillStyle = GREY; ctx.lineWidth = 1; ctx.textAlign = "right";
  for (let v = lo; v <= hi + 1e-9; v += tick) {
    ctx.beginPath(); ctx.moveTo(PAD_L, y(v)); ctx.lineTo(PAD_L + plotW, y(v)); ctx.stroke();
    ctx.fillText(fmt(v, 0), PAD_L - 7, y(v) + 4);
  }
  ctx.strokeStyle = GREY;
  ctx.strokeRect(PAD_L, padT, plotW, plotH);
  ctx.textAlign = "center"; ctx.fillStyle = GREY;
  const step = timeTickStep(dur);
  for (let t = 0; t <= dur + 1e-9; t += step) ctx.fillText(`${t}s`, x(t), h - 6);
  ctx.textAlign = "left";
  ctx.fillText(state.pvUnit, 6, padT + 4);
  // Trips: dashed line only when truly in scale; otherwise an explicit
  // off-scale arrow annotation in the reserved strip outside the plot.
  ctx.font = "bold 11px Inter, system-ui, sans-serif";
  for (const trip of [state.tripHigh, state.tripLow].filter(Number.isFinite)) {
    if (trip >= lo && trip <= hi) {
      ctx.strokeStyle = CRIMSON; ctx.lineWidth = 1.8; ctx.setLineDash([7, 5]);
      ctx.beginPath(); ctx.moveTo(PAD_L, y(trip)); ctx.lineTo(PAD_L + plotW, y(trip)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = "left";
      haloText(`TRIP ${fmt(trip, 0)} ${state.pvUnit}`, PAD_L + 6,
        trip === state.tripHigh ? y(trip) - 5 : y(trip) + 15, CRIMSON);
    } else if (trip > hi) {
      ctx.textAlign = "left";
      haloText(`▲ TRIP ${fmt(trip, 0)} ${state.pvUnit} — ${fmt(Math.max(0, trip - finite(state.pv)), 1)} ${state.pvUnit} above`,
        PAD_L + 2, padT - 10, CRIMSON);
    } else {
      ctx.textAlign = "left";
      haloText(`▼ TRIP ${fmt(trip, 0)} ${state.pvUnit} — ${fmt(Math.max(0, finite(state.pv) - trip), 1)} ${state.pvUnit} below`,
        PAD_L + 2, padT + plotH + 18, CRIMSON);
    }
  }
  const trace = (
    points: { t: number; v: number }[], colour: string, width: number,
    dash: number[], alpha = 1,
  ): void => {
    if (points.length < 2) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.setLineDash(dash);
    ctx.beginPath();
    points.forEach((pt, i) => {
      const px = x(pt.t), py = y(pt.v);
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  };
  // Ghost benchmarks (Unit 4): PID teal, MPC purple, solid 2.4px;
  // revealed only to elapsed time. During the
  // run: revealed only up to elapsed time. After finish: full trace.
  // End labels sit on the outer side of each trace (upper trace labelled
  // above, lower below) with a white halo, inset from the right edge —
  // fixed labelling: PID ends higher (364.7 K) than MPC (363.3 K), so
  // labelling PID below / MPC above made the labels cross and read swapped.
  if (unit === 4) {
    const revealT = phase === "finished" ? dur : finite(state.tS);
    const drawn = ensureGhosts()
      .filter((ghost) => stage2Unlocked || ghost.mode === "pid")
      .map((ghost) => ({
      ghost,
      pts: ghost.points.filter((pt) => pt.t <= revealT + 1e-9),
    })).filter((d) => d.pts.length > 1);
    for (const { ghost, pts } of drawn) {
      const isPid = ghost.mode === "pid";
      trace(
        pts.map((pt) => ({ t: pt.t, v: pt.pv })),
        isPid ? PID_TEAL : MPC_PURPLE, 2.4, [],
        0.95,
      );
      const endPt = pts[pts.length - 1];
      ctx.fillStyle = isPid ? PID_TEAL : MPC_PURPLE;
      ctx.beginPath(); ctx.arc(x(endPt.t), y(endPt.pv), 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = WHITE; ctx.lineWidth = 1.8; ctx.stroke();
    }
    const ends = drawn.map(({ ghost, pts }) => ({ ghost, end: pts[pts.length - 1] }));
    const upper = ends.length === 2
      ? (ends[0].end.pv >= ends[1].end.pv ? ends[0].ghost.mode : ends[1].ghost.mode)
      : null;
    ctx.font = "700 11px Inter, system-ui, sans-serif";
    // Ghost labels from 5 s elapsed, at the trace end with a leader dot,
    // so the opponent is visibly racing almost immediately.
    const showGhostLabels = phase === "finished" || finite(state.tS) >= 5;
    for (const { ghost, end } of showGhostLabels ? ends : []) {
      const isPid = ghost.mode === "pid";
      const above = ghost.mode === upper;
      const labelText = isPid ? "PID benchmark" : "MPC benchmark";
      ctx.fillStyle = isPid ? PID_TEAL : MPC_PURPLE;
      ctx.beginPath(); ctx.arc(x(end.t), y(end.pv), 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = WHITE; ctx.lineWidth = 1.5; ctx.stroke();
      const nearStart = end.t < dur / 2;
      ctx.textAlign = nearStart ? "left" : "right";
      haloText(labelText,
        nearStart ? x(end.t) + 10 : Math.min(x(end.t) - 8, PAD_L + plotW - 10),
        clamp(y(end.pv) + (above ? -9 : 17), padT + 12, padT + plotH - 4),
        isPid ? PID_TEAL : MPC_PURPLE);
    }
  }
  // MPC predicted path: 30 s ahead from the feed analyzer + model.
  if (unit === 4 && mode === "mpc" && state.predictedTrajectory?.length) {
    const pts = state.predictedTrajectory.map((pt) => ({
      t: finite(state.tS) + finite(pt.tS), v: finite(pt.pv),
    })).filter((pt) => pt.t <= dur);
    // Translucent horizon fan: uncertainty band widening with horizon
    // (+/-0.3 K now to +/-1.5 K at 30 s) under the purple path.
    if (pts.length > 1) {
      ctx.save();
      ctx.fillStyle = MPC_PURPLE; ctx.globalAlpha = 0.14;
      ctx.beginPath();
      pts.forEach((pt, i) => {
        const spread = 0.3 + 1.2 * clamp((pt.t - finite(state.tS)) / 30, 0, 1);
        const px = x(pt.t), py = y(pt.v + spread);
        i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
      });
      [...pts].reverse().forEach((pt) => {
        const spread = 0.3 + 1.2 * clamp((pt.t - finite(state.tS)) / 30, 0, 1);
        ctx.lineTo(x(pt.t), y(pt.v - spread));
      });
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    trace(pts, MPC_PURPLE, 2.4, [7, 4], 0.95);
    if (pts.length) {
      const end = pts[pts.length - 1];
      ctx.font = "700 11px Inter, system-ui, sans-serif";
      ctx.textAlign = "right";
      haloText("MPC predicted path (feed analyzer + model)",
        Math.min(x(end.t), PAD_L + plotW - 6),
        clamp(y(end.v) - 10, padT + 12, padT + plotH - 4), MPC_PURPLE);
    }
  }
  // Setpoint: slate 1.8px dashed line above the band, labelled at right.
  const spPts = history.length
    ? history.map((pt) => ({ t: pt.t, v: pt.sp }))
    : [{ t: 0, v: finite(state.sp) }];
  trace(spPts, SP_SLATE, 1.8, [8, 4], 0.95);
  ctx.fillStyle = SP_SLATE;
  ctx.beginPath(); ctx.arc(x(elapsedT), y(state.sp), 3.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = WHITE; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.font = "800 11px Inter, system-ui, sans-serif";
  ctx.textAlign = "left";
  // Floating "SP" suppressed when it would strike a schedule value
  // label ("SP 45" at the origin): one SP label per position, never two.
  const spFloatX = Math.min(x(elapsedT) + 10, PAD_L + plotW - 26);
  const spFloatY = clamp(y(state.sp) - halfBandPx - 7, padT + 12, padT + plotH - 4);
  const spLabelClash = sched.some((step) => {
    const lx = clamp(x(step.tS) + 5, PAD_L + 4, PAD_L + plotW - 46);
    const ly = clamp(y(step.value) - halfBandPx - 7, padT + 11, padT + plotH - 4);
    return Math.abs(spFloatX - lx) < 52 && Math.abs(spFloatY - ly) < 15;
  });
  if (!spLabelClash) haloText("SP", spFloatX, spFloatY, SP_SLATE);
  // PV trace: in-scale solid; beyond the axis it continues as a hatched
  // crimson edge line (never a flat steady-looking clamp at the frame).
  ctx.save();
  ctx.lineWidth = 2.8;
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1], b = history[i];
    const offScale = b.pv > hi || b.pv < lo || a.pv > hi || a.pv < lo;
    ctx.strokeStyle = offScale ? CRIMSON : YOU_BLUE;
    ctx.setLineDash(offScale ? [3, 3] : []);
    ctx.beginPath();
    ctx.moveTo(x(a.t), y(a.pv));
    ctx.lineTo(x(b.t), y(b.pv));
    ctx.stroke();
    if (offScale) {
      const ey = b.pv > hi ? padT + 3 : padT + plotH - 3;
      ctx.beginPath();
      ctx.moveTo(x(b.t), ey - 4); ctx.lineTo(x(b.t) + 5, ey + 4);
      ctx.stroke();
    }
  }
  ctx.restore();
  if (history.length) {
    const last = history[history.length - 1];
    ctx.fillStyle = state.tripped ? CRIMSON : YOU_BLUE;
    ctx.beginPath(); ctx.arc(x(last.t), y(last.pv), 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = WHITE; ctx.lineWidth = 2; ctx.stroke();
    if (unit === 4 && last.t >= 2 && !(last.pv > hi || last.pv < lo)) {
      ctx.font = "800 11px Inter, system-ui, sans-serif";
      ctx.textAlign = "left";
      haloText("You", clamp(x(last.t) + 9, PAD_L + 4, PAD_L + plotW - 34),
        clamp(y(last.pv) - 9, padT + 12, padT + plotH - 4), YOU_BLUE);
    }
    // Trace clipping indicator: PV beyond the axis gets an edge arrow
    // with its true value; the time axis always spans the full duration.
    if (last.pv > hi || last.pv < lo) {
      const above = last.pv > hi;
      const ey = above ? padT + 12 : padT + plotH - 4;
      ctx.font = "800 11px Inter, system-ui, sans-serif";
      ctx.textAlign = "left";
      const chipText = `${above ? "▲" : "▼"} PV ${fmt(last.pv, 1)} ${state.pvUnit} (off-scale)`;
      const chipX = clamp(x(last.t) + 10, PAD_L + 4, PAD_L + plotW - ctx.measureText(chipText).width - 14);
      ctx.fillStyle = CRIMSON;
      ctx.beginPath();
      ctx.roundRect(chipX - 5, ey - 12, ctx.measureText(chipText).width + 10, 17, 4);
      ctx.fill();
      ctx.fillStyle = WHITE;
      ctx.fillText(chipText, chipX, ey);
    }
  }
}

function drawMvStrip(): void {
  const setup = setupCanvas("mv-chart");
  if (!setup) return;
  const { ctx, w, h } = setup;
  const padT = 6, padB = 14;
  const plotW = w - PAD_L - PAD_R, plotH = h - padT - padB;
  const dur = Math.max(1, finite(state.durationS, 90));
  const x = (t: number): number => PAD_L + clamp(t / dur, 0, 1) * plotW;
  const y = (v: number): number => padT + (1 - clamp(v, 0, 100) / 100) * plotH;
  ctx.font = "10px Inter, system-ui, sans-serif";
  ctx.strokeStyle = LGREY; ctx.fillStyle = GREY; ctx.lineWidth = 1;
  // No canvas 100/50/0 y labels: at 26px strip height they stack and
  // overlap; the (0-100%) range lives in the strip title instead.
  for (const v of [0, 50, 100]) {
    ctx.beginPath(); ctx.moveTo(PAD_L, y(v)); ctx.lineTo(PAD_L + plotW, y(v)); ctx.stroke();
  }
  ctx.strokeStyle = GREY;
  ctx.strokeRect(PAD_L, padT, plotW, plotH);
  // Shared time axis: seconds labelled at both ends, aligned with trend.
  ctx.fillStyle = GREY; ctx.textAlign = "left";
  ctx.fillText("0s", PAD_L, h - 4);
  ctx.textAlign = "right";
  ctx.fillText(`${fmt(dur, 0)}s`, PAD_L + plotW, h - 4);
  const line = (pick: (pt: Point) => number, colour: string, width: number, dy = 0): void => {
    if (history.length < 2) return;
    ctx.strokeStyle = colour; ctx.lineWidth = width;
    ctx.beginPath();
    history.forEach((pt, i) => {
      const px = x(pt.t), py = y(pick(pt)) + dy;
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    });
    ctx.stroke();
  };
  // Actual drawn wide underneath, demand thinner on top and nudged up so
  // both stay visible even when they coincide.
  line((pt) => pt.stem, AMBER, 4.5);
  line((pt) => pt.demand, CRIMSON, 2.4, -2);
  if (history.length) {
    const first = history[0];
    for (const [v, colour, dy] of [
      [first.stem, AMBER, 0], [first.demand, CRIMSON, -2],
    ] as const) {
      ctx.fillStyle = colour;
      ctx.beginPath(); ctx.arc(Math.max(PAD_L + 5, x(first.t)), y(v) + dy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = WHITE; ctx.lineWidth = 1.8; ctx.stroke();
    }
    const last = history[history.length - 1];
    for (const [v, colour, dy] of [
      [last.stem, AMBER, 0], [last.demand, CRIMSON, -2],
    ] as const) {
      ctx.fillStyle = colour;
      ctx.beginPath(); ctx.arc(Math.max(PAD_L + 5, x(last.t)), y(v) + dy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = WHITE; ctx.lineWidth = 1.8; ctx.stroke();
    }
  }
}

/* ---------------- Shell state / rendering ---------------- */

function setGate(id: string, enabled: boolean): void {
  $(id).setAttribute("aria-disabled", String(!enabled));
}

function render(): void {
  const info = UNIT_INFO[unit];
  const deck = DECK[unit];
  $("unit-title").textContent = unit === 4 ? "Unit 4 — Human vs. Machine" : info.title;
  $("unit-subtitle").textContent = info.subtitle;
  $("briefing").textContent = MISSION[unit];
  $("drawer-text").textContent = DRAWER[unit];
  $("pv-label").textContent = info.pvLabel;
  $("control-label").textContent = info.controlLabel;
  $("mimic-caption").textContent = CAPTIONS[unit];
  ($("mpc-disclosure") as HTMLElement).hidden = unit !== 4;
  $("mode-row").style.visibility = unit === 4 ? "visible" : "hidden";
  $("ghost-row").style.visibility = unit === 4 ? "visible" : "hidden";
  ($("legend-pid") as HTMLElement).hidden = unit !== 4;
  ($("legend-mpc") as HTMLElement).hidden = unit !== 4;
  ($("legend-predicted") as HTMLElement).hidden =
    !(unit === 4 && mode === "mpc" && state.predictedTrajectory?.length);
  $("stage-label").textContent = stage2Unlocked
    ? "Stage 2 unlocked — MPC path shows only while MPC drives"
    : "Stage 1: finish your run to unlock Stage 2 (PID-drive = demo, no unlock)";
  $("btn-speed").textContent = speed === 1
    ? "Speed: 1× ▸" : `Speed: ${speed}× (practice) ▸`;
  $("btn-seed").textContent = seedMode === "benchmark"
    ? "Benchmark seed #1" : `Fresh seed #${currentSeed}`;
  $("btn-mute").textContent = muted ? "Sound off" : "Sound on";
  $("btn-mute").setAttribute("aria-pressed", String(muted));

  $("hud-timer").textContent = `${fmt(state.tS, 1)} / ${fmt(state.durationS, 0)} s`;
  $("hud-score").textContent = fmt(Math.floor(finite(state.score)), 0);
  $("score-rule").textContent = practice
    ? "practice pts (not scored)"
    : "10 pts/s in band";
  $("par-chip").textContent = `par ~${PAR_PTS[unit]}`;
  const maxPts = Math.max(1, finite(state.durationS, 90) * 10);
  ($("par-progress-fill") as HTMLElement).style.width =
    `${clamp(finite(state.score) / maxPts * 100, 0, 100)}%`;
  ($("par-tick") as HTMLElement).style.left =
    `calc(${clamp(PAR_PTS[unit] / maxPts * 100, 0, 100)}% - 1px)`;
  const pvEl = $("pv-value");
  pvEl.textContent = `${fmt(state.pv, 1)} ${state.pvUnit}`;
  pvEl.className = state.tripped ? "tripped" : state.inSpec ? "in-spec" : "out-spec";
  $("sp-value").textContent = `${fmt(state.sp, 1)} ${state.pvUnit}`;
  $("band-value").textContent = `${fmt(state.bandLow, 1)}–${fmt(state.bandHigh, 1)} ${state.pvUnit}`;
  const tripLo = Number.isFinite(state.tripLow) ? state.tripLow : state.bandLow - (state.tripHigh - state.bandHigh);
  const marginNow = Math.min(finite(state.pv) - tripLo, state.tripHigh - finite(state.pv));
  const marginFrac = clamp(marginNow / Math.max(1e-9, state.tripHigh - tripLo), 0, 1);
  const marginFill = $("margin-fill");
  marginFill.style.width = `${marginFrac * 100}%`;
  marginFill.classList.toggle("danger", marginFrac < 0.25);
  $("margin-value").textContent = `${fmt(Math.max(0, marginNow), 1)} ${state.pvUnit} to trip`;
  $("message").textContent = phase === "running" && state.inSpec && streakS >= 3
    ? `In spec · streak ${Math.floor(streakS)}s`
    : state.message || "";

  if (unit === 4) {
    const [pid, mpc] = ensureGhosts();
    $("ghost-manual").textContent =
      `You so far: ${fmt(Math.floor(finite(state.score)), 0)} pts`;
    // Final benchmark scores stay hidden until the run is finished.
    const revealed = phase === "finished";
    // Opponent pace is visible live; FINAL scores reveal only at finish.
    $("ghost-pid").textContent = revealed
      ? `PID final benchmark: ${fmt(Math.floor(pid.score), 0)} pts${pid.tripped ? " (tripped)" : ""}`
      : `PID so far: ${ghostScoreSoFar(pid, finite(state.tS))} pts`;
    $("ghost-mpc").textContent = !stage2Unlocked
      ? "MPC — locked: finish Stage 1 to unlock Stage 2"
      : revealed
        ? `MPC final benchmark: ${fmt(Math.floor(mpc.score), 0)} pts${mpc.tripped ? " (tripped)" : ""}`
        : `MPC so far: ${ghostScoreSoFar(mpc, finite(state.tS))} pts`;
  }

  const pill = $("safety-pill");
  if (state.tripped) { pill.textContent = "TRIPPED"; pill.className = "safety-pill trip"; }
  else if (phase === "finished") { pill.textContent = "FINISHED"; pill.className = "safety-pill"; }
  else if (phase === "paused") { pill.textContent = "PAUSED"; pill.className = "safety-pill warn"; }
  else if (phase === "idle") { pill.textContent = "READY"; pill.className = "safety-pill idle"; }
  else if (state.inSpec) { pill.textContent = "IN SPEC"; pill.className = "safety-pill"; }
  else { pill.textContent = "OUT OF SPEC"; pill.className = "safety-pill warn"; }
  // Near-trip warning: pill pulses crimson when current margin is small.
  const curMargin = Math.min(
    Number.isFinite(state.tripLow) ? finite(state.pv) - state.tripLow : Infinity,
    state.tripHigh - finite(state.pv));
  const nearTrip = phase === "running" && !state.tripped &&
    curMargin < 2 * Math.max(0, (state.bandHigh - state.bandLow) / 2) + 2;
  pill.classList.toggle("near-trip", nearTrip);
  if (nearTrip) pill.textContent = "NEAR TRIP";

  const banner = $("banner");
  if (state.tripped) {
    banner.className = "show trip";
    banner.textContent = `SAFETY TRIP — ${state.tripReason || "limit exceeded"}. Score ${fmt(Math.floor(finite(state.score)), 0)} pts after −100 trip penalty. Reset to try again.`;
  } else if (phase === "finished") {
    banner.className = "show done";
    banner.textContent = `Run complete — ${fmt(Math.floor(finite(state.score)), 0)} time-in-spec points (${fmt(finite(state.score) / 10, 1)} s in the band). Reset to run it again.`;
  } else if (phase === "idle") {
    banner.className = "show info";
    banner.textContent = "Ready — read the mission, set your starting demand, then press ▶ Start run.";
  } else if (practiceNotice) {
    banner.className = "show info";
    banner.textContent = practiceNotice;
  } else {
    // SP-step countdown cue: warn 5 s ahead so the step is never a
    // goalpost move — pre-position before it lands.
    const sched = (unit === 1 ? DESIGN.unit1.spSchedule
      : unit === 2 ? DESIGN.unit2.spSchedule : DESIGN.cstr.spSchedule) as readonly { tS: number; value: number }[];
    const next = sched.find((step) => step.tS > finite(state.tS) && step.tS - finite(state.tS) <= 5);
    if (phase === "running" && next) {
      banner.className = "show info";
      banner.textContent = `SP steps to ${fmt(next.value, 0)} ${state.pvUnit} in ${Math.ceil(next.tS - finite(state.tS))}s — pre-position now.`;
    } else {
      banner.className = ""; banner.textContent = "";
    }
  }

  const auto = unit === 4 && mode !== "manual";
  const slider = $("demand") as HTMLInputElement;
  if (auto) slider.value = String(clamp(state.demandPct, 0, 100));
  slider.setAttribute("aria-disabled", String(auto));
  slider.setAttribute("aria-label", deck.aria);
  $("slider-block").classList.toggle("auto-driven", auto);
  $("stem-fill").style.width = `${clamp(state.stemPct, 0, 100)}%`;
  $("demand-label").textContent = deck.demandLabel;
  $("actual-label").textContent = deck.actualLabel;
  $("slider-note").textContent = auto
    ? `${mode.toUpperCase()} drives — slider locked. Pick "You drive" for control.`
    : deck.note;
  $("scale-low").textContent = deck.scaleLow;
  $("scale-high").textContent = deck.scaleHigh;
  $("mv-label").textContent = deck.mvLabel;
  $("demand-value").textContent = fmt(auto ? state.demandPct : demand, 1, "%");
  $("stem-value").textContent = fmt(state.stemPct, 1, "%");
  $("mode-note").textContent = auto
    ? `${mode.toUpperCase()} drives — slider locked. Switching resets.`
    : "You drive — slider live. Switching resets.";

  setGate("btn-start", phase === "idle" || phase === "paused");
  setGate("btn-pause", phase === "running" || phase === "paused");
  setGate("btn-reset", true);
  // Terminal state: speed/seed look as dead as they are until Reset.
  setGate("btn-speed", phase !== "finished");
  setGate("btn-seed", phase !== "finished");
  $("btn-start").textContent = phase === "paused" ? "Resume" : phase === "idle" ? "▶ Start run" : "Start run";
  $("btn-start").classList.toggle("ready", phase === "idle");
  const attemptChip = $("attempt-chip");
  attemptChip.textContent = practice ? "Practice — rehearsed" : "Scored attempt";
  attemptChip.classList.toggle("practice", practice);
  $("keyboard-hint").textContent = unit === 2
    ? "←/→ arrow keys nudge power ±1%" : "←/→ arrow keys nudge demand ±1%";
  $("btn-pause").textContent = phase === "paused" ? "Resume" : "Pause";
  $("gate-hint").textContent = phase === "finished" ? "Run finished — Reset starts a fresh run with the same disturbances."
    : phase === "running" ? "Running at 1× = scored. Pause/speed = practice run."
    : phase === "paused" ? "Paused — the process is frozen. Resume when ready."
    : auto ? `${mode.toUpperCase()} will drive the valve. Press Start and watch. Scored ranking redraws the seed — rehearsed runs don't count.`
    : unit === 2 ? "You drive the heater — correct, then wait out the dead time. Scored ranking redraws the seed — rehearsed runs don't count."
    : "You drive the valve; the stem lags — anticipate. Scored ranking redraws the seed — rehearsed runs don't count.";

  const pseudo = $("pseudonym") as HTMLInputElement;
  const pseudoLocked = phase === "running" || phase === "paused";
  pseudo.readOnly = pseudoLocked;
  pseudo.setAttribute("aria-disabled", String(pseudoLocked));
  $("pseudonym-state").textContent = pseudoLocked
    ? "locked during run"
    : pseudo.value.trim()
      ? "scores recorded locally under this name"
      : "optional · scores stay local";

  document.querySelectorAll("#unit-switcher button").forEach((b, i) =>
    b.setAttribute("aria-pressed", String(i + 1 === unit)));
  document.querySelectorAll("#mode-switcher button").forEach((b) => {
    const el = b as HTMLElement;
    el.setAttribute("aria-pressed", String(el.dataset.mode === mode));
    el.setAttribute("aria-disabled", String(el.dataset.mode === "mpc" && !stage2Unlocked));
    el.title = el.dataset.mode === "mpc" && !stage2Unlocked
      ? "Locked — finish Stage 1 (Manual vs PID) to unlock Stage 2 vs MPC" : "";
  });

  const card = $("scorecard");
  const showCard = phase === "finished" && !scorecardDismissed;
  card.hidden = !showCard;
  if (showCard) {
    // Sit directly below the measured banner (trip/done), never over
    // it, whatever height the banner wrapped to. CSS top is fallback.
    card.style.top = `${banner.offsetTop + banner.offsetHeight + 6}px`;
  }
  if (showCard) {
    const grossPts = Math.round(finite(state.timeInSpecS) * 10);
    const penaltyPts = state.tripped ? DESIGN.tripPenaltyPts : 0;
    const rows: [string, string][] = [
      ["Score arithmetic",
        `${grossPts} gross − ${penaltyPts} trip penalty = ${Math.max(0, grossPts - penaltyPts)} (floor 0)`],
      ["Score", `${fmt(Math.floor(finite(state.score)), 0)} pts (par ~${PAR_PTS[unit]})`],
      ["Time in spec", `${fmt(finite(state.timeInSpecS), 1)} s of ${fmt(state.durationS, 0)} s`],
      ...(state.tripped ? [["Trip penalty", "−100 pts; run forfeited"] as [string, string]] : []),
      ["Valve travel", `${fmt(finite(state.valveTravelPct), 0)} %-points`],
      ["Closest trip margin", `${fmt(finite(state.closestTripMargin), 1)} ${state.pvUnit}`],
      ["Peak overshoot", `${fmt(finite(state.peakOvershoot), 1)} ${state.pvUnit}`],
      ["Seed", `#${currentSeed} (${seedMode})`],
      ["Attempt", practice ? "Practice — rehearsed" : "Scored attempt"],
      ["Scoring", "Time-in-band only; travel/overshoot unscored"],
    ];
    $("scorecard-rows").innerHTML = rows
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
    const finalScore = Math.floor(finite(state.score));
    const par = PAR_PTS[unit];
    $("scorecard-grade").textContent = state.tripped
      ? `${finalScore} pts — par ~${par} · trip ended it early (−100).`
      : finalScore >= par
        ? `${finalScore} pts — par ~${par}: par beaten. ${unit === 4 ? "Now beat the machine." : "Try a fresh seed."}`
        : `${finalScore} pts — par ~${par}: ${par - finalScore} pts short of par.`;
    $("scorecard-diagnosis").textContent =
      state.causalDiagnosis || "Run finished — no diagnosis recorded.";
    $("btn-scorecard-next").textContent = `Next: Unit ${unit % 4 + 1}`;
  }

  updateMimic();
  drawChart();
  drawMvStrip();
}

function resetRun(freshAttempt = false): void {
  // Resetting after a finished/tripped run on the same seed is a
  // rehearsed retry; a fresh seed / new unit / new driver is scored.
  if (freshAttempt) practice = false;
  else if (phase === "finished" && seedMode === "benchmark") practice = true;
  else if (seedMode === "fresh") practice = false;
  if (seedMode === "fresh") {
    currentSeed = 1 + Math.floor(Math.random() * 99999);
    ghosts = null;
  } else if (currentSeed !== 1) {
    currentSeed = 1;
    ghosts = null;
  }
  scorecardDismissed = false;
  practiceNotice = "";
  streakS = 0;
  prevInSpec = true;
  prevDisturbance = false;
  state = createUnit(unit, currentSeed, mode);
  demand = clamp(state.demandPct, 0, 100);
  ($("demand") as HTMLInputElement).value = String(demand);
  history = [{
    t: 0, pv: finite(state.pv), sp: finite(state.sp),
    demand: finite(state.demandPct), stem: finite(state.stemPct),
  }];
  phase = "idle";
  reported = false;
  $("mimic").innerHTML = MIMICS[unit]();
  if (unit === 4) ensureGhosts();
  render();
}

function finishIfDone(): void {
  if ((state.finished || state.tripped) && phase === "running") {
    phase = "finished";
    if (state.tripped) blip(160, 0.35);
    // Only a human-driven Stage 1 finish unlocks Stage 2; PID-drive is
    // a demonstration and must not unlock it.
    if (unit === 4 && mode === "manual") stage2Unlocked = true;
    if (!reported) { reported = true; sync.reportScore(unit, finite(state.score)); }
  }
}

function frame(ts: number): void {
  const rawDt = lastTs ? (ts - lastTs) / 1000 : 0;
  lastTs = ts;
  const dt = clamp(rawDt, 0, 0.1) * speed; // tab pause must not spike physics
  if (phase === "running" && dt > 0) {
    state = stepUnit(state, demand, dt);
    streakS = state.inSpec && !state.tripped ? streakS + dt : 0;
    if (state.inSpec !== prevInSpec) {
      blip(state.inSpec ? 880 : 440, 0.07);
      prevInSpec = state.inSpec;
    }
    if (state.disturbanceActive && !prevDisturbance) blip(660, 0.12);
    prevDisturbance = state.disturbanceActive;
    history.push({
      t: finite(state.tS), pv: finite(state.pv), sp: finite(state.sp),
      demand: finite(state.demandPct), stem: finite(state.stemPct),
    });
    finishIfDone();
  }
  render();
  const app = $("app");
  if (app.dataset.calcStatus !== "ready") app.dataset.calcStatus = "ready";
  requestAnimationFrame(frame);
}

/* ---------------- Wiring ---------------- */

function buildSwitchers(): void {
  const nav = $("unit-switcher");
  ([1, 2, 3, 4] as UnitId[]).forEach((u) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `Unit ${u}`;
    b.setAttribute("aria-pressed", String(u === unit));
    b.addEventListener("click", () => { unit = u; if (u !== 4) mode = "manual"; resetRun(true); });
    nav.appendChild(b);
  });
  const modes = $("mode-switcher");
  [["manual", "You drive"], ["pid", "PID drives"], ["mpc", "MPC drives"]].forEach(([value, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.dataset.mode = value;
    b.setAttribute("aria-pressed", String(value === mode));
    b.addEventListener("click", () => {
      ensureAudio();
      if (value === "mpc" && !stage2Unlocked) {
        $("gate-hint").textContent =
          "MPC is locked — finish Stage 1 (Manual vs PID) to unlock Stage 2 vs MPC.";
        return;
      }
      if (mode === value) {
        $("gate-hint").textContent = `${label} already selected — switching mode resets the run.`;
        return;
      }
      mode = value; resetRun(true);
      $("gate-hint").textContent = `Switched to ${label} — run reset. Press Start run.`;
    });
    modes.appendChild(b);
  });
}

function wire(): void {
  const slider = $("demand") as HTMLInputElement;
  slider.addEventListener("input", () => {
    ensureAudio();
    if (unit === 4 && mode !== "manual") {
      slider.value = String(clamp(state.demandPct, 0, 100));
      $("gate-hint").textContent = `${mode.toUpperCase()} is driving the valve — switch to Manual to take control yourself.`;
      return;
    }
    demand = clamp(parseFloat(slider.value), 0, 100);
    render();
  });
  $("btn-start").addEventListener("click", () => {
    ensureAudio();
    if (phase === "idle" || phase === "paused") { phase = "running"; render(); }
    else $("gate-hint").textContent = phase === "finished"
      ? "This run is over — press Reset for a fresh run." : "Already running — Pause freezes the process.";
  });
  $("btn-pause").addEventListener("click", () => {
    if (phase === "running") {
      phase = "paused";
      if (!practice) practiceNotice = "Paused — this run is now Practice (rehearsed), not scored.";
      practice = true;
    }
    else if (phase === "paused") phase = "running";
    else { $("gate-hint").textContent = "Nothing to pause yet — press Start run first."; return; }
    render();
  });
  $("btn-reset").addEventListener("click", () => { ensureAudio(); resetRun(); });
  const setDrawer = (open: boolean): void => {
    const drawer = $("drawer");
    drawer.hidden = !open;
    if (open) {
      // The drawer is a cheat sheet mid-run: opening it once the run
      // has started reclassifies to practice, with notice. Reading it
      // at READY before Start is free — audit material must not punish
      // curiosity before the clock runs.
      if ((phase === "running" || phase === "paused") && !practice) {
        practice = true;
        practiceNotice = "Drawer opened — this run is now Practice (rehearsed), not scored.";
      }
    }
    $("btn-drawer").setAttribute("aria-expanded", String(open));
    $("btn-drawer").textContent = open
      ? "Under the hood ▾" : "Under the hood (practice if running) ▸";
    render();
    if (open) {
      // Drawer top from the measured banner (post-render, so the
      // practice notice is already in): clears banner bottom by 4px
      // whatever height the banner wrapped to. CSS top is fallback.
      const banner = $("banner");
      const top = banner.offsetTop + banner.offsetHeight + 4;
      drawer.style.top = `${top}px`;
      drawer.style.maxHeight = `calc(100% - ${top + 14}px)`;
      drawer.scrollTop = 0; // always start at the top: fair-play first
    }
  };
  $("btn-drawer").addEventListener("click", () => {
    ensureAudio();
    setDrawer($("drawer").hidden);
  });
  $("btn-drawer-close").addEventListener("click", () => setDrawer(false));
  $("btn-scorecard-close").addEventListener("click", () => {
    scorecardDismissed = true; render();
  });
  $("btn-scorecard-reset").addEventListener("click", () => {
    ensureAudio(); resetRun();
  });
  $("btn-scorecard-next").addEventListener("click", () => {
    ensureAudio();
    unit = (unit % 4 + 1) as UnitId;
    if (unit !== 4) mode = "manual";
    resetRun(true);
  });
  $("btn-speed").addEventListener("click", () => {
    ensureAudio();
    if (phase === "finished") {
      $("gate-hint").textContent = "Run over — speed is locked until Reset starts a fresh run.";
      return;
    }
    speed = speed === 1 ? 2 : speed === 2 ? 4 : 1;
    // Live multiplier, refreshed on every change: a stale "Speed 2x"
    // notice must never survive the move to 4x (banner is its one home).
    if (speed !== 1) {
      practiceNotice = `Speed ${speed}× — this run is now Practice (rehearsed), not scored.`;
    }
    if (speed !== 1) practice = true;
    if (speed === 1 && practiceNotice.startsWith("Speed ")) practiceNotice = "";
    render();
  });
  $("btn-seed").addEventListener("click", () => {
    ensureAudio();
    if (phase === "finished") {
      $("gate-hint").textContent = "Run over — seed is locked until Reset starts a fresh run.";
      return;
    }
    seedMode = seedMode === "benchmark" ? "fresh" : "benchmark";
    ghosts = null;
    resetRun();
    $("gate-hint").textContent = seedMode === "benchmark"
      ? "Benchmark seed #1 — same disturbances every run."
      : `Fresh seed #${currentSeed} — a new random seed on every reset.`;
  });
  $("btn-mute").addEventListener("click", () => {
    muted = !muted;
    if (!muted) ensureAudio();
    $("gate-hint").textContent = muted ? "Sound cues muted." : "Sound cues on.";
    render();
  });
  slider.addEventListener("keydown", (event) => {
    ensureAudio();
    const keys: Record<string, number> = {
      ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1,
      PageUp: 5, PageDown: -5,
    };
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      if (unit === 4 && mode !== "manual") return;
      demand = event.key === "Home" ? 0 : 100;
      slider.value = String(demand); render();
    } else if (event.key in keys) {
      event.preventDefault();
      if (unit === 4 && mode !== "manual") {
        $("gate-hint").textContent =
          `${mode.toUpperCase()} is driving the valve — keyboard locked with the slider.`;
        return;
      }
      demand = clamp(demand + keys[event.key], 0, 100);
      slider.value = String(demand); render();
    }
  });
  const pseudo = $("pseudonym") as HTMLInputElement;
  pseudo.addEventListener("change", () => {
    sync.join(pseudo.value);
    $("gate-hint").textContent = pseudo.value.trim()
      ? `Scores recorded locally under “${pseudo.value.trim().slice(0, 24)}” (this device only).`
      : "No pseudonym set — scores stay anonymous and local on this device.";
    render();
  });
  window.addEventListener("resize", render);
}

buildSwitchers();
wire();
resetRun();
requestAnimationFrame(frame);
