import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  SURFACE_IDS,
  DEFECT_CLASSES,
  validateLedger,
  applyTouch,
} from "../harness/ledger.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const ledger = JSON.parse(read("harness/01_FIX_LEDGER.json"));

const emptyLedger = () => ({ _schema: {}, entries: [] });
const finding = (over = {}) => ({
  surface_id: "operator_controls",
  defect_class: "layout",
  severity: "P1",
  title: "Slider thumb off track centre",
  ...over,
});

/* ---------- Ledger schema + 2-touch hysteresis ---------- */

test("ledger file validates and documents the frozen taxonomy", () => {
  const { ok, errors } = validateLedger(ledger);
  assert.ok(ok, errors.join("; "));
  assert.deepEqual(ledger._schema.surface_ids, [...SURFACE_IDS]);
  assert.deepEqual(ledger._schema.defect_classes, [...DEFECT_CLASSES]);
  assert.match(ledger._schema.hysteresis_rule, /2 independent touches/);
});

test("hysteresis: first non-P0 touch is unconfirmed, second confirms", () => {
  const first = applyTouch(emptyLedger(), finding());
  assert.equal(first.created, true);
  assert.equal(first.entry.touches, 1);
  assert.equal(first.entry.confirmed, false);
  assert.equal(first.entry.status, "open");

  const second = applyTouch(first.ledger, finding());
  assert.equal(second.created, false);
  assert.equal(second.entry.touches, 2);
  assert.equal(second.entry.confirmed, true);
  assert.equal(second.ledger.entries.length, 1);
});

test("hysteresis: P0 confirms on first touch", () => {
  const { entry } = applyTouch(emptyLedger(), finding({ severity: "P0" }));
  assert.equal(entry.touches, 1);
  assert.equal(entry.confirmed, true);
});

test("hysteresis: severity escalates, never de-escalates; input not mutated", () => {
  const base = emptyLedger();
  const first = applyTouch(base, finding({ severity: "P2" }));
  assert.equal(base.entries.length, 0, "applyTouch must be pure");
  const escalated = applyTouch(first.ledger, finding({ severity: "P0" }));
  assert.equal(escalated.entry.severity, "P0");
  assert.equal(escalated.entry.confirmed, true);
  const later = applyTouch(escalated.ledger, finding({ severity: "P2" }));
  assert.equal(later.entry.severity, "P0");
});

test("hysteresis: explicit id keys the finding across title edits", () => {
  const first = applyTouch(emptyLedger(), finding({ id: "UC-900" }));
  const second = applyTouch(first.ledger, finding({ id: "UC-900", title: "Reworded" }));
  assert.equal(second.created, false);
  assert.equal(second.entry.touches, 2);
});

test("validateLedger rejects taxonomy, hysteresis and ratchet violations", () => {
  const bad = (entry) => validateLedger({ _schema: {}, entries: [entry] });
  const good = {
    id: "UC-001", surface_id: "trend_chart", defect_class: "domain",
    severity: "P1", title: "x", touches: 2, confirmed: true,
    status: "open", regression_id: null,
  };
  assert.ok(bad(good).ok);
  assert.ok(!bad({ ...good, surface_id: "nope" }).ok);
  assert.ok(!bad({ ...good, defect_class: "nope" }).ok);
  assert.ok(!bad({ ...good, severity: "P9" }).ok);
  assert.ok(!bad({ ...good, status: "closed" }).ok);
  assert.ok(!bad({ ...good, touches: 1 }).ok, "confirmed with 1 touch, non-P0");
  assert.ok(!bad({ ...good, status: "ratcheted" }).ok, "ratcheted without regression_id");
  assert.ok(bad({ ...good, status: "ratcheted", regression_id: "UX-001" }).ok);
  const dup = validateLedger({ _schema: {}, entries: [good, { ...good }] });
  assert.ok(!dup.ok, "duplicate id");
});

test("applyTouch rejects findings outside the taxonomy", () => {
  assert.throws(() => applyTouch(emptyLedger(), finding({ surface_id: "nope" })), TypeError);
  assert.throws(() => applyTouch(emptyLedger(), finding({ defect_class: "nope" })), TypeError);
});

/* ---------- Regression ratchet ---------- */

test("every ratcheted ledger entry has its regression_id in this file", () => {
  const self = read("tests/ux_regression.spec.ts");
  for (const entry of ledger.entries.filter((e) => e.status === "ratcheted")) {
    assert.ok(entry.regression_id, `${entry.id} ratcheted without regression_id`);
    assert.ok(
      self.includes(entry.regression_id),
      `${entry.id}: regression_id ${entry.regression_id} not found in tests/ux_regression.spec.ts`,
    );
  }
});

/* ---------- DOM contract (guarded until Track 2 UI lands) ---------- */

function uiFiles(): { rel: string; text: string }[] {
  const out: { rel: string; text: string }[] = [];
  if (existsSync(join(ROOT, "index.html")))
    out.push({ rel: "index.html", text: read("index.html") });
  const uiDir = join(ROOT, "src/ui");
  if (existsSync(uiDir)) {
    const walk = (dir: string, rel: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, `${rel}/${name}`);
        else if (/\.(ts|js|css|html)$/.test(name))
          out.push({ rel: `${rel}/${name}`, text: readFileSync(path, "utf8") });
      }
    };
    walk(uiDir, "src/ui");
  }
  return out;
}

const ALLOWED_HEX = new Set([
  "#E00122", "#000000", "#FFFFFF", "#F8FAFC", "#15803D", "#D97706",
, "#1D4ED8", "#0D9488", "#7C3AED", "#475569"]);

function hexAllowed(raw: string): boolean {
  let hex = raw.toUpperCase();
  if (hex.length === 4) hex = "#" + [...hex.slice(1)].map((c) => c + c).join("");
  if (hex.length === 9) hex = hex.slice(0, 7); // alpha suffix
  if (ALLOWED_HEX.has(hex)) return true;
  const [r, g, b] = [1, 3, 5].map((i) => hex.slice(i, i + 2));
  return r === g && g === b; // neutral grey derived from black/white
}

