/**
 * UC CHE Hands-On — shared student shell for Units 1-4.
 * Consumes only the frozen solver contract (createUnit/stepUnit/UNIT_INFO)
 * and the sync seam. All formatting/rounding happens here, at the render
 * boundary; the solver stays pure. No external assets.
 */
import { createUnit, stepUnit, UNIT_INFO } from "../solver/units.ts";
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
let animT = 0;

const finite = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);
const fmt = (v: number, digits: number, suffix = ""): string =>
  Number.isFinite(v) ? `${v.toFixed(digits)}${suffix}` : "—";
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
    note: "Thumb = your demand · shaded bar = actual stem catching up (actuator lag)",
    scaleLow: "0% closed", scaleHigh: "100% open",
    aria: "Inflow valve demand percent", mvLabel: "Valve demand vs stem %",
  },
  2: {
    demandLabel: "Commanded power", actualLabel: "Actual power",
    note: "Thumb = command · shaded bar = actual power catching up (heater lag ~1.65 s mean; the 6.5 s pipe dead time is separate)",
    scaleLow: "0% off", scaleHigh: "100% full power",
    aria: "Heater commanded power percent", mvLabel: "Heater command vs actual power %",
  },
  3: {
    demandLabel: "Demand", actualLabel: "Stem",
    note: "Thumb = your demand · shaded bar = stem catching up · more coolant → temperature falls",
    scaleLow: "0% closed · warmer", scaleHigh: "100% open · colder",
    aria: "Coolant valve demand percent — more coolant makes the reactor colder",
    mvLabel: "Coolant demand vs stem %",
  },
  4: {
    demandLabel: "Demand", actualLabel: "Stem",
    note: "Thumb = your demand · shaded bar = stem catching up · more coolant → temperature falls",
    scaleLow: "0% closed · warmer", scaleHigh: "100% open · colder",
    aria: "Coolant valve demand percent — more coolant makes the reactor colder",
    mvLabel: "Coolant demand vs stem %",
  },
};

/* ---------------- Mimics (inline SVG, palette colours only) ----------------
   One drawing language across units: 5px process pipes with flow arrows,
   3px vessel outlines, 12px grey uppercase stream labels inset clear of
   every line, one bold PV value. viewBox 320x370; nothing crosses a label. */

const INK = "#000000", CRIMSON = "#E00122", EMERALD = "#15803D", AMBER = "#D97706";
const GREY = "#737373", DGREY = "#404040", LGREY = "#D4D4D4", SURFACE = "#F8FAFC", WHITE = "#FFFFFF";

const pipe = (d: string, colour = INK): string =>
  `<path d="${d}" fill="none" stroke="${colour}" stroke-width="5" stroke-linejoin="round"/>`;
const label = (x: number, y: number, text: string, anchor = "start", colour = GREY, size = 12, weight = 400): string =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" fill="${colour}">${text}</text>`;
/** Flow arrowhead at (x,y) pointing in direction deg (0 = right, 90 = down). */
const arrow = (x: number, y: number, deg: number): string =>
  `<path d="M -7 -6 L 8 0 L -7 6 Z" fill="${INK}" transform="translate(${x} ${y}) rotate(${deg})"/>`;

function valveSvg(x: number, y: number, id: string): string {
  return `<g stroke="${INK}" stroke-width="2" fill="${WHITE}">
    <path d="M ${x - 16} ${y - 11} L ${x + 16} ${y + 11} L ${x + 16} ${y - 11} L ${x - 16} ${y + 11} Z"/>
    <line x1="${x}" y1="${y}" x2="${x}" y2="${y - 26}"/>
    <path d="M ${x - 14} ${y - 26} A 14 10 0 0 1 ${x + 14} ${y - 26} Z" fill="${LGREY}"/>
  </g><text id="${id}" x="${x}" y="${y + 30}" text-anchor="middle" font-size="12" fill="${INK}">stem —</text>`;
}

