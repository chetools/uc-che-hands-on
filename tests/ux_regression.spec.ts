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