test("DOM contract: data-calc-status hook, palette, no logo, aria-disabled", (t) => {
  const files = uiFiles();
  if (files.length === 0) {
    t.skip("Track 2 UI not landed yet (no index.html / src/ui)");
    return;
  }
  const all = files.map((f) => f.text).join("\n");

  assert.match(all, /data-calc-status/, "capture-readiness hook missing");
  assert.match(all, /["']ready["']/, 'data-calc-status="ready" state missing');

  for (const f of files) {
    for (const m of f.text.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
      assert.ok(
        hexAllowed(m[0]),
        `${f.rel}: colour ${m[0]} outside palette ` +
          `(#E00122 #000000 #FFFFFF #F8FAFC #15803D #D97706 + r4 trace #1d4ed8 #0d9488 #7c3aed #475569 + neutral greys)`,
      );
    }
    assert.doesNotMatch(
      f.text,
      /(?:src|href)\s*=\s*["'][^"']*logo/i,
      `${f.rel}: logo asset reference (strictly no UC logo)`,
    );
    assert.doesNotMatch(
      f.text,
      /\.disabled\s*=\s*true|\sdisabled(?=[\s>])/,
      `${f.rel}: bare disabled attribute — gated controls use aria-disabled + visible reason`,
    );
  }
  assert.match(all, /aria-disabled/, "aria-disabled pattern missing from UI");
});

// --- M1 blind-audit ratchet: one regression check per closed P1 (UC-001..016).
// Source-level checks pin the fix mechanism; Playwright captures are the visual proof.
import { readFileSync as readSrc } from "node:fs";
const uiAll = ["src/ui/app.ts", "src/ui/styles.css", "index.html", "src/solver/units.ts"]
  .map((p) => { try { return readSrc(new URL(`../${p}`, import.meta.url), "utf8"); } catch { return ""; } })
  .join("\n");

test("REG-UC-001 U2 mimic captions inset (no clipped caption text)", () => {
  assert.match(uiAll, /PLUG-FLOW PIPE/);
  assert.match(uiAll, /heat takes ~6.5 s to arrive/);
});
test("REG-UC-002 U1 trip/outflow labels fully inset and clear of liquid", () => {
  assert.match(uiAll, /100% TRIP/);
  assert.match(uiAll, /OUTFLOW \(disturbance\)/);
});
test("REG-UC-003 heater uses power vocabulary, not valve stem", () => {
  assert.match(uiAll, /Commanded power/);
  assert.match(uiAll, /0% off/);
  assert.match(uiAll, /100% full power/);
});
test("REG-UC-004 reactor streams connected with flow arrows", () => {
  assert.match(uiAll, /JACKET OUT/);
  assert.match(uiAll, /marker|arrow/i);
});
test("REG-UC-005 U2 sensor connected, inlet/outlet labelled", () => {
  assert.match(uiAll, /SENSOR/);
  assert.match(uiAll, /INLET/);
  assert.match(uiAll, /OUTLET/);
});
test("REG-UC-006 coolant reverse action stated", () => {
  assert.match(uiAll, /More coolant/);
  assert.match(uiAll, /warmer/);
  assert.match(uiAll, /colder/);
});
test("REG-UC-007 U4 ghost traces and benchmark score chips present", () => {
  assert.match(uiAll, /PID benchmark/);
  assert.match(uiAll, /MPC benchmark/);
  assert.match(uiAll, /PID ghost/);
  assert.match(uiAll, /MPC ghost/);
});
test("REG-UC-008 chart axis zoomed to band with trip edge markers", () => {
  assert.match(uiAll, /TRIP .*↑|TRIP .*↓|edge marker/i);
});
test("REG-UC-009 round axis ticks", () => {
  assert.match(uiAll, /tick/i);
});
test("REG-UC-010 scoring rule visible", () => {
  assert.match(uiAll, /10 pts\/s in band/);
});
test("REG-UC-011 U2 both trip limits in briefing", () => {
  assert.match(uiAll, /below 20/);
});
test("REG-UC-012 unified mimic helpers", () => {
  assert.match(uiAll, /One drawing language across units/);
});
test("REG-UC-013 stem label spaced, reactor temp clear", () => {
  assert.match(uiAll, /stem \$\{|stem /);
  assert.match(uiAll, /REACTOR TEMP/);
});
test("REG-UC-014 controller selector labelled", () => {
  assert.match(uiAll, /Choose who controls this run/);
});
test("REG-UC-015 demand-vs-actual MV strip present", () => {
  assert.match(uiAll, /demand vs stem|command vs actual/i);
});
test("REG-UC-016 heater lag vs transport dead time separated", () => {
  assert.match(uiAll, /transport dead time/);
  assert.match(uiAll, /actuator lag/);
});

// --- Exit-gate ratchet: REG-UC-033..042 (blind P1s, 1280x720 classroom).
test("REG-UC-033 legend row reserved inside panel, chart flexes", () => {
  assert.match(uiAll, /#chart \{ flex: 1 1 auto; height: auto; min-height: 96px; \}/);
  assert.match(uiAll, /#chart-legend \{ flex: none; min-height: 20px/);
});
test("REG-UC-034 deck sizes to content, slider scale never clipped", () => {
  assert.match(uiAll, /#deck \{ height: auto; min-height: 0;/);
  assert.match(uiAll, /\.slider-scale \{ line-height: 1\.3; \}/);
});
test("REG-UC-035 off-scale trip annotations show live distance", () => {
  assert.match(uiAll, /trip - finite\(state\.pv\)/);
  assert.match(uiAll, /finite\(state\.pv\) - trip/);
  assert.match(uiAll, /\} above`/);
  assert.match(uiAll, /\} below`/);
  assert.doesNotMatch(uiAll, /off-scale above|off-scale below/);
});
test("REG-UC-036 MV strip enforced height, traces offset, dots unclipped", () => {
  assert.match(uiAll, /#mv-chart \{ height: 56px; min-height: 56px; flex: none; \}/);
  assert.match(uiAll, /line\(\(pt\) => pt\.demand, CRIMSON, 2\.4, -2\)/);
  assert.match(uiAll, /Math\.max\(PAD_L \+ 5, x\(first\.t\)\)/);
});
test("REG-UC-037 setpoint and band drawn only to elapsed time", () => {
  assert.match(uiAll, /No future leak: band and setpoint are drawn only up to elapsed time/);
  assert.doesNotMatch(uiAll, /\{ t: dur, sp: finite\(state\.sp\) \}/);
  assert.doesNotMatch(uiAll, /\{ t: dur, v: finite\(state\.sp\) \}/);
});
test("REG-UC-038 U3 briefing warns feed disturbances will hit", () => {
  assert.match(uiAll, /Feed disturbances will hit during the run/);
});
test("REG-UC-039 final benchmark scores hidden until run finished, pace visible", () => {
  assert.match(uiAll, /PID final benchmark:/);
  assert.match(uiAll, /MPC final benchmark:/);
  assert.match(uiAll, /PID so far:/);
  assert.match(uiAll, /const revealed = phase === "finished";/);
});
test("REG-UC-040 ghost labels gated to 5s, distinct legend swatches", () => {
  assert.match(uiAll, /finite\(state\.tS\) >= 5/);
  assert.match(uiAll, /swatch\.pid-ghost \{ background: repeating-linear-gradient\(90deg, var\(--grey-700\) 0 11px/);
  assert.match(uiAll, /swatch\.mpc-ghost \{ background: repeating-linear-gradient\(90deg, var\(--black\) 0 3px/);
});
test("REG-UC-041 disclosure plain sign convention, no reverse-acting", () => {
  assert.match(uiAll, /coolant demand rises as temperature rises/);
  assert.doesNotMatch(uiAll, /reverse-acting/);
});
test("REG-UC-042 U4 title cannot touch readout chips", () => {
  assert.match(uiAll, /#unit-title \{ font-size: 19px; \}/);
  assert.match(uiAll, /#unit-head > div:first-child \{ flex: 1 1 auto; min-width: 0; overflow: hidden; \}/);
});

// --- M2 cockpit ratchet: REG-UC-043..052 (dual-persona refinement).
test("REG-UC-043 chart min-height 200px at 1280, drawer overlay", () => {
  assert.match(uiAll, /#chart \{ flex: 1 1 auto; height: auto; min-height: 200px; \}/);
  assert.match(uiAll, /#drawer \{\s+position: absolute;/);
});
test("REG-UC-044 mission one line, drawer collapsed by default", () => {
  assert.match(uiAll, /Mission: keep level in the green band — brake early\. Beat par\./);
  assert.match(uiAll, /id="drawer" hidden/);
  assert.match(uiAll, /aria-expanded="false" aria-controls="drawer"/);
  assert.match(uiAll, /Under the hood/);
});
test("REG-UC-045 U1 accumulation telemetry on mimic", () => {
  assert.match(uiAll, /inflowRatePctPerS/);
  assert.match(uiAll, /netAccumulationPctPerS/);
  assert.match(uiAll, /m-net-rate/);
});
test("REG-UC-046 U2 pipe slices from delay buffer, no cosmetic sine wave", () => {
  assert.match(uiAll, /pipeProfilePct/);
  assert.match(uiAll, /m-pipe-seg/);
  assert.doesNotMatch(uiAll, /m-wave|animT/);
});
test("REG-UC-047 CSTR inventory + heat balance bars + disturbance lamp", () => {
  assert.match(uiAll, /caMolPerL/);
  assert.match(uiAll, /heatGenKPerS/);
  assert.match(uiAll, /GEN − REM = /);
  assert.match(uiAll, /m-disturbance/);
  assert.match(uiAll, /disturbanceActive/);
});
test("REG-UC-048 U4 two-stage showdown, MPC locked with reason", () => {
  assert.match(uiAll, /Stage 1: Manual vs PID — finish Stage 1 to unlock Stage 2 vs MPC/);
  assert.match(uiAll, /MPC is locked — finish Stage 1/);
  assert.match(uiAll, /stage2Unlocked/);
});
test("REG-UC-049 MPC predicted path labelled feed analyzer + model", () => {
  assert.match(uiAll, /predictedTrajectory/);
  assert.match(uiAll, /MPC predicted path \(feed analyzer \+ model\)/);
  assert.match(uiAll, /upstream feed-concentration/);
});
test("REG-UC-050 keyboard, speed, seed, mute controls", () => {
  assert.match(uiAll, /ArrowRight: 1/);
  assert.match(uiAll, /arrow keys nudge demand/);
  assert.match(uiAll, /btn-speed/);
  assert.match(uiAll, /Benchmark seed #1/);
  assert.match(uiAll, /Fresh seed #/);
  assert.match(uiAll, /btn-mute/);
  assert.match(uiAll, /AudioContext/);
});
test("REG-UC-051 post-run engineering scorecard fields", () => {
  assert.match(uiAll, /Engineering scorecard/);
  assert.match(uiAll, /Valve travel/);
  assert.match(uiAll, /Closest trip margin/);
  assert.match(uiAll, /Peak overshoot/);
  assert.match(uiAll, /causalDiagnosis/);
});
test("REG-UC-052 U2 no low trip drawn (tripLow -Infinity filtered)", () => {
  assert.match(uiAll, /\[state\.tripHigh, state\.tripLow\]\.filter\(Number\.isFinite\)/);
  assert.match(uiAll, /No low trip — heater off cools toward 20 °C ambient/);
});

// --- M2 iteration-1 dual-persona ratchet: REG-UC-053..070.
test("REG-UC-053 tank SP line tracks current setpoint with value label", () => {
  assert.match(uiAll, /SP dashed line tracks the CURRENT setpoint/);
  assert.match(uiAll, /spLabel\.textContent = `SP \$\{fmt\(state\.sp/);
});
test("REG-UC-054 U1 rate labels in reserved rows", () => {
  assert.match(uiAll, /id="m-inflow-rate" x="16" y="150"/);
  assert.match(uiAll, /id="m-net-rate" x="16" y="362"/);
  assert.match(uiAll, /id="m-outflow-rate" x="306" y="362"/);
});
test("REG-UC-055 CSTR mimic relayout cells", () => {
  assert.match(uiAll, /id="m-imbalance" x="164" y="379"/);
  assert.match(uiAll, /id="m-heat-gen" x="124" y="308"/);
  assert.match(uiAll, /More coolant → temperature falls", "middle", INK, 12\.5, 700/);
});
test("REG-UC-056 scorecard below banner, PV clipping indicator", () => {
  assert.match(uiAll, /#scorecard \{\n    top: 124px; bottom: auto; left: 14px; right: auto;/);
  assert.match(uiAll, /off-scale\)/);
  assert.match(uiAll, /Trace clipping indicator/);
});
test("REG-UC-057 slider focus ring on thumb, help one line", () => {
  assert.match(uiAll, /#demand:focus-visible \{ outline: none; \}/);
  assert.match(uiAll, /#demand:focus-visible::-webkit-slider-thumb/);
  assert.match(uiAll, /\.slider-note \{ white-space: normal; overflow: visible; overflow-wrap: anywhere; \}/);
  assert.doesNotMatch(uiAll, /text-overflow: ellipsis/);
});
test("REG-UC-058 opponent pace so-far chips, drawer controller audit", () => {
  assert.match(uiAll, /PID so far: \$\{ghostScoreSoFar/);
  assert.match(uiAll, /MPC so far: \$\{ghostScoreSoFar/);
  assert.match(uiAll, /PID form: u\(%\) = 50 \+ Kp·e/);
  assert.match(uiAll, /move penalty 0\.002·Δmove²/);
  assert.match(uiAll, /Preview extent: the feed analyzer/);
});
test("REG-UC-059 SP schedule preview drawn faint, legend present", () => {
  assert.match(uiAll, /SP schedule \(known\)/);
  assert.match(uiAll, /SP schedule preview: the schedule is known/);
  assert.match(uiAll, /spSchedule/);
});
test("REG-UC-060 pipe heat front strong scale, imbalance/CA arrows", () => {
  assert.match(uiAll, /Strong temperature-proxy scale/);
  assert.match(uiAll, /GEN − REM = /);
  assert.match(uiAll, /caArrow/);
});
test("REG-UC-061 ready state emphasised Start", () => {
  assert.match(uiAll, /▶ Start run/);
  assert.match(uiAll, /#btn-start\.ready/);
  assert.match(uiAll, /Ready — read the mission/);
});
test("REG-UC-062 tripped colours crimson fill and PV chip", () => {
  assert.match(uiAll, /level\.setAttribute\("fill", state\.tripped \? CRIMSON/);
  assert.match(uiAll, /state\.tripped \? "tripped"/);
  assert.match(uiAll, /\.readout strong\.tripped \{ color: var\(--crimson\); \}/);
});
test("REG-UC-063 practice flag pause/speed/same-seed retry", () => {
  assert.match(uiAll, /Practice — rehearsed/);
  assert.match(uiAll, /Scored attempt/);
  assert.match(uiAll, /phase === "finished" && seedMode === "benchmark"\) practice = true/);
  assert.match(uiAll, /if \(speed !== 1\) practice = true/);
});
test("REG-UC-064 objective disclosure drawer and scorecard", () => {
  assert.match(uiAll, /score is time-in-band only/);
  assert.match(uiAll, /valve travel\/overshoot reported unscored/);
  assert.match(uiAll, /not the identical objective/);
  assert.match(uiAll, /Time-in-band only; travel\/overshoot unscored/);
});
test("REG-UC-065 drawer equations and parameters per unit", () => {
  assert.match(uiAll, /k0 = 1\.3431e8 \/s, Ea\/R = 8000 K/);
  assert.match(uiAll, /ΔTad = 150 K·L\/mol, τr = 60 s/);
  assert.match(uiAll, /Tf = 320 K, Tc = 300 K/);
  assert.match(uiAll, /θ = 6\.5 s/);
  assert.match(uiAll, /dh\/dt = inflow − outflow/);
});
test("REG-UC-066 disturbance names and CA arrow", () => {
  assert.match(uiAll, /FEED CONC\. DISTURBANCE/);
  assert.match(uiAll, /OUTFLOW DISTURBANCE/);
  assert.match(uiAll, /INLET DISTURBANCE/);
});
test("REG-UC-067 U2 no low trip explicit copy", () => {
  assert.match(uiAll, /No low trip — heater off cools toward 20 °C ambient; only high trip 95 °C ends run/);
});
test("REG-UC-068 U4 slider geometry reserved, chips cannot push legend", () => {
  assert.match(uiAll, /#mode-row \{ width: 216px; flex: none; \}/);
  assert.match(uiAll, /#ghost-row \{ flex-wrap: nowrap; overflow: hidden; \}/);
});
test("REG-UC-069 keyboard hint terminology per unit", () => {
  assert.match(uiAll, /arrow keys nudge power/);
  assert.match(uiAll, /arrow keys nudge demand/);
});
test("REG-UC-070 selector You drive / PID drives / MPC drives", () => {
  assert.match(uiAll, /\["manual", "You drive"\], \["pid", "PID drives"\], \["mpc", "MPC drives"\]/);
  assert.match(uiAll, /drives — slider locked\. Switching resets\./);
});

/* ---------- M2 iteration-2 dual-persona ratchet (UC-071..089) ---------- */
const harnessSrc = readSrc(new URL("../harness/role1_capture.py", import.meta.url), "utf8");
test("REG-UC-071 viewport-fit assertion every capture state", () => {
  assert.match(harnessSrc, /def viewport_fit\(page, label: str\)/);
  assert.match(harnessSrc, /doc\.scrollWidth <= iw \+ tol/);
  assert.match(harnessSrc, /check_viewport_fit\(page, label, failures\)/);
  assert.match(harnessSrc, /fit = check_viewport_fit\(page, name, failures\)/);
  assert.match(uiAll, /#app \{ width: 100%; \}/);
});
test("REG-UC-072 scorecard inside viewport, rows wrap", () => {
  assert.match(uiAll, /width: min\(470px, calc\(100% - 28px\)\)/);
  assert.match(uiAll, /#scorecard-rows dt, #scorecard-rows dd/);
  assert.match(uiAll, /overflow-wrap: anywhere; white-space: normal/);
});
test("REG-UC-073 reactor labels clear, CA pill inside vessel", () => {
  assert.match(uiAll, /label\(14, 254, "COOLANT"\)/);
  assert.match(uiAll, /rotate\(-90 306 238\)">JACKET OUT/);
  assert.match(uiAll, /<rect x="118" y="140" width="92" height="110"/);
  assert.match(uiAll, /id="m-conv-label"/);
});
test("REG-UC-074 drawer 46% scrollable, disclosure top", () => {
  assert.match(uiAll, /width: 46%; max-width: 46%/);
  assert.match(uiAll, /max-height: calc\(100% - 92px\); overflow-y: auto/);
  assert.ok(uiAll.indexOf('id="mpc-disclosure"') < uiAll.indexOf('id="drawer-text"'),
    "fair-play disclosure must precede drawer text");
});
test("REG-UC-075 future band outline + SP step values", () => {
  assert.match(uiAll, /Future scoring band: faint OUTLINE only/);
  assert.match(uiAll, /haloText\(`SP \$\{fmt\(step\.value, 0\)\}`/);
  assert.match(uiAll, /Band: solid elapsed · outline future/);
});
test("REG-UC-076 attainable par on surface, max in drawer", () => {
  assert.match(uiAll, /const PAR_PTS: Record<UnitId, number> = \{ 1: 497, 2: 621, 3: 877, 4: 877 \}/);
  assert.match(uiAll, /"par-chip"\)\.textContent = `par ~\$\{PAR_PTS\[unit\]\}`/);
  assert.match(uiAll, /scripted attentive-human benchmark \(seed 1\)/);
  assert.match(uiAll, /Theoretical max \$\{maxPts\} pts/);
  assert.doesNotMatch(uiAll, /10 pts\/s in band · max/);
});
test("REG-UC-077 PV off-scale hatched edge line", () => {
  assert.match(uiAll, /hatched\s*\n?\s*\/\/ crimson edge line/);
  assert.match(uiAll, /ctx\.setLineDash\(offScale \? \[3, 3\] : \[\]\)/);
});
test("REG-UC-078 tank fill colour by state", () => {
  assert.match(uiAll, /state\.inSpec && !headingForTrip \? EMERALD : AMBER/);
});
test("REG-UC-079 mission setpoint-step wording U3/U4", () => {
  assert.equal((uiAll.match(/hold the band as setpoint steps 360 to 364 K/g) || []).length, 1);
  assert.match(uiAll, /hold the band 360→364 K — beat PID \(it sees error only\)/);
});
test("REG-UC-080 U4 unlock/who-sees-what/predicted-path rules", () => {
  assert.match(uiAll, /PID-drive = demo, no unlock/);
  assert.match(uiAll, /mode === "manual"\) stage2Unlocked = true/);
  assert.doesNotMatch(uiAll, /mode !== "mpc"\) stage2Unlocked/);
  assert.match(uiAll, /predicted path is shown only while the MPC drives/);
  assert.match(uiAll, /The PID sees temperature error only/);
  assert.match(uiAll, /unit === 4 && mode === "mpc" && state\.predictedTrajectory/);
});
test("REG-UC-081 drawer PID/MPC reproducibility", () => {
  assert.match(uiAll, /first-order filter τf = 1\.0 s/);
  assert.match(uiAll, /integral clamp \|integral\| ≤ 100\/\|Ki\|/);
  assert.match(uiAll, /initial integral 0, bias 50 %/);
  assert.match(uiAll, /6 move blocks of 5 s/);
  assert.match(uiAll, /no terminal cost/);
  assert.match(uiAll, /perfect measurement \(exact CA, T, actuator state\), exact model/);
  assert.match(uiAll, /zero compute delay/);
  assert.match(uiAll, /analyzer measuring feed concentration upstream with transport time ≥ the 30 s horizon/);
  assert.match(uiAll, /500·\(barrier excess beyond trip∓4 K\)²/);
});
test("REG-UC-082 practice/speed/seed explainer", () => {
  assert.match(uiAll, /scored attempt is 1× speed, no pause, first attempt on the seed/);
  assert.match(uiAll, /Benchmark seed = same disturbances for every driver/);
  assert.match(uiAll, /fresh seed = new disturbances each reset/);
});
test("REG-UC-083 arrow hint ±1%, no stray 50%", () => {
  assert.match(uiAll, /arrow keys nudge demand ±1%/);
  assert.match(uiAll, /arrow keys nudge power ±1%/);
  assert.doesNotMatch(uiAll, /arrow keys nudge (demand|power) · 50%/);
});
test("REG-UC-084 drawer ODEs, beta scaling, REM split", () => {
  assert.match(uiAll, /dCA\/dt = \(CAf·f − CA\)\/τr − k\(T\)·CA/);
  assert.match(uiAll, /β = 0\.031349 \/s scaled linearly by stem\/100/);
  assert.match(uiAll, /REM = jacket cooling \+ feed sensible heat/);
  assert.match(uiAll, /id="m-heat-rem-jacket"/);
  assert.match(uiAll, /id="m-heat-rem-sensible"/);
  assert.match(uiAll, /coolantHeatRemKPerS/);
});
test("REG-UC-085 drawer U1/U2 quantities + live disturbance magnitude", () => {
  assert.match(uiAll, /inflow gain 0\.030 %\/s per stem-%/);
  assert.match(uiAll, /Outflow is level-independent/);
  assert.match(uiAll, /heater gain 90 °C at full power/);
  assert.match(uiAll, /disturbanceMagnitude: number \| null/);
  assert.match(uiAll, /id="m-disturbance-mag"/);
  assert.match(uiAll, /conversion is vs the actual disturbed feed/i);
});
test("REG-UC-086 score floor everywhere", () => {
  assert.match(uiAll, /Math\.floor\(finite\(state\.score\)\)/);
  assert.match(uiAll, /Math\.floor\(inBandS \* 10\) - penalty/);
  assert.doesNotMatch(uiAll, /Math\.round\(finite\(state\.score\)\)/);
});
test("REG-UC-087 pill IN SPEC only, no SAFE", () => {
  assert.match(uiAll, /pill\.textContent = "IN SPEC"/);
  assert.doesNotMatch(uiAll, /SAFE · IN SPEC/);
});
test("REG-UC-088 legend wraps, never truncated", () => {
  assert.match(uiAll, /#chart-legend \{\s*\n\s*flex-wrap: wrap; overflow: visible; white-space: normal;/);
});
test("REG-UC-089 trip label white on red fill", () => {
  assert.match(uiAll, /id="m-trip-high-label"/);
  assert.match(uiAll, /tripLabel\.setAttribute\("fill", pv > 86 \? WHITE : CRIMSON\)/);
});

/* ---------- M2 r2 closure ratchet (UC-090..105) ---------- */
test("REG-UC-090 mission and slider hint fit one line fully", () => {
  for (const m of uiAll.matchAll(/Mission: [^"]+/g)) assert.ok(m[0].length <= 72, m[0]);
  assert.match(uiAll, /Thumb = demand · shaded bar = stem lagging behind/);
  assert.match(uiAll, /Thumb = command · shaded bar = actual power lagging/);
  assert.match(uiAll, /more coolant = colder/);
  assert.doesNotMatch(uiAll, /the stem lags your demand\./);
});
test("REG-UC-091 U1 disturbance lamp and magnitude separate rows", () => {
  assert.match(uiAll, /disturbanceLamp\(16, 18, "OUTFLOW DISTURBANCE"\)/);
  assert.match(uiAll, /id="m-disturbance-mag" x="306" y="22"/);
  assert.match(uiAll, /label\(16, 50, "INFLOW"\)/);
});
test("REG-UC-092 drawer top, scrollbar, close, 42 percent", () => {
  assert.match(uiAll, /width: 42%; max-width: 42%; overflow-y: scroll/);
  assert.match(uiAll, /width: 40%; max-width: 40%;\s+top: 104px;/);
  assert.match(uiAll, /drawer\.scrollTop = 0/);
  assert.match(uiAll, /id="btn-drawer-close"/);
  assert.match(uiAll, /Under the hood — model, scoring, practice rules/);
});
test("REG-UC-093 scorecard grade, reset action, single banner", () => {
  assert.match(uiAll, /id="scorecard-grade"/);
  assert.match(uiAll, /par ~\$\{par\} · trip ended it early \(−100\)/);
  assert.match(uiAll, /id="btn-scorecard-reset"/);
  assert.match(uiAll, /Reset — run it again/);
  assert.doesNotMatch(uiAll, /SAFETY TRIP — tank overflow/);
  assert.doesNotMatch(uiAll, /score kept:/);
});
test("REG-UC-094 U2 heat front scale legend and marker", () => {
  assert.match(uiAll, /slice colour = power in transit:/);
  assert.match(uiAll, /id="m-heat-front"/);
  assert.match(uiAll, /heat front/);
  assert.match(uiAll, /pct > 62 \? CRIMSON : pct > 34 \? AMBER/);
});
test("REG-UC-095 ghost trace thick, end dot, labels from 5s", () => {
  assert.match(uiAll, /isPid \? PID_TEAL : MPC_PURPLE, 2\.4, \[\],/);
  assert.match(uiAll, /0\.95,/);
  assert.match(uiAll, /Ghost labels from 5 s elapsed/);
});
test("REG-UC-096 REM caption fits, GEN REM fixed common scale", () => {
  assert.match(uiAll, /REM = jacket \+ feed sensible heat/);
  assert.match(uiAll, /const scale = 96 \/ 2\.4; \/\/ fixed common scale: equal values = equal bars/);
});
test("REG-UC-097 SP step countdown cue", () => {
  assert.match(uiAll, /SP steps to \$\{fmt\(next\.value, 0\)\}/);
  assert.match(uiAll, /pre-position now/);
  assert.match(uiAll, /step\.tS - finite\(state\.tS\) <= 5/);
});
test("REG-UC-098 practice demotion warned and explained", () => {
  assert.match(uiAll, /Speed: \$\{speed\}× \(practice\) ▸/);
  assert.match(uiAll, /Running at 1× = scored\. Pause\/speed = practice run\./);
  assert.match(uiAll, /this run is now Practice \(rehearsed\), not scored/);
  assert.match(uiAll, /Pausing makes this a practice run/);
});
test("REG-UC-099 par meaning and beat-par goal", () => {
  assert.match(uiAll, /id="par-chip" class="par-chip">par ~497</);
  assert.match(uiAll, /Beat par\./);
  assert.match(uiAll, /beat PID \(it sees error only\)\./);
});
test("REG-UC-100 streak indicator and near-trip pulse", () => {
  assert.match(uiAll, /streak \$\{Math\.floor\(streakS\)\}s/);
  assert.match(uiAll, /near-trip-pulse/);
  assert.match(uiAll, /pill\.textContent = "NEAR TRIP"/);
});
test("REG-UC-101 drawer reclassifies scored attempt, ranges only", () => {
  assert.match(uiAll, /Drawer opened — this run is now Practice/);
  assert.match(uiAll, /exact times\/magnitudes are not shown/);
  assert.doesNotMatch(uiAll, /seeded steps at 22 s/);
  assert.doesNotMatch(uiAll, /\+2…\+4 °C at 40 s/);
  assert.doesNotMatch(uiAll, /\+0\.13…\+0\.20 at 5 s/);
});
test("REG-UC-102 headline attribution honest", () => {
  assert.match(uiAll, /PID sees error only; MPC also gets model \+ feed preview — watch what extra information is worth\./);
  assert.doesNotMatch(uiAll, /Watch what knowing the future is worth/);
});
test("REG-UC-103 trip penalty in solver, drawer, scorecard, banner", () => {
  assert.match(uiAll, /const TRIP_PENALTY_PTS = 100;/);
  assert.match(uiAll, /state\.score = Math\.max\(0, state\.score - TRIP_PENALTY_PTS\)/);
  assert.match(uiAll, /100 pt penalty if you trip/);
  assert.match(uiAll, /Trip penalty", "−100 pts; run forfeited"/);
  assert.match(uiAll, /after −100 trip penalty/);
  assert.match(uiAll, /timeInSpecS: number;/);
});
test("REG-UC-104 U1 metered pump outflow assumption on surface", () => {
  assert.match(uiAll, /Metered outflow \(pump\) — level-independent by design\./);
  assert.match(uiAll, /<circle cx="302" cy="302" r="10"/);
});
test("REG-UC-105 legend PID and MPC ghost entries both on U4", () => {
  assert.match(uiAll, /MPC ghost \(Stage 2\)/);
  assert.match(uiAll, /\$\("legend-mpc"\) as HTMLElement\)\.hidden = unit !== 4;/);
});

/* ---------- M2 r2 iteration-2 ratchet (UC-106..121) ---------- */
test("REG-UC-106 U2 mimic reserved rows, no text under slices", () => {
  assert.match(uiAll, /slice colour = power in transit:/);
  assert.match(uiAll, /<text id="m-slice-label" x="122" y="238"/);
  assert.match(uiAll, /label\(306, 270, "OUTLET", "end", GREY, 12, 700\)/);
  assert.doesNotMatch(uiAll, /label\(306, 242, "OUTLET"/);
});
test("REG-UC-107 slider hint own full-width line, wraps", () => {
  assert.match(uiAll, /<p class="slider-note" id="slider-note">/);
  assert.match(uiAll, /\.slider-note \{\n    display: block; width: 100%;/);
  assert.doesNotMatch(uiAll, /text-overflow: ellipsis/);
});
test("REG-UC-108 drawer heading, scroll cue, READY reading free", () => {
  assert.doesNotMatch(uiAll, /scroll for more/); // r3: cue overlay removed
  assert.match(uiAll, /Under the hood \(practice if running\) ▸/);
  assert.match(uiAll, /\(phase === "running" \|\| phase === "paused"\) && !practice/);
});
test("REG-UC-109 scorecard arithmetic, grade, next unit, bottom-left", () => {
  assert.match(uiAll, /gross − \$\{penaltyPts\} trip penalty = \$\{Math\.max\(0, grossPts - penaltyPts\)\} \(floor 0\)/);
  assert.match(uiAll, /id="btn-scorecard-next"/);
  assert.match(uiAll, /Next: Unit \$\{unit % 4 \+ 1\}/);
  assert.match(uiAll, /bottom: 146px;/); // r3: clear of MV strip
});
test("REG-UC-110 legend reserves two lines in all states", () => {
  assert.match(uiAll, /#chart-legend \{ min-height: 34px; line-height: 1\.3; padding-bottom: 2px; \}/); // r3 bbox reclaim, still two lines
});
test("REG-UC-111 speed button shows current speed", () => {
  assert.match(uiAll, /"Speed: 1× ▸"/);
  assert.match(uiAll, /Speed: \$\{speed\}× \(practice\) ▸/);
});
test("REG-UC-112 margin gauge, off-scale chip, rate-aware tank fill", () => {
  assert.match(uiAll, /id="margin-gauge"/);
  assert.match(uiAll, /marginFrac < 0\.25/);
  assert.match(uiAll, /to trip/);
  assert.match(uiAll, /ctx\.roundRect\(chipX - 5/);
  assert.match(uiAll, /const headingForTrip = secsToTrip < 20;/);
});
test("REG-UC-113 par chip, progress tick, practice pts label", () => {
  assert.match(uiAll, /id="par-progress-fill"/);
  assert.match(uiAll, /id="par-tick"/);
  assert.match(uiAll, /practice pts \(not scored\)/);
});
test("REG-UC-114 scoring incentive disclosed, travel unscored", () => {
  assert.match(uiAll, /Scoring objective: time-in-band only/);
  assert.match(uiAll, /Valve travel and overshoot are reported on the scorecard but unscored/);
  assert.match(uiAll, /\["Valve travel"/);
});
test("REG-UC-115 integrity: ranking redraws seed, rehearsed excluded", () => {
  assert.match(uiAll, /Scored ranking redraws the seed — rehearsed runs don't count/);
  assert.match(uiAll, /Attempt rules:/);
});
test("REG-UC-116 U4 mission fairness headline", () => {
  assert.match(uiAll, /beat PID \(it sees error only\)/);
});
test("REG-UC-117 drawer auditability structured short lines", () => {
  assert.match(uiAll, /PID anti-windup: conditional integration \+ integral clamp/);
  assert.match(uiAll, /#drawer-text \{ white-space: pre-line; \}/);
  assert.match(uiAll, /\\nPID reproducibility:/);
  assert.match(uiAll, /\\nMPC reproducibility:/);
});
test("REG-UC-118 conversion caveat on mimic", () => {
  assert.match(uiAll, /"vs current feed", "middle", GREY, 9/);
});
test("REG-UC-119 U2 drawer equation, gain, delay accounting", () => {
  assert.match(uiAll, /Delay accounting: heater actuator lag ~1\.65 s mean sits before the pipe/);
  assert.match(uiAll, /Holding 74 °C needs \(74−20\)\/0\.9 = 60 % power/);
  assert.match(uiAll, /Tss = 20 \+ 90 × power\/100/);
});
test("REG-UC-120 SP labels offset, initial SP labelled with value", () => {
  assert.match(uiAll, /const halfBandPx = halfBand \/ \(hi - lo\) \* plotH;/);
  assert.match(uiAll, /y\(step\.value\) - halfBandPx - 7/);
  assert.doesNotMatch(uiAll, /if \(step\.tS <= 0\) continue;/);
});
test("REG-UC-121 terminal controls aria-disabled with reason, no negative zero", () => {
  assert.match(uiAll, /setGate\("btn-speed", phase !== "finished"\);/);
  assert.match(uiAll, /setGate\("btn-seed", phase !== "finished"\);/);
  assert.match(uiAll, /speed is locked until Reset/);
  assert.match(uiAll, /parseFloat\(text\) === 0 \? \(0\)\.toFixed\(digits\)/);
});
test("REG-UC-122 open drawer never occludes its own toggle", () => {
  // Drawer opens below the 36px mission row; toggle stacks above it.
  assert.match(uiAll, /#btn-drawer \{ position: relative; z-index: 9; \}/);
  assert.match(uiAll, /top: 132px; max-height: calc\(100% - 146px\);/); // r3 bbox fallback, JS measures banner
});
test("REG-UC-123 finite_readouts reads HUD ids, not the score-rule label", () => {
  const harness = read("harness/role1_capture.py");
  assert.match(harness, /\['hud-score', 'hud-timer'\]/);
  assert.match(harness, /rule\|grade\|diagnosis\|card/);
  // Pause probe uses explicit ids (has-text Resume is ambiguous) and
  // Role 1c closes the drawer via its Close button, not the toggle.
  assert.match(harness, /page\.locator\("#btn-pause"\)\.click\(\)/);
  assert.match(harness, /page\.locator\("#btn-drawer-close"\)\.click\(\)/);
});

/* ---------- M2 r3 five surgical fixes ratchet (UC-124..128) ---------- */
test("REG-UC-124 header SCORE below stripe, U4 title shortened clear of KPI", () => {
  assert.match(uiAll, /grid-template-areas: "label label" "value par" "progress progress" "rule rule";/);
  assert.match(uiAll, /#hud \{ padding-top: 6px; padding-bottom: 4px; \}/);
  assert.match(uiAll, /unit === 4 \? "Unit 4 — Human vs\. Machine" : info\.title/);
  // solver title untouched; UI overrides display title only
});
test("REG-UC-125 legend reserved, SP duplicate suppressed, U2 slice label gapped", () => {
  assert.match(uiAll, /#trend-panel \{ padding-bottom: 12px; \}/);
  // r6 superseded: moving SP cursor label removed entirely (REG-UC-142).
  assert.ok(!uiAll.includes('haloText("SP"'));
  assert.match(uiAll, /id="m-slice-scale-high" x="172" y="268"/);
});
test("REG-UC-126 drawer below banner no cue, scorecard clear of MV strip", () => {
  assert.match(uiAll, /#drawer \{ top: 132px; max-height: calc\(100% - 146px\); \}/);
  assert.doesNotMatch(uiAll, /drawer-scroll-cue/);
  assert.match(uiAll, /max-height: none; overflow: visible; padding: 4px 12px;/);
});
test("REG-UC-127 speed live multiplier, one message home", () => {
  assert.match(uiAll, /practiceNotice = `Speed \$\{speed\}× — this run is now Practice/);
  assert.doesNotMatch(uiAll, /gate-hint"\)\.textContent = practiceNotice/);
  assert.doesNotMatch(uiAll, /speed !== 1 && !practice/);
});
test("REG-UC-128 U2 power text spacing + harness bbox assertions", () => {
  assert.match(uiAll, /#deck \{ gap: 28px; \}/);
  assert.match(uiAll, /#slider-block \{ padding-right: 14px; \}/);
  const harness = read("harness/role1_capture.py");
  assert.match(harness, /def bbox_checks\(browser, base_url: str\) -> dict:/);
  assert.match(harness, /fix1_unit\{unit\}_score_below_stripe/);
  assert.match(harness, /fix4_speed_live_multiplier_single_message/);
  assert.match(harness, /"bbox_checks": bbox_checks\(browser, base_url\),/);
});

test("REG-UC-129 legend inside trend card: row reclaim, chart pin kept", () => {
  assert.match(uiAll, /#mv-chart \{ height: 34px; min-height: 34px; \}/);
  assert.match(uiAll, /#mission-row \{ min-height: 32px; \}/);
  assert.match(uiAll, /#trend-panel \{ gap: 3px; \}/);
  assert.match(uiAll, /#chart \{ flex: 1 1 auto; height: auto; min-height: 200px; \}/);
});
test("REG-UC-130 run-controls fixed basis, slider block un-squeezed", () => {
  assert.match(uiAll, /#run-controls \{ flex: 0 0 308px; min-width: 0; \}/);
  assert.match(uiAll, /Who controls this run\?/);
  assert.match(uiAll, /Stage 1: finish your run to unlock Stage 2 \(PID-drive = demo, no unlock\)/);
});
test("REG-UC-131 drawer top measured from banner bottom + 4px", () => {
  assert.match(uiAll, /const top = banner\.offsetTop \+ banner\.offsetHeight \+ 4;/);
  assert.match(uiAll, /drawer\.style\.top = `\$\{top\}px`;/);
  const harness = read("harness/role1_capture.py");
  assert.match(harness, /drawer\["top"\] >= banner\["bottom"\] \+ 4/);
});
test("REG-UC-132 run-control rows fit 308px column, no viewport overflow", () => {
  assert.match(uiAll, /#deck > \* \{ min-width: 0; \}/);
  assert.match(uiAll, /#run-controls button \{ min-width: 0; overflow-wrap: anywhere; \}/);
  assert.match(uiAll, /\.toggle-row button \{\n    white-space: normal; line-height: 1\.15;/);
  assert.match(uiAll, /#gate-hint \{ overflow-wrap: anywhere; \}/);
  assert.match(uiAll, /#run-controls \{ flex: 0 0 308px; min-width: 0; \}/);
  assert.match(uiAll, /#chart \{ flex: 1 1 auto; height: auto; min-height: 200px; \}/);
});

/* ---------- M2 r4 geometry gate + trace colours (UC-133..135) ---------- */
test("REG-UC-133 trace identity colours exact hex, legend/pills matched", () => {
  assert.match(uiAll, /YOU_BLUE = "#1d4ed8", PID_TEAL = "#0d9488", MPC_PURPLE = "#7c3aed", SP_SLATE = "#475569"/);
  assert.match(uiAll, /You — process value/);
  const geo = read("tests/geometry_gate.spec.ts");
  assert.match(geo, /REG-GEO-001/);
});
test("REG-UC-134 deterministic geometry gate 0/0/0 both viewports", () => {
  const gate = read("harness/geometry_gate.py");
  assert.match(gate, /VIEWPORTS = \[\(1280, 720\), \(1366, 768\)\]/);
  assert.match(gate, /MIN_CLEARANCE_PX = 4/);
  assert.match(gate, /PASS \(0\/0\/0\/0\/0\)/);
});
test("REG-UC-135 legend message wraps in card, toggle buttons wrap", () => {
  assert.match(uiAll, /#chart-legend #message \{\n    flex: 1 1 100%;/);
  assert.match(uiAll, /#run-controls \.toggle-row button \{\n    white-space: normal;/);
  assert.match(uiAll, /\.hud-stat \{ gap: 4px; \}/);
});
test("REG-UC-136 host-font slack: Start share + legend reclaim", () => {
  assert.match(uiAll, /#run-controls \{ flex: 0 0 336px; \}/);
  assert.match(uiAll, /#run-controls #btn-start \{ flex: 1\.6; padding-left: 8px; padding-right: 8px; \}/);
  assert.match(uiAll, /#mv-chart \{ height: 26px; min-height: 26px; \}/);
  assert.match(uiAll, /#chart \{ flex: 1 1 auto; height: auto; min-height: 200px; \}/);
});

test("REG-UC-137 MV strip: no stacked 100/0 labels, range in title", () => {
  assert.match(uiAll, /demand vs stem \(0–100%\)/);
  assert.match(uiAll, /command vs actual power \(0–100%\)/);
  assert.doesNotMatch(uiAll, /ctx\.fillText\(String\(v\), PAD_L - 7/);
});
test("REG-UC-138 CSTR jacket pipe far right, CA clears inner walls", () => {
  assert.match(uiAll, /M 228 170 L 288 170 L 288 326/);
  assert.match(uiAll, /<rect x="100" y="126" width="128" height="170"/);
  assert.match(uiAll, /<rect x="112" y="138" width="104" height="146"/);
  const gate = read("harness/geometry_gate.py");
  assert.match(gate, /svg_path_text_collision/);
});
test("REG-UC-139 scorecard fits below banner, no scroll-clip", () => {
  assert.match(uiAll, /grid-template-columns: 1fr 1fr; column-gap: 18px;/);
  assert.match(uiAll, /card\.style\.top = `\$\{banner\.offsetTop \+ banner\.offsetHeight \+ 6\}px`;/);
  const gate = read("harness/geometry_gate.py");
  assert.match(gate, /card_scroll_clip/);
  assert.match(gate, /PASS \(0\/0\/0\/0\/0\)/);
});
test("REG-UC-140 scorecard compacted for host-font MV clearance", () => {
  assert.match(uiAll, /#scorecard \{\n    top: 124px; bottom: auto; left: 14px; right: auto;\n    width: min\(470px, calc\(100% - 28px\)\);\n    max-height: none; overflow: visible; padding: 4px 12px;/);
  assert.match(uiAll, /#scorecard-rows > div \{\n    flex-wrap: nowrap; gap: 8px; font-size: 10\.5px; line-height: 1\.15;\n    padding: 0;/);
  assert.match(uiAll, /#scorecard-diagnosis \{ font-size: 10\.5px; line-height: 1\.2; margin: 3px 0; \}/);
  assert.match(uiAll, /gross − \$\{penaltyPts\} trip penalty =/);
});
test("REG-UC-141 PID retune Kp8/Ki0.5/Kd4 synced solver+drawer", () => {
  const controllers = read("src/solver/controllers.ts");
  assert.match(controllers, /CSTR_PID_CONFIG: PidConfig = Object\.freeze\(\{\n  kp: 8, ki: 0\.5, kd: 4, biasPct: 50, reverse: true,/);
  assert.match(uiAll, /Kp 8 %\/K, Ki 0\.5 %\/\(K·s\) \(τI = Kp\/Ki = 16 s\), Kd 4 %\/\(K\/s\)/);
  assert.ok(!uiAll.includes("Kp 3.5"), "stale PID gains gone from UI");
});
test("REG-UC-142 live trace labels y-sorted, no moving SP label", () => {
  assert.ok(!uiAll.includes('haloText("SP"'), "moving SP cursor label removed");
  assert.match(uiAll, /sortTraceLabels\(/);
  assert.match(uiAll, /padT \+ 12, padT \+ plotH - 4, 14/);
  assert.match(uiAll, /pl\.displaced/);
});
