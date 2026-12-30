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

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const sync = createLocalSync();

let unit: UnitId = 1;
let mode = "manual";
let phase: Phase = "idle";
let state: UnitState = createUnit(unit, 1, mode);
let demand = state.demandPct;
let history: { t: number; pv: number; sp: number }[] = [];
let reported = false;
let lastTs = 0;
let animT = 0;

const finite = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);
const fmt = (v: number, digits: number, suffix = ""): string =>
  Number.isFinite(v) ? `${v.toFixed(digits)}${suffix}` : "—";
const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, finite(v, lo)));

/* ---------------- Mimics (inline SVG, palette colours only) ---------------- */

const INK = "#000000", CRIMSON = "#E00122", EMERALD = "#15803D", AMBER = "#D97706";
const GREY = "#737373", LGREY = "#D4D4D4", SURFACE = "#F8FAFC", WHITE = "#FFFFFF";

function valveSvg(x: number, y: number, id: string): string {
  return `<g stroke="${INK}" stroke-width="2" fill="${WHITE}">
    <path d="M ${x - 16} ${y - 11} L ${x + 16} ${y + 11} L ${x + 16} ${y - 11} L ${x - 16} ${y + 11} Z"/>
    <line x1="${x}" y1="${y}" x2="${x}" y2="${y - 26}"/>
    <path d="M ${x - 14} ${y - 26} A 14 10 0 0 1 ${x + 14} ${y - 26} Z" fill="${LGREY}"/>
  </g><text id="${id}" x="${x}" y="${y + 30}" text-anchor="middle" font-size="12" fill="${INK}">stem —</text>`;
}

function tankMimic(): string {
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Tank with inflow valve and outflow">
    <line x1="30" y1="70" x2="118" y2="70" stroke="${INK}" stroke-width="5"/>
    ${valveSvg(74, 70, "m-valve-label")}
    <text x="30" y="46" font-size="12" fill="${GREY}">INFLOW</text>
    <path d="M 118 70 L 150 70 L 150 104" fill="none" stroke="${INK}" stroke-width="5"/>
    <rect x="110" y="104" width="150" height="220" fill="${SURFACE}" stroke="${INK}" stroke-width="3"/>
    <rect id="m-level" x="113" y="220" width="144" height="101" fill="${EMERALD}" opacity="0.55"/>
    <line id="m-sp-line" x1="104" y1="200" x2="266" y2="200" stroke="${INK}" stroke-width="2" stroke-dasharray="7 5"/>
    <text x="270" y="204" font-size="12" fill="${INK}">SP</text>
    <text x="270" y="112" font-size="12" font-weight="700" fill="${CRIMSON}">100% TRIP</text>
    <text x="270" y="326" font-size="12" font-weight="700" fill="${CRIMSON}">0% TRIP</text>
    <text id="m-pv-label" x="185" y="352" text-anchor="middle" font-size="15" font-weight="700" fill="${INK}">level —</text>
    <path d="M 260 300 L 300 300 L 300 336" fill="none" stroke="${INK}" stroke-width="5"/>
    <text x="300" y="292" text-anchor="end" font-size="12" fill="${GREY}">OUTFLOW (disturbance)</text>
  </svg>`;
}

function thermalMimic(): string {
  let segs = "";
  for (let i = 0; i < 12; i++) {
    segs += `<rect class="m-wave" x="${34 + i * 21}" y="168" width="19" height="34" fill="${LGREY}"/>`;
  }
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Heated pipe with transport delay">
    <rect x="18" y="140" width="86" height="92" rx="10" fill="${SURFACE}" stroke="${INK}" stroke-width="3"/>
    <path d="M 34 212 q 10 -34 20 0 q 10 -34 20 0 q 10 -34 20 0" fill="none" stroke="${AMBER}" stroke-width="5"/>
    <text x="61" y="128" text-anchor="middle" font-size="12" fill="${GREY}">HEATER</text>
    <text id="m-valve-label" x="61" y="256" text-anchor="middle" font-size="12" fill="${INK}">power —</text>
    ${segs}
    <rect x="30" y="164" width="262" height="42" fill="none" stroke="${INK}" stroke-width="3"/>
    <text x="161" y="150" text-anchor="middle" font-size="12" fill="${GREY}">PLUG-FLOW PIPE — heat takes seconds to arrive</text>
    <circle cx="292" cy="120" r="17" fill="${WHITE}" stroke="${INK}" stroke-width="3"/>
    <text x="292" y="125" text-anchor="middle" font-size="13" font-weight="700" fill="${INK}">T</text>
    <line x1="292" y1="137" x2="292" y2="164" stroke="${INK}" stroke-width="3"/>
    <text id="m-pv-label" x="161" y="300" text-anchor="middle" font-size="15" font-weight="700" fill="${INK}">outlet —</text>
    <text x="161" y="330" text-anchor="middle" font-size="12" fill="${GREY}">Drag the heater, then wait — overcorrecting is the trap.</text>
  </svg>`;
}

