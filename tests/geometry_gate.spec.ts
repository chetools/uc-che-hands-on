import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const gate = read("harness/geometry_gate.py");
const app = read("src/ui/app.ts");
const css = read("src/ui/styles.css");
const index = read("index.html");

/* ---------- M2 r4 trace identity colours (exact hex) ---------- */

test("REG-GEO-001 trace colours exact: You blue, PID teal, MPC purple, SP slate", () => {
  assert.match(app, /const YOU_BLUE = "#1d4ed8", PID_TEAL = "#0d9488", MPC_PURPLE = "#7c3aed", SP_SLATE = "#475569";/);
  // PV/You solid 2.8px blue; off-scale stays crimson hatched.
  assert.match(app, /ctx\.lineWidth = 2\.8;/);
  assert.match(app, /ctx\.strokeStyle = offScale \? CRIMSON : YOU_BLUE;/);
  // Ghosts solid 2.4px in driver colours, colour-matched dots/labels.
  assert.match(app, /isPid \? PID_TEAL : MPC_PURPLE, 2\.4, \[\],/);
  assert.match(app, /ctx\.fillStyle = isPid \? PID_TEAL : MPC_PURPLE;/);
  assert.match(app, /text: "You", colour: YOU_BLUE/); // r6 unified sorted label pass
  // MPC predicted path purple 2.4 + translucent horizon fan.
  assert.match(app, /trace\(pts, MPC_PURPLE, 2\.4, \[7, 4\], 0\.95\);/);
  assert.match(app, /ctx\.fillStyle = MPC_PURPLE; ctx\.globalAlpha = 0\.14;/);
  // SP slate 1.8px, schedule preview + labels slate.
  assert.match(app, /trace\(spPts, SP_SLATE, 1\.8, \[8, 4\], 0\.95\);/);
  // MV strip unchanged: demand crimson, stem amber.
  assert.match(app, /line\(\(pt\) => pt\.stem, AMBER, 4\.5\);/);
  assert.match(app, /line\(\(pt\) => pt\.demand, CRIMSON, 2\.4, -2\);/);
});