function tankMimic(): string {
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Tank with inflow valve and outflow">
    ${label(16, 62, "INFLOW")}
    ${pipe("M 16 88 L 185 88 L 185 118")}
    ${arrow(38, 88, 0)}${arrow(185, 112, 90)}
    ${valveSvg(92, 88, "m-valve-label")}
    <rect x="105" y="120" width="160" height="210" fill="${SURFACE}" stroke="${INK}" stroke-width="3"/>
    <rect id="m-level" x="108" y="230" width="154" height="97" fill="${EMERALD}" opacity="0.55"/>
    <line id="m-sp-line" x1="98" y1="220" x2="272" y2="220" stroke="${INK}" stroke-width="2" stroke-dasharray="7 5"/>
    <text id="m-sp-label" x="94" y="224" text-anchor="end" font-size="12" fill="${INK}">SP</text>
    ${label(94, 126, "100% TRIP", "end", CRIMSON, 12, 700)}
    ${label(94, 334, "0% TRIP", "end", CRIMSON, 12, 700)}
    <text id="m-pv-label" x="185" y="152" text-anchor="middle" font-size="16" font-weight="700" fill="${INK}">level —</text>
    ${pipe("M 265 302 L 294 302 L 294 332")}
    ${arrow(294, 330, 90)}
    ${label(306, 356, "OUTFLOW (disturbance)", "end")}
  </svg>`;
}

function thermalMimic(): string {
  let segs = "";
  for (let i = 0; i < 8; i++) {
    segs += `<rect class="m-wave" x="${128 + i * 20.5}" y="178" width="18" height="38" fill="${LGREY}"/>`;
  }
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Heated pipe with transport delay">
    ${label(16, 124, "INLET")}
    ${label(205, 140, "PLUG-FLOW PIPE", "middle")}
    ${label(205, 157, "heat takes ~6.5 s to arrive", "middle", GREY, 11)}
    ${pipe("M 14 197 L 304 197")}
    ${segs}
    <rect x="122" y="174" width="176" height="46" fill="none" stroke="${INK}" stroke-width="3"/>
    <rect x="28" y="146" width="94" height="102" rx="10" fill="${SURFACE}" stroke="${INK}" stroke-width="3"/>
    ${pipe("M 14 197 L 122 197")}
    ${label(75, 168, "HEATER", "middle")}
    <path d="M 42 228 q 9 -30 18 0 q 9 -30 18 0 q 9 -30 18 0" fill="none" stroke="${AMBER}" stroke-width="5"/>
    ${arrow(112, 197, 0)}${arrow(300, 197, 0)}
    <circle cx="272" cy="104" r="17" fill="${WHITE}" stroke="${INK}" stroke-width="3"/>
    <text x="272" y="109" text-anchor="middle" font-size="13" font-weight="700" fill="${INK}">T</text>
    <line x1="272" y1="121" x2="272" y2="174" stroke="${INK}" stroke-width="2.5"/>
    ${label(248, 108, "SENSOR", "end")}
    ${label(306, 242, "OUTLET", "end")}
    <text id="m-valve-label" x="75" y="270" text-anchor="middle" font-size="12" fill="${INK}">power —</text>
    ${label(75, 288, "heater lag ~1.65 s", "middle", GREY, 11)}
    <path d="M 128 262 L 128 270 L 292 270 L 292 262" fill="none" stroke="${GREY}" stroke-width="2"/>
    ${label(210, 290, "6.5 s transport dead time", "middle", GREY, 11)}
    <text id="m-pv-label" x="160" y="330" text-anchor="middle" font-size="16" font-weight="700" fill="${INK}">outlet —</text>
  </svg>`;
}