function cstrMimic(): string {
  return `<svg viewBox="0 0 320 370" role="img" aria-label="Exothermic reactor with cooling jacket">
    <line x1="24" y1="96" x2="104" y2="96" stroke="${INK}" stroke-width="5"/>
    <text x="24" y="82" font-size="12" fill="${GREY}">FEED</text>
    <path d="M 216 96 L 296 96" stroke="${INK}" stroke-width="5"/>
    <text x="296" y="82" text-anchor="end" font-size="12" fill="${GREY}">PRODUCT</text>
    <rect x="96" y="104" width="128" height="196" rx="26" fill="${SURFACE}" stroke="${GREY}" stroke-width="9"/>
    <rect id="m-glow" x="108" y="116" width="104" height="172" rx="18" fill="${AMBER}" opacity="0.35"/>
    <rect x="108" y="116" width="104" height="172" rx="18" fill="none" stroke="${INK}" stroke-width="3"/>
    <g id="m-agitator" stroke="${INK}" stroke-width="4">
      <line x1="160" y1="104" x2="160" y2="252"/>
      <line x1="128" y1="238" x2="192" y2="238"/>
      <line x1="134" y1="252" x2="186" y2="252"/>
    </g>
    <text id="m-pv-label" x="160" y="160" text-anchor="middle" font-size="17" font-weight="800" fill="${INK}">—</text>
    <text x="160" y="180" text-anchor="middle" font-size="11" fill="${GREY}">REACTOR TEMP</text>
    <path d="M 96 268 L 52 268 L 52 322" fill="none" stroke="${INK}" stroke-width="5"/>
    ${valveSvg(52, 296, "m-valve-label")}
    <text x="52" y="262" text-anchor="middle" font-size="12" fill="${GREY}">COOLANT</text>
    <path d="M 224 132 L 272 132 L 272 322" fill="none" stroke="${LGREY}" stroke-width="5"/>
    <text x="272" y="344" text-anchor="middle" font-size="12" fill="${GREY}">jacket out</text>
  </svg>`;
}

const MIMICS: Record<UnitId, () => string> = { 1: tankMimic, 2: thermalMimic, 3: cstrMimic, 4: cstrMimic };
const CAPTIONS: Record<UnitId, string> = {
  1: "In − Out = Accumulation. The stem lags your demand — brake early, overflow ends the run.",
  2: "The heater acts now; the outlet feels it seconds later. Small moves, then wait.",
  3: "Hotter reacts faster, which makes it hotter. Coolant is your only brake — quench ends the run too.",
  4: "Same reactor, same disturbances, three controllers. Watch what knowing the future is worth.",
};

function updateMimic(): void {
  const pv = finite(state.pv), stem = finite(state.stemPct);
  const valve = document.getElementById("m-valve-label");
  if (valve) valve.textContent = `${unit === 2 ? "power" : "stem"} ${fmt(stem, 0, "%")}`;
  const pvLabel = document.getElementById("m-pv-label");
  if (unit === 1) {
    const level = document.getElementById("m-level");
    const h = clamp(pv, 0, 100) / 100 * 214;
    if (level) { level.setAttribute("y", String(321 - h)); level.setAttribute("height", String(h)); }
    const spLine = document.getElementById("m-sp-line");
    if (spLine) {
      const y = 321 - clamp(state.sp, 0, 100) / 100 * 214;
      spLine.setAttribute("y1", String(y)); spLine.setAttribute("y2", String(y));
    }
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
    if (agitator) agitator.setAttribute("transform", `rotate(${Math.sin(animT * 3) * 14} 160 200)`);
    if (pvLabel) pvLabel.textContent = `${fmt(pv, 1)} ${state.pvUnit}`;
  }
}

/* ---------------- Strip chart ---------------- */

