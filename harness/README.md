# Harness — Tier 3 Branch A

- `01_FIX_LEDGER.json` — defect ledger keyed by (surface_id, defect_class)
  with 2-touch hysteresis (schema + rule documented in-file under `_schema`).
- `ledger.mjs` — pure `validateLedger(ledger)` / `applyTouch(ledger, finding)`.
- `role1_capture.py` — Role 1a Playwright captures (Units 1-4 at 1280x720 +
  1600x900, waits for `data-calc-status="ready"`, asserts zero NaN text and
  no console/page errors; blocking) + Role 1b stress probes (rapid slider
  drag min/max x20, keyboard extremes, unit backtrack 1->4->1, pause/resume;
  non-blocking, reported). Writes `captures/report.json`,
  `captures/contact-sheet.html`, `captures/unit<N>-<W>x<H>.png` (PNGs gitignored).
  Exit code non-zero only on Role 1a failures.
- `../tests/ux_regression.spec.ts` — node:test ratchet: ledger schema +
  hysteresis, DOM contract (capture hook, palette tokens, no logo,
  aria-disabled), every ratcheted ledger entry's regression_id present.

## Run captures (nvidia4060)
```sh
cd ~/uc-che-hands-on
uv run --no-project --offline --with playwright python harness/role1_capture.py --port 8123
# or, where playwright is installed for the system python:
python3 harness/role1_capture.py --port 8123
```
The script serves the repo root itself, unsets `DISPLAY`/`WAYLAND_DISPLAY`,
and launches Chromium with `--no-sandbox` (verified WSL recipe).
Serialize Playwright per host — one capture run at a time.

## Run regression tests
```sh
node --test tests/ux_regression.spec.ts
```
