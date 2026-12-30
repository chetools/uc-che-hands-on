#!/usr/bin/env node
/**
 * Clean-room checker (guardrail 5, as amended 2026-12-30).
 * Source code must not reference the prior workshop codebase. The one
 * permitted carry-over is the S-curve actuator behaviour, documented in
 * AMENDMENTS.md and implemented from the ODE in src/solver/actuator.ts —
 * behaviour, not code or design. Docs that state the prohibition itself
 * are out of scope; this scans src/ only.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const FORBIDDEN = [/moeterm/i, /midterm/i, /stemunleashed/i];
const root = new URL("../src/", import.meta.url).pathname;

let failures = 0;
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else {
      const text = readFileSync(path, "utf8");
      for (const pattern of FORBIDDEN) {
        // The actuator header names the amendment's source once, by design.
        const hits = text.split("\n").filter((l) => pattern.test(l));
        const allowed = path.endsWith("solver/actuator.ts") ? 1 : 0;
        if (hits.length > allowed) {
          failures++;
          console.error(`${path}: forbidden reference ${pattern}: ${hits[allowed]?.trim()}`);
        }
      }
    }
  }
}
walk(root);
if (failures) {
  console.error(`clean-room check FAILED (${failures})`);
  process.exit(1);
}
console.log("clean-room check PASS (src/ carries no prior-codebase references)");