function drawChart(): void {
  const canvas = $("chart") as HTMLCanvasElement;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w < 40 || h < 40) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const padL = 58, padR = 14, padT = 12, padB = 26;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const dur = Math.max(1, finite(state.durationS, 90));
  let lo = Math.min(state.tripLow, state.bandLow), hi = Math.max(state.tripHigh, state.bandHigh);
  if (!(hi > lo)) { lo -= 1; hi += 1; }
  const span = hi - lo; lo -= span * 0.06; hi += span * 0.06;
  const x = (t: number): number => padL + clamp(t / dur, 0, 1) * plotW;
  const y = (v: number): number => padT + (1 - clamp((finite(v, lo) - lo) / (hi - lo), 0, 1)) * plotH;

  ctx.font = "11px Inter, system-ui, sans-serif";
  // target band
  ctx.fillStyle = EMERALD; ctx.globalAlpha = 0.16;
  ctx.fillRect(padL, y(state.bandHigh), plotW, Math.max(2, y(state.bandLow) - y(state.bandHigh)));
  ctx.globalAlpha = 1;
  // grid + y labels
  ctx.strokeStyle = LGREY; ctx.fillStyle = GREY; ctx.lineWidth = 1; ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const v = lo + (hi - lo) * i / 4, yy = y(v);
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
    ctx.fillText(fmt(v, Math.abs(hi - lo) < 30 ? 1 : 0), padL - 7, yy + 4);
  }
  ctx.textAlign = "center";
  for (let i = 0; i <= 4; i++) {
    const t = dur * i / 4;
    ctx.fillText(`${Math.round(t)}s`, x(t), h - 8);
  }
  ctx.textAlign = "left"; ctx.fillStyle = GREY;
  ctx.fillText(state.pvUnit, 6, padT + 4);
  // trip lines
  ctx.strokeStyle = CRIMSON; ctx.lineWidth = 1.6; ctx.setLineDash([7, 5]);
  for (const trip of [state.tripLow, state.tripHigh]) {
    ctx.beginPath(); ctx.moveTo(padL, y(trip)); ctx.lineTo(padL + plotW, y(trip)); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.fillStyle = CRIMSON; ctx.font = "bold 11px Inter, system-ui, sans-serif";
  ctx.fillText(`TRIP ${fmt(state.tripHigh, 0)}`, padL + 6, y(state.tripHigh) - 5);
  ctx.fillText(`TRIP ${fmt(state.tripLow, 0)}`, padL + 6, y(state.tripLow) + 15);
  // SP + PV traces
  const trace = (pick: (p: { pv: number; sp: number }) => number, colour: string, width: number, dash: number[]): void => {
    if (history.length < 2) return;
    ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.setLineDash(dash);
    ctx.beginPath();
    history.forEach((p, i) => { const px = x(p.t), py = y(pick(p)); i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py); });
    ctx.stroke(); ctx.setLineDash([]);
  };
  trace((p) => p.sp, GREY, 1.6, [6, 5]);
  trace((p) => p.pv, INK, 2.6, []);
  if (history.length) {
    const last = history[history.length - 1];
    ctx.fillStyle = state.tripped ? CRIMSON : state.inSpec ? EMERALD : AMBER;
    ctx.beginPath(); ctx.arc(x(last.t), y(last.pv), 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = WHITE; ctx.lineWidth = 2; ctx.stroke();
  }
}

/* ---------------- Shell state / rendering ---------------- */

function setGate(id: string, enabled: boolean): void {
  $(id).setAttribute("aria-disabled", String(!enabled));
}

function render(): void {
  const info = UNIT_INFO[unit];
  $("unit-title").textContent = info.title;
  $("unit-subtitle").textContent = info.subtitle;
  $("briefing").textContent = info.briefing;
  $("pv-label").textContent = info.pvLabel;
  $("control-label").textContent = info.controlLabel;
  $("mimic-caption").textContent = CAPTIONS[unit];
  ($("mpc-disclosure") as HTMLElement).hidden = unit !== 4;
  ($("mode-row") as HTMLElement).hidden = unit !== 4;

  $("hud-timer").textContent = `${fmt(state.tS, 1)} / ${fmt(state.durationS, 0)} s`;
  $("hud-score").textContent = fmt(Math.round(finite(state.score)), 0);
  const pvEl = $("pv-value");
  pvEl.textContent = `${fmt(state.pv, 1)} ${state.pvUnit}`;
  pvEl.className = state.inSpec ? "in-spec" : "out-spec";
  $("sp-value").textContent = `${fmt(state.sp, 1)} ${state.pvUnit}`;
  $("band-value").textContent = `${fmt(state.bandLow, 1)}–${fmt(state.bandHigh, 1)} ${state.pvUnit}`;
  $("message").textContent = state.message || "";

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
  $("stem-fill").style.width = `${clamp(state.stemPct, 0, 100)}%`;
  $("demand-value").textContent = fmt(auto ? state.demandPct : demand, 1, "%");
  $("stem-value").textContent = fmt(state.stemPct, 1, "%");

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
    : "You drive the valve. The stem lags your demand — anticipate.";

  document.querySelectorAll("#unit-switcher button").forEach((b, i) =>
    b.setAttribute("aria-pressed", String(i + 1 === unit)));
  document.querySelectorAll("#mode-switcher button").forEach((b) =>
    b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.mode === mode)));

  updateMimic();
  drawChart();
}

function resetRun(): void {
  state = createUnit(unit, 1, mode);
  demand = clamp(state.demandPct, 0, 100);
  ($("demand") as HTMLInputElement).value = String(demand);
  history = [{ t: 0, pv: finite(state.pv), sp: finite(state.sp) }];
  phase = "idle";
  reported = false;
  $("mimic").innerHTML = MIMICS[unit]();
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
    history.push({ t: finite(state.tS), pv: finite(state.pv), sp: finite(state.sp) });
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
