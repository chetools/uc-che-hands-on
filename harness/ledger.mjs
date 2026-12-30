/**
 * Pure defect-ledger logic for the Tier 3 Branch A harness.
 *
 * 2-touch hysteresis: a finding needs 2 independent touches to open as
 * confirmed, unless severity is P0 (confirmed on first touch). Fixed
 * P0/P1 entries must gain a regression_id before status=ratcheted.
 * No I/O here; callers read/write harness/01_FIX_LEDGER.json.
 */

export const SURFACE_IDS = Object.freeze([
  "global_chrome",
  "lobby_join",
  "process_mimic",
  "trend_chart",
  "operator_controls",
  "competition_hud",
  "teacher_panel",
]);

export const DEFECT_CLASSES = Object.freeze([
  "gating",
  "layout",
  "copy",
  "sync",
  "domain",
]);

export const SEVERITIES = Object.freeze(["P0", "P1", "P2"]);
export const STATUSES = Object.freeze(["open", "fixed", "ratcheted", "wontfix"]);

const SEVERITY_RANK = { P0: 0, P1: 1, P2: 2 };

export const isConfirmed = (entry) =>
  entry.severity === "P0" || entry.touches >= 2;

const slug = (s) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Identity of a finding: explicit id, else (surface_id, defect_class, title). */
function sameFinding(entry, finding) {
  if (finding.id) return entry.id === finding.id;
  return (
    entry.surface_id === finding.surface_id &&
    entry.defect_class === finding.defect_class &&
    slug(entry.title) === slug(finding.title)
  );
}

function checkFinding(finding, errors, where) {
  if (!finding || typeof finding !== "object") {
    errors.push(`${where}: not an object`);
    return;
  }
  if (!SURFACE_IDS.includes(finding.surface_id))
    errors.push(`${where}: surface_id ${JSON.stringify(finding.surface_id)} not in taxonomy`);
  if (!DEFECT_CLASSES.includes(finding.defect_class))
    errors.push(`${where}: defect_class ${JSON.stringify(finding.defect_class)} not in {gating,layout,copy,sync,domain}`);
  if (!SEVERITIES.includes(finding.severity))
    errors.push(`${where}: severity ${JSON.stringify(finding.severity)} not P0|P1|P2`);
  if (typeof finding.title !== "string" || finding.title.trim() === "")
    errors.push(`${where}: title must be a non-empty string`);
}

/**
 * Validate a ledger object. Returns { ok, errors } — never throws on
 * malformed input, so a broken ledger reports all its problems at once.
 */
export function validateLedger(ledger) {
  const errors = [];
  if (!ledger || typeof ledger !== "object") {
    return { ok: false, errors: ["ledger: not an object"] };
  }
  if (!ledger._schema || typeof ledger._schema !== "object")
    errors.push("ledger: missing _schema documentation key");
  if (!Array.isArray(ledger.entries)) {
    errors.push("ledger: entries must be an array");
    return { ok: false, errors };
  }

  const ids = new Set();
  const regressionIds = new Set();
  ledger.entries.forEach((entry, i) => {
    const where = `entries[${i}]${entry?.id ? ` (${entry.id})` : ""}`;
    checkFinding(entry, errors, where);
    if (!entry || typeof entry !== "object") return;

    if (typeof entry.id !== "string" || entry.id.trim() === "")
      errors.push(`${where}: id must be a non-empty string`);
    else if (ids.has(entry.id)) errors.push(`${where}: duplicate id`);
    else ids.add(entry.id);

    if (!Number.isInteger(entry.touches) || entry.touches < 1)
      errors.push(`${where}: touches must be an integer >= 1`);

    if (!STATUSES.includes(entry.status))
      errors.push(`${where}: status ${JSON.stringify(entry.status)} not open|fixed|ratcheted|wontfix`);

    if (typeof entry.confirmed !== "boolean")
      errors.push(`${where}: confirmed must be a boolean`);
    else if (
      Number.isInteger(entry.touches) &&
      SEVERITIES.includes(entry.severity) &&
      entry.confirmed !== isConfirmed(entry)
    )
      errors.push(
        `${where}: confirmed=${entry.confirmed} violates 2-touch hysteresis ` +
          `(touches=${entry.touches}, severity=${entry.severity})`,
      );

    if (entry.regression_id !== null && typeof entry.regression_id !== "string")
      errors.push(`${where}: regression_id must be a string or null`);
    if (typeof entry.regression_id === "string") {
      if (entry.regression_id.trim() === "")
        errors.push(`${where}: regression_id must not be empty`);
      else if (regressionIds.has(entry.regression_id))
        errors.push(`${where}: duplicate regression_id ${entry.regression_id}`);
      else regressionIds.add(entry.regression_id);
    }
    if (entry.status === "ratcheted" && !entry.regression_id)
      errors.push(
        `${where}: status=ratcheted requires a regression_id ` +
          `(fixed ${entry.severity} entries gain one before ratcheting)`,
      );
  });

  return { ok: errors.length === 0, errors };
}

/**
 * Apply one independent touch of a finding. Pure: returns a new ledger,
 * never mutates the input. Creates the entry on first touch (confirmed
 * immediately only if P0); increments touches and re-derives confirmed
 * on later touches. Severity only ever escalates.
 *
 * finding: { id?, surface_id, defect_class, severity, title }
 * Returns { ledger, entry, created }.
 */
export function applyTouch(ledger, finding) {
  const errors = [];
  checkFinding(finding, errors, "finding");
  if (errors.length) throw new TypeError(errors.join("; "));
  const base = validateLedger(ledger);
  if (!base.ok) throw new TypeError(`invalid ledger: ${base.errors.join("; ")}`);

  const next = structuredClone(ledger);
  const existing = next.entries.find((e) => sameFinding(e, finding));

  if (existing) {
    existing.touches += 1;
    if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK[existing.severity])
      existing.severity = finding.severity;
    existing.confirmed = isConfirmed(existing);
    return { ledger: next, entry: existing, created: false };
  }

  const entry = {
    id: finding.id ?? `UC-${String(next.entries.length + 1).padStart(3, "0")}`,
    surface_id: finding.surface_id,
    defect_class: finding.defect_class,
    severity: finding.severity,
    title: finding.title,
    touches: 1,
    confirmed: finding.severity === "P0",
    status: "open",
    regression_id: null,
  };
  next.entries.push(entry);
  return { ledger: next, entry, created: true };
}
