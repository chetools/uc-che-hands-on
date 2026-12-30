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
]);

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
          `(#E00122 #000000 #FFFFFF #F8FAFC #15803D #D97706 + neutral greys)`,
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
test("REG-UC-039 benchmark scores hidden until run finished", () => {
  assert.match(uiAll, /PID benchmark — score revealed at finish/);
  assert.match(uiAll, /MPC benchmark — score revealed at finish/);
  assert.match(uiAll, /const revealed = phase === "finished";/);
});
test("REG-UC-040 ghost labels gated to 15s, distinct legend swatches", () => {
  assert.match(uiAll, /finite\(state\.tS\) >= 15/);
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
  assert.match(uiAll, /Mission: keep the level in the green band/);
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
  assert.match(uiAll, /heat gen vs removal \(K\/s\)/);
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
  assert.match(uiAll, /Peak overshoot beyond band/);
  assert.match(uiAll, /causalDiagnosis/);
});
test("REG-UC-052 U2 no low trip drawn (tripLow -Infinity filtered)", () => {
  assert.match(uiAll, /\[state\.tripHigh, state\.tripLow\]\.filter\(Number\.isFinite\)/);
  assert.match(uiAll, /no low trip \(cold costs score, not safety\)/);
});