function cstrMimic(): string {
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Exothermic reactor with cooling jacket">
    ${label(160, 44, "More coolant → temperature falls", "middle", INK, 12.5, 700)}
    ${label(16, 76, "FEED")}
    ${label(304, 76, "PRODUCT", "end")}
    ${pipe("M 16 92 L 140 92 L 140 116")}
    ${arrow(52, 92, 0)}${arrow(140, 110, 90)}
    ${pipe("M 190 116 L 190 92 L 302 92")}
    ${arrow(262, 92, 0)}
    <rect x="104" y="118" width="120" height="196" rx="24" fill="${SURFACE}" stroke="${GREY}" stroke-width="9"/>
    <rect id="m-glow" x="116" y="130" width="96" height="172" rx="16" fill="${AMBER}" opacity="0.35"/>
    <rect x="116" y="130" width="96" height="172" rx="16" fill="none" stroke="${INK}" stroke-width="3"/>
    <g id="m-agitator" stroke="${INK}" stroke-width="4">
      <line x1="164" y1="118" x2="164" y2="272"/>
      <line x1="134" y1="256" x2="194" y2="256"/>
      <line x1="140" y1="272" x2="188" y2="272"/>
    </g>
    <rect x="120" y="140" width="88" height="46" rx="8" fill="${WHITE}" opacity="0.92"/>
    <text id="m-pv-label" x="164" y="162" text-anchor="middle" font-size="16" font-weight="800" fill="${INK}">—</text>
    ${label(164, 179, "REACTOR TEMP", "middle", GREY, 10)}
    ${pipe("M 224 158 L 270 158 L 270 328", LGREY)}
    ${arrow(270, 326, 90)}
    ${label(304, 352, "JACKET OUT", "end")}
    ${label(16, 300, "COOLANT")}
    ${pipe("M 14 336 L 140 336 L 140 316")}
    ${arrow(104, 336, 0)}${arrow(140, 320, -90)}
    ${valveSvg(58, 336, "m-valve-label")}
  </svg>`;
}

const MIMICS: Record<UnitId, () => string> = { 1: tankMimic, 2: thermalMimic, 3: cstrMimic, 4: cstrMimic };
const CAPTIONS: Record<UnitId, string> = {
  1: "In − Out = Accumulation. The stem lags your demand — brake early, overflow ends the run.",
  2: "Two delays stack: heater power lags your slider (~1.65 s mean), then the heat needs 6.5 s to travel the pipe. Small moves, then wait.",
  3: "Hotter reacts faster, which makes it hotter. More coolant → temperature falls; coolant is your only brake — quench ends the run too.",
  4: "Same reactor, same disturbances, three controllers. Faint ghost traces show the PID and MPC benchmark runs. Watch what knowing the future is worth.",
};

function updateMimic(): void {
  const pv = finite(state.pv), stem = finite(state.stemPct);
  const valve = document.getElementById("m-valve-label");
  if (valve) valve.textContent = `${unit === 2 ? "power" : "stem"} ${fmt(stem, 0, "%")}`;
  const pvLabel = document.getElementById("m-pv-label");
  if (unit === 1) {
    const level = document.getElementById("m-level");
    const h = clamp(pv, 0, 100) / 100 * 204;
    if (level) { level.setAttribute("y", String(327 - h)); level.setAttribute("height", String(h)); }
    const spY = 327 - clamp(state.sp, 0, 100) / 100 * 204;
    const spLine = document.getElementById("m-sp-line");
    if (spLine) { spLine.setAttribute("y1", String(spY)); spLine.setAttribute("y2", String(spY)); }
    const spLabel = document.getElementById("m-sp-label");
    if (spLabel) spLabel.setAttribute("y", String(spY + 4));
    if (pvLabel) pvLabel.textContent = `level ${fmt(pv, 1, "%")}`;
  } else if (unit === 2) {
    const heat = clamp((pv - state.bandLow) / Math.max(1, state.tripHigh - state.bandLow), 0, 1);
    document.querySelectorAll(".m-wave").forEach((seg, i) => {
      const wave = 0.5 + 0.5 * Math.sin(animT * 2.4 - i * 0.85);
      const hot = clamp(heat * 0.75 + wave * 0.35 * clamp(stem / 100, 0, 1), 0, 1);
      seg.setAttribute("fill", hot > 0.72 ? CRIMSON : hot > 0.42 ? AMBER : hot > 0.18 ? LGREY : SURFACE);
      seg.setAttribute("opacity", String(0.45 + 0.55 * hot));
    });
    if (pvLabel) pvLabel.textContent = `outlet ${fmt(pv, 1)} ${state.pvUnit}`;
  } else {
    const glow = document.getElementById("m-glow");
    const danger = clamp((pv - state.bandHigh) / Math.max(1, state.tripHigh - state.bandHigh), 0, 1);
    const cold = clamp((state.bandLow - pv) / Math.max(1, state.bandLow - state.tripLow), 0, 1);
    if (glow) {
      glow.setAttribute("fill", danger > 0.05 ? CRIMSON : cold > 0.05 ? LGREY : state.inSpec ? EMERALD : AMBER);
      glow.setAttribute("opacity", String(0.3 + 0.55 * Math.max(danger, cold, state.inSpec ? 0.25 : 0.4)));
    }
    const agitator = document.getElementById("m-agitator");
    if (agitator) agitator.setAttribute("transform", `rotate(${Math.sin(animT * 3) * 10} 164 220)`);
    if (pvLabel) pvLabel.textContent = `${fmt(pv, 1)} ${state.pvUnit}`;
  }
}

/* ---------------- Unit 4 ghost benchmarks ----------------
   PID and MPC runs on the same seed, precomputed headlessly once and
   cached: the showdown evidence is on screen before the student starts. */

function ensureGhosts(): Ghost[] {
  if (ghosts) return ghosts;
  ghosts = (["pid", "mpc"] as const).map((ghostMode) => {
    let s = createUnit(4, 1, ghostMode);
    const points = [{ t: 0, pv: finite(s.pv) }];
    while (!s.finished && !s.tripped) {
      s = stepUnit(s, 50, 0.2);
      points.push({ t: finite(s.tS), pv: finite(s.pv) });
    }
    return { mode: ghostMode, points, score: finite(s.score), tripped: s.tripped };
  });
  return ghosts;
}

/* ---------------- Strip charts ----------------
   PV axis is zoomed per unit, centred on the setpoint schedule, so the
   scoring band occupies a substantial fraction of the height. Trips
   outside the span become labelled crimson edge markers. Ticks are
   round and evenly spaced. The MV strip shares the time axis. */

const AXIS: Record<UnitId, { lo: number; hi: number; tick: number }> = {
  1: { lo: 30, hi: 70, tick: 10 },
  2: { lo: 52, hi: 80, tick: 4 },
  3: { lo: 348, hi: 376, tick: 4 },
  4: { lo: 348, hi: 376, tick: 4 },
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
  const padT = 14, padB = 24;
  const plotW = w - PAD_L - PAD_R, plotH = h - padT - padB;
  const dur = Math.max(1, finite(state.durationS, 90));
  const { lo, hi, tick } = AXIS[unit];
  const x = (t: number): number => PAD_L + clamp(t / dur, 0, 1) * plotW;
  const y = (v: number): number =>
    padT + (1 - clamp((finite(v, lo) - lo) / (hi - lo), 0, 1)) * plotH;

  ctx.font = "11px Inter, system-ui, sans-serif";
  // target band
  ctx.fillStyle = EMERALD; ctx.globalAlpha = 0.18;
  ctx.fillRect(PAD_L, y(state.bandHigh), plotW, Math.max(2, y(state.bandLow) - y(state.bandHigh)));
  ctx.globalAlpha = 1;
  // grid + round PV ticks
  ctx.strokeStyle = LGREY; ctx.fillStyle = GREY; ctx.lineWidth = 1; ctx.textAlign = "right";
  for (let v = lo; v <= hi + 1e-9; v += tick) {
    ctx.beginPath(); ctx.moveTo(PAD_L, y(v)); ctx.lineTo(PAD_L + plotW, y(v)); ctx.stroke();
    ctx.fillText(fmt(v, 0), PAD_L - 7, y(v) + 4);
  }
  ctx.textAlign = "center";
  const step = timeTickStep(dur);
  for (let t = 0; t <= dur + 1e-9; t += step) ctx.fillText(`${t}s`, x(t), h - 7);
  ctx.textAlign = "left"; ctx.fillStyle = GREY;
  ctx.fillText(state.pvUnit, 6, padT + 4);
  // trips: dashed line in span, else labelled edge marker with value + unit
  ctx.font = "bold 11px Inter, system-ui, sans-serif";
  for (const trip of [state.tripHigh, state.tripLow]) {
    const text = `TRIP ${fmt(trip, 0)} ${state.pvUnit}`;
    if (trip >= lo && trip <= hi) {
      ctx.strokeStyle = CRIMSON; ctx.lineWidth = 1.6; ctx.setLineDash([7, 5]);
      ctx.beginPath(); ctx.moveTo(PAD_L, y(trip)); ctx.lineTo(PAD_L + plotW, y(trip)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = CRIMSON;
      ctx.fillText(text, PAD_L + 6, trip === state.tripHigh ? y(trip) - 5 : y(trip) + 15);
    } else {
      const top = trip > hi;
      const yy = top ? padT : padT + plotH;
      ctx.fillStyle = CRIMSON;
      ctx.beginPath();
      ctx.moveTo(PAD_L + 6, top ? yy + 9 : yy - 9);
      ctx.lineTo(PAD_L + 18, top ? yy + 9 : yy - 9);
      ctx.lineTo(PAD_L + 12, top ? yy + 1 : yy - 1);
      ctx.closePath(); ctx.fill();
      ctx.fillText(`${text} ${top ? "↑" : "↓"}`, PAD_L + 24, top ? yy + 11 : yy - 3);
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
    points.forEach((p, i) => {
      const px = x(p.t), py = y(p.v);
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  };
  // ghost benchmarks under the live trace (Unit 4 showdown evidence):
  // PID = dark-grey dashed, MPC = black dotted — distinct from each other,
  // from the solid live PV trace, and from the amber MV strip.
  if (unit === 4) {
    for (const ghost of ensureGhosts()) {
      const isPid = ghost.mode === "pid";
      trace(
        ghost.points.map((p) => ({ t: p.t, v: p.pv })),
        isPid ? DGREY : INK, isPid ? 2.2 : 2.6, isPid ? [9, 5] : [2, 4], 0.9,
      );
      const end = ghost.points[ghost.points.length - 1];
      if (end) {
        ctx.save();
        ctx.font = "700 11px Inter, system-ui, sans-serif";
        ctx.fillStyle = isPid ? DGREY : INK;
        ctx.textAlign = "right";
        ctx.fillText(isPid ? "PID ghost" : "MPC ghost", x(end.t) - 4, y(end.pv) + (isPid ? 16 : -8));
        ctx.restore();
      }
    }
  }
  // setpoint dashed, drawn after the band so it stays visible through it
  trace(history.map((p) => ({ t: p.t, v: p.sp })), INK, 1.8, [7, 5], 0.65);
  trace(history.map((p) => ({ t: p.t, v: p.pv })), INK, 2.6, []);
  if (history.length) {
    const last = history[history.length - 1];
    ctx.fillStyle = state.tripped ? CRIMSON : state.inSpec ? EMERALD : AMBER;
    ctx.beginPath(); ctx.arc(x(last.t), y(last.pv), 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = WHITE; ctx.lineWidth = 2; ctx.stroke();
  }
}

function drawMvStrip(): void {
  const setup = setupCanvas("mv-chart");
  if (!setup) return;
  const { ctx, w, h } = setup;
  const padT = 6, padB = 6;
  const plotW = w - PAD_L - PAD_R, plotH = h - padT - padB;
  const dur = Math.max(1, finite(state.durationS, 90));
  const x = (t: number): number => PAD_L + clamp(t / dur, 0, 1) * plotW;
  const y = (v: number): number => padT + (1 - clamp(v, 0, 100) / 100) * plotH;
  ctx.font = "10px Inter, system-ui, sans-serif";
  ctx.strokeStyle = LGREY; ctx.fillStyle = GREY; ctx.lineWidth = 1; ctx.textAlign = "right";
  for (const v of [0, 50, 100]) {
    ctx.beginPath(); ctx.moveTo(PAD_L, y(v)); ctx.lineTo(PAD_L + plotW, y(v)); ctx.stroke();
    ctx.fillText(String(v), PAD_L - 7, y(v) + 3);
  }
  const line = (pick: (p: Point) => number, colour: string, width: number): void => {
    if (history.length < 2) return;
    ctx.strokeStyle = colour; ctx.lineWidth = width;
    ctx.beginPath();
    history.forEach((p, i) => {
      const px = x(p.t), py = y(pick(p));
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    });
    ctx.stroke();
  };
  line((p) => p.stem, AMBER, 3);
  line((p) => p.demand, CRIMSON, 1.8);
}

/* ---------------- Shell state / rendering ---------------- */

function setGate(id: string, enabled: boolean): void {
  $(id).setAttribute("aria-disabled", String(!enabled));
}

function render(): void {
  const info = UNIT_INFO[unit];
  const deck = DECK[unit];
  $("unit-title").textContent = info.title;
  $("unit-subtitle").textContent = info.subtitle;
  $("briefing").textContent = info.briefing;
  $("pv-label").textContent = info.pvLabel;
  $("control-label").textContent = info.controlLabel;
  $("mimic-caption").textContent = CAPTIONS[unit];
  ($("mpc-disclosure") as HTMLElement).hidden = unit !== 4;
  ($("mode-row") as HTMLElement).hidden = unit !== 4;
  ($("ghost-row") as HTMLElement).hidden = unit !== 4;
  ($("legend-pid") as HTMLElement).hidden = unit !== 4;
  ($("legend-mpc") as HTMLElement).hidden = unit !== 4;

  $("hud-timer").textContent = `${fmt(state.tS, 1)} / ${fmt(state.durationS, 0)} s`;
  $("hud-score").textContent = fmt(Math.round(finite(state.score)), 0);
  $("score-rule").textContent =
    `10 pts/s in band · max ${fmt(Math.round(finite(state.durationS) * 10), 0)}`;
  const pvEl = $("pv-value");
  pvEl.textContent = `${fmt(state.pv, 1)} ${state.pvUnit}`;
  pvEl.className = state.inSpec ? "in-spec" : "out-spec";
  $("sp-value").textContent = `${fmt(state.sp, 1)} ${state.pvUnit}`;
  $("band-value").textContent = `${fmt(state.bandLow, 1)}–${fmt(state.bandHigh, 1)} ${state.pvUnit}`;
  $("message").textContent = state.message || "";

  if (unit === 4) {
    const [pid, mpc] = ensureGhosts();
    $("ghost-manual").textContent =
      `Manual (you, live): ${fmt(Math.round(finite(state.score)), 0)} pts`;
    $("ghost-pid").textContent =
      `PID benchmark: ${fmt(Math.round(pid.score), 0)} pts${pid.tripped ? " (tripped)" : ""}`;
    $("ghost-mpc").textContent =
      `MPC benchmark: ${fmt(Math.round(mpc.score), 0)} pts${mpc.tripped ? " (tripped)" : ""}`;
  }

  const pill = $("safety-pill");
  if (state.tripped) { pill.textContent = "TRIPPED"; pill.className = "safety-pill trip"; }
  else if (phase === "finished") { pill.textContent = "FINISHED"; pill.className = "safety-pill"; }
  else if (phase === "paused") { pill.textContent = "PAUSED"; pill.className = "safety-pill warn"; }
  else if (phase === "idle") { pill.textContent = "READY"; pill.className = "safety-pill idle"; }
  else if (state.inSpec) { pill.textContent = "SAFE · IN SPEC"; pill.className = "safety-pill"; }
  else { pill.textContent = "OUT OF SPEC"; pill.className = "safety-pill warn"; }

  const banner = $("banner");
  if (state.tripped) {
    banner.className = "show trip";
    banner.textContent = `SAFETY TRIP — ${state.tripReason || "limit exceeded"}. Run over; score kept: ${fmt(Math.round(finite(state.score)), 0)} pts. Reset to try again.`;
  } else if (phase === "finished") {
    banner.className = "show done";
    banner.textContent = `Run complete — ${fmt(Math.round(finite(state.score)), 0)} time-in-spec points (${fmt(finite(state.score) / 10, 1)} s in the band). Reset to run it again.`;
  } else if (phase === "idle") {
    banner.className = "show info";
    banner.textContent = "Read the briefing, set your starting demand, then press Start run.";
  } else {
    banner.className = ""; banner.textContent = "";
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
    ? `${mode.toUpperCase()} is driving the coolant valve — slider locked. Switch to Manual to take control yourself.`
    : deck.note;
  $("scale-low").textContent = deck.scaleLow;
  $("scale-high").textContent = deck.scaleHigh;
  $("mv-label").textContent = deck.mvLabel;
  $("demand-value").textContent = fmt(auto ? state.demandPct : demand, 1, "%");
  $("stem-value").textContent = fmt(state.stemPct, 1, "%");
  $("mode-note").textContent = auto
    ? `${mode.toUpperCase()} controls this run; you watch and compare against the ghost traces.`
    : "You control this run. PID and MPC ghost benchmarks are already on the chart.";

  setGate("btn-start", phase === "idle" || phase === "paused");
  setGate("btn-pause", phase === "running" || phase === "paused");
  setGate("btn-reset", true);
  $("btn-start").textContent = phase === "paused" ? "Resume" : "Start run";
  $("btn-pause").textContent = phase === "paused" ? "Resume" : "Pause";
  $("gate-hint").textContent =
    phase === "finished" ? "Run finished — Reset starts a fresh run with the same disturbances."
    : phase === "running" ? "Running. Pause freezes the process; Reset restarts it."
    : phase === "paused" ? "Paused — the process is frozen. Resume when ready."
    : auto ? `${mode.toUpperCase()} will drive the valve. Press Start and watch.`
    : unit === 2 ? "You drive the heater. Correct, then wait out the dead time."
    : "You drive the valve. The stem lags your demand — anticipate.";

  document.querySelectorAll("#unit-switcher button").forEach((b, i) =>
    b.setAttribute("aria-pressed", String(i + 1 === unit)));
  document.querySelectorAll("#mode-switcher button").forEach((b) =>
    b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.mode === mode)));

  updateMimic();
  drawChart();
  drawMvStrip();
}

function resetRun(): void {
  state = createUnit(unit, 1, mode);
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
    if (!reported) { reported = true; sync.reportScore(unit, finite(state.score)); }
  }
}

function frame(ts: number): void {
  const rawDt = lastTs ? (ts - lastTs) / 1000 : 0;
  lastTs = ts;
  const dt = clamp(rawDt, 0, 0.1); // tab pause/resume must not spike physics
  animT += dt;
  if (phase === "running" && dt > 0) {
    state = stepUnit(state, demand, dt);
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
    b.addEventListener("click", () => { unit = u; if (u !== 4) mode = "manual"; resetRun(); });
    nav.appendChild(b);
  });
  const modes = $("mode-switcher");
  [["manual", "Manual"], ["pid", "PID"], ["mpc", "MPC"]].forEach(([value, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.dataset.mode = value;
    b.setAttribute("aria-pressed", String(value === mode));
    b.addEventListener("click", () => { mode = value; resetRun(); });
    modes.appendChild(b);
  });
}

function wire(): void {
  const slider = $("demand") as HTMLInputElement;
  slider.addEventListener("input", () => {
    if (unit === 4 && mode !== "manual") {
      slider.value = String(clamp(state.demandPct, 0, 100));
      $("gate-hint").textContent = `${mode.toUpperCase()} is driving the valve — switch to Manual to take control yourself.`;
      return;
    }
    demand = clamp(parseFloat(slider.value), 0, 100);
    render();
  });
  $("btn-start").addEventListener("click", () => {
    if (phase === "idle" || phase === "paused") { phase = "running"; render(); }
    else $("gate-hint").textContent = phase === "finished"
      ? "This run is over — press Reset for a fresh run." : "Already running — Pause freezes the process.";
  });
  $("btn-pause").addEventListener("click", () => {
    if (phase === "running") phase = "paused";
    else if (phase === "paused") phase = "running";
    else { $("gate-hint").textContent = "Nothing to pause yet — press Start run first."; return; }
    render();
  });
  $("btn-reset").addEventListener("click", resetRun);
  const pseudo = $("pseudonym") as HTMLInputElement;
  pseudo.addEventListener("change", () => {
    sync.join(pseudo.value);
    $("gate-hint").textContent = pseudo.value.trim()
      ? `Pseudonym “${pseudo.value.trim().slice(0, 24)}” saved on this device only.`
      : "No pseudonym set — scores stay anonymous on this device.";
  });
  window.addEventListener("resize", render);
}

buildSwitchers();
wire();
resetRun();
requestAnimationFrame(frame);