test("REG-GEO-002 legend swatches and pace pills colour-matched", () => {
  assert.match(css, /--you-blue: #1d4ed8;/);
  assert.match(css, /--pid-teal: #0d9488;/);
  assert.match(css, /--mpc-purple: #7c3aed;/);
  assert.match(css, /--sp-slate: #475569;/);
  assert.match(css, /\.swatch\.pv \{ background: var\(--you-blue\);/);
  assert.match(css, /\.swatch\.pid-ghost \{ background: var\(--pid-teal\); \}/);
  assert.match(css, /\.swatch\.mpc-ghost \{ background: var\(--mpc-purple\); \}/);
  assert.match(css, /\.ghost-chip\.manual \{ border-color: var\(--you-blue\); color: var\(--you-blue\);/);
  assert.match(css, /\.ghost-chip\.pid \{ border-color: var\(--pid-teal\); color: var\(--pid-teal\);/);
  assert.match(css, /\.ghost-chip\.mpc \{ border-color: var\(--mpc-purple\); color: var\(--mpc-purple\);/);
  assert.match(index, /You — process value/);
  assert.match(index, /Setpoint \(SP\)/);
  assert.match(index, /PID ghost/);
  assert.match(index, /MPC ghost \(Stage 2\)/);
});

/* ---------- M2 r4 deterministic geometry gate ---------- */

test("REG-GEO-003 gate covers Units 1-4 states at both viewports", () => {
  assert.match(gate, /VIEWPORTS = \[\(1280, 720\), \(1366, 768\)\]/);
  assert.match(gate, /UNITS = \[1, 2, 3, 4\]/);
  for (const state of ["idle", "drawer", "midrun", "neartrip", "debrief"])
    assert.match(gate, new RegExp(state), `gate state ${state} missing`);
  assert.match(gate, /getBoundingClientRect/);
  assert.match(gate, /'svg text'/);
});

test("REG-GEO-004 gate fails on overlap, clip and <4px sibling spacing", () => {
  assert.match(gate, /MIN_CLEARANCE_PX = 4/);
  assert.match(gate, /add\("overlap"/);
  assert.match(gate, /add\("clip"/);
  assert.match(gate, /add\("spacing"/);
  // Declared containment exclusions: ancestor, overlay vs background,
  // scroll-region content; inside-overlay overlaps still count.
  assert.match(gate, /declared containment: parent-child/);
  assert.match(gate, /Overlay vs background is declared; inside-overlay counts/);
  assert.match(gate, /inScrollRegion/);
  assert.match(gate, /return 0 if ok else 1/);
  assert.match(gate, /Geometry gate:", "PASS \(0\/0\/0\/0\/0\)"/);
});

test("REG-GEO-005 geometry fixes pinned: gaps, legend wrap, toggle wrap", () => {
  assert.match(css, /\.brand-text \{ gap: 4px; \}/);
  assert.match(css, /\.hud-stat \{ gap: 4px; \}/);
  assert.match(css, /\.score-stat \{ row-gap: 4px; \}/);
  assert.match(css, /\.readout \{ display: flex; flex-direction: column; gap: 4px;/);
  assert.match(css, /#chart-legend \{\n    flex-wrap: wrap; row-gap: 4px;/);
  assert.match(css, /#chart-legend #message \{\n    flex: 1 1 100%;/);
  assert.match(css, /#run-controls \.toggle-row button \{\n    white-space: normal;/);
  assert.match(css, /@media \(min-width: 1025px\) and \(max-height: 760px\)/);
});

/* ---------- M2 r5 ratchet: SVG stroke-vs-text + card scroll-clip ---------- */

test("REG-GEO-006 gate counts svg_path_text_collisions + card_scroll_clips", () => {
  assert.match(gate, /svg_path_text_collisions=\{counts\['svg_path_text_collision'\]\}/);
  assert.match(gate, /card_scroll_clips=\{counts\['card_scroll_clip'\]\}/);
  assert.match(gate, /add\("svg_path_text_collision"/);
  assert.match(gate, /add\("card_scroll_clip", "#scorecard", "scroll"/);
  assert.match(gate, /add\("card_scroll_clip", "#scorecard", "#banner"/);
  assert.match(gate, /sh > ch \+ 1 or sw > cw \+ 1/);
  // Sampled stroke centreline, expanded by half client stroke width.
  assert.match(gate, /getPointAtLength/);
  assert.match(gate, /halfStroke: sw \* scale \/ 2/);
  assert.match(gate, /svg path, svg line, svg polyline, svg rect, svg circle/);
});

test("REG-GEO-007 declared SVG exclusions are principled, listed", () => {
  // Filled shapes = backgrounds/containers/bars/slices/arrowheads.
  assert.match(gate, /filled shapes\s+\(fill != none\) are backgrounds\/containers\/bars\/slices\//);
  assert.match(gate, /el\.tagName !== 'line' && fill && fill !== 'none'/);
  // Opaque occluder between stroke and text covering >=95% of bbox.
  assert.match(gate, /cover >= 0\.95/);
  assert.match(gate, /effOp\(el\) \* fillOp >= 0\.9/);
  assert.match(gate, /shape\["order"\] < occ\["order"\] < text\["order"\]/);
});

test("REG-GEO-008 r5 fixes pinned: MV title, jacket pipe, scorecard grid", () => {
  // FIX1: no stacked canvas 100/50/0 labels; range in strip title.
  assert.match(app, /mvLabel: "Valve demand vs stem \(0–100%\)"/);
  assert.match(app, /mvLabel: "Heater command vs actual power \(0–100%\)"/);
  assert.match(app, /mvLabel: "Coolant demand vs stem \(0–100%\)"/);
  assert.doesNotMatch(app, /ctx\.fillText\(String\(v\), PAD_L - 7/);
  // FIX2: jacket pipe far right of GEN/REM values; vessel widened so
  // CA text clears inner walls (112..216) by >=6px.
  assert.match(app, /pipe\("M 228 170 L 288 170 L 288 326", LGREY\)/);
  assert.match(app, /rotate\(-90 306 238\)">JACKET OUT/);
  assert.match(app, /<rect x="112" y="138" width="104" height="146"/);
  assert.match(app, /<rect x="118" y="140" width="92" height="110"/);
  // FIX3: compact two-column scorecard, overflow visible, below banner.
  assert.match(css, /#scorecard-rows \{\n    display: grid; grid-template-columns: 1fr 1fr;/);
  assert.match(css, /width: min\(470px, calc\(100% - 28px\)\);\n    max-height: none; overflow: visible;/);
  assert.match(app, /card\.style\.top = `\$\{banner\.offsetTop \+ banner\.offsetHeight \+ 6\}px`;/);
  assert.match(app, /\["Trip penalty", "−100 pts; run forfeited"\]/);
});
