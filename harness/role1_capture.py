#!/usr/bin/env python3
"""Tier 3 Branch A harness: Role 1a captures + Role 1b stress probes.

Serves the repo root over HTTP, drives the student UI in Chromium:
  Role 1a (blocking): each Unit 1-4 at 1280x720 and 1600x900 — click the
    unit switcher, click Start, wait for data-calc-status="ready", settle,
    screenshot; assert no "NaN" in body text and no console/page errors.
  Role 1b (non-blocking, reported): rapid slider drag min/max x20, keyboard
    extremes, unit backtrack 1->4->1, pause/resume; after each probe assert
    no NaN, no new page errors, score/timer readouts finite.

Writes harness/captures/report.json + contact-sheet.html (+ PNGs).
Exit code is non-zero only on Role 1a failures.

Run (nvidia4060, uv cache):  python3 harness/role1_capture.py --port 8123
  or: uv run --no-project --offline --with playwright python harness/role1_capture.py --port 8123
Launch recipe: DISPLAY/WAYLAND_DISPLAY unset, chromium --no-sandbox.
"""

import argparse
import functools
import html
import http.server
import json
import math
import os
import re
import sys
import threading
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CAPTURES = Path(__file__).resolve().parent / "captures"
VIEWPORTS = [(1280, 720), (1600, 900)]
UNITS = [1, 2, 3, 4]
SETTLE_MS = 1200


def serve(root: Path, port: int) -> http.server.ThreadingHTTPServer:
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root))
    # Silence per-request logging; failures surface in the report instead.
    handler.log_message = lambda *a, **k: None  # type: ignore[attr-defined]
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class PageWatch:
    """Collect console errors + page errors for one page."""

    def __init__(self, page):
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []
        page.on("console", self._on_console)
        page.on("pageerror", lambda e: self.page_errors.append(str(e)))

    def _on_console(self, msg):
        if msg.type == "error":
            self.console_errors.append(msg.text)

    def snapshot(self):
        return len(self.console_errors), len(self.page_errors)

    def new_errors(self, snap):
        return {
            "console_errors": self.console_errors[snap[0]:],
            "page_errors": self.page_errors[snap[1]:],
        }


def body_text(page) -> str:
    try:
        return page.evaluate("() => document.body ? document.body.innerText : ''")
    except Exception:
        return ""


def has_nan(page) -> bool:
    return "NaN" in body_text(page)


def click_first(page, selectors, timeout_ms=3000) -> str | None:
    """Click the first visible element matching any selector; return it or None."""
    for sel in selectors:
        try:
            loc = page.locator(sel).first
            if loc.count() and loc.is_visible():
                loc.click(timeout=timeout_ms)
                return sel
        except Exception:
            continue
    return None


def unit_selectors(unit: int):
    return [
        f'[data-unit="{unit}"]',
        f'[data-testid="unit-{unit}"]',
        f'button:has-text("Unit {unit}")',
        f'[role="tab"]:has-text("Unit {unit}")',
        f'button:text-is("{unit}")',
    ]


def start_selectors():
    return [
        '[data-testid="start"]',
        'button:has-text("Start")',
        'button:has-text("Resume")',
    ]


def wait_ready(page, timeout_ms=10000) -> bool:
    try:
        page.wait_for_selector('[data-calc-status="ready"]', timeout=timeout_ms)
        return True
    except Exception:
        return False


def finite_readouts(page) -> dict:
    """Score/timer readouts must exist and parse to finite numbers."""
    texts = page.evaluate(
        """() => {
          const out = {};
          const els = document.querySelectorAll(
            '[data-testid*="score" i], [data-testid*="timer" i], [data-testid*="time" i], [id*="score" i], [id*="timer" i]');
          els.forEach(el => { out[el.getAttribute('data-testid') || el.id] = el.innerText; });
          return out;
        }"""
    )
    if not texts:
        # Fallback: labelled numbers in visible text, e.g. "Score 120", "Time 0:45".
        text = body_text(page)
        for label in ("score", "time", "timer"):
            m = re.search(rf"{label}\D{{0,12}}([\d][\d:.,]*)", text, re.IGNORECASE)
            if m:
                texts[label] = m.group(1)
    parsed, ok = {}, bool(texts)
    for key, raw in texts.items():
        nums = re.findall(r"-?\d+(?:\.\d+)?", str(raw).replace(":", " "))
        vals = [float(n) for n in nums]
        parsed[key] = {"raw": raw, "values": vals}
        if not vals or not all(math.isfinite(v) for v in vals):
            ok = False
    return {"ok": ok, "readouts": parsed}


def role1a(browser, base_url: str) -> dict:
    failures, captures = [], []
    for width, height in VIEWPORTS:
        context = browser.new_context(viewport={"width": width, "height": height})
        page = context.new_page()
        watch = PageWatch(page)
        for unit in UNITS:
            label = f"unit{unit}-{width}x{height}"
            snap = watch.snapshot()
            try:
                page.goto(base_url, wait_until="load", timeout=15000)
                if not click_first(page, unit_selectors(unit)):
                    failures.append(f"{label}: unit switcher for Unit {unit} not found/clickable")
                    continue
                if not click_first(page, start_selectors()):
                    failures.append(f"{label}: Start control not found/clickable")
                    continue
                if not wait_ready(page):
                    failures.append(f'{label}: data-calc-status="ready" never appeared')
                    continue
                page.wait_for_timeout(SETTLE_MS)
                if has_nan(page):
                    failures.append(f"{label}: 'NaN' present in body text")
                shot = CAPTURES / f"{label}.png"
                page.screenshot(path=str(shot))
                captures.append({"unit": unit, "viewport": f"{width}x{height}", "file": shot.name})
            except Exception as exc:  # keep capturing the remaining units
                failures.append(f"{label}: {type(exc).__name__}: {exc}")
            errs = watch.new_errors(snap)
            for kind, msgs in errs.items():
                for m in msgs:
                    failures.append(f"{label}: {kind[:-1]}: {m}")
        context.close()
    return {"passed": not failures, "failures": failures, "captures": captures}


def probe_result(page, watch, snap, name, detail="") -> dict:
    errs = watch.new_errors(snap)
    readouts = finite_readouts(page)
    ok = (
        not has_nan(page)
        and not errs["page_errors"]
        and readouts["ok"]
    )
    return {
        "name": name,
        "ok": ok,
        "detail": detail,
        "nan_in_body": has_nan(page),
        "new_page_errors": errs["page_errors"],
        "new_console_errors": errs["console_errors"],
        "readouts": readouts,
    }


def role1b(browser, base_url: str) -> dict:
    """Stress probes. Non-blocking: every outcome is reported, none gates."""
    probes = []
    context = browser.new_context(viewport={"width": 1280, "height": 720})
    page = context.new_page()
    watch = PageWatch(page)
    try:
        page.goto(base_url, wait_until="load", timeout=15000)
        click_first(page, unit_selectors(1))
        click_first(page, start_selectors())
        wait_ready(page)
        page.wait_for_timeout(SETTLE_MS)
    except Exception as exc:
        probes.append({"name": "setup", "ok": False, "detail": f"{type(exc).__name__}: {exc}"})
        context.close()
        return {"passed": False, "probes": probes}

    # 1. Rapid slider drag min/max x20.
    snap = watch.snapshot()
    try:
        slider = page.locator('input[type="range"]').first
        box = slider.bounding_box()
        if not box:
            raise RuntimeError("no visible range slider")
        cy = box["y"] + box["height"] / 2
        for i in range(20):
            x = box["x"] + (box["width"] - 2 if i % 2 == 0 else 2)
            page.mouse.move(box["x"] + box["width"] / 2, cy)
            page.mouse.down()
            page.mouse.move(x, cy, steps=3)
            page.mouse.up()
        page.wait_for_timeout(600)
        probes.append(probe_result(page, watch, snap, "rapid_slider_drag_min_max_x20"))
    except Exception as exc:
        probes.append({"name": "rapid_slider_drag_min_max_x20", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    # 2. Keyboard extremes on the slider.
    snap = watch.snapshot()
    try:
        slider = page.locator('input[type="range"]').first
        slider.focus()
        for key in ["End", "Home", "PageUp", "PageDown",
                    "ArrowRight", "ArrowLeft", "End", "Home"]:
            page.keyboard.press(key)
            page.wait_for_timeout(80)
        page.wait_for_timeout(600)
        probes.append(probe_result(page, watch, snap, "keyboard_extremes"))
    except Exception as exc:
        probes.append({"name": "keyboard_extremes", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    # 3. Unit backtrack 1 -> 4 -> 1.
    snap = watch.snapshot()
    try:
        for unit in (4, 1):
            if not click_first(page, unit_selectors(unit)):
                raise RuntimeError(f"unit switcher {unit} not clickable")
            page.wait_for_timeout(400)
        if not wait_ready(page, timeout_ms=5000):
            raise RuntimeError('data-calc-status="ready" lost after backtrack')
        probes.append(probe_result(page, watch, snap, "unit_backtrack_1_4_1"))
    except Exception as exc:
        probes.append({"name": "unit_backtrack_1_4_1", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    # 4. Pause / resume.
    snap = watch.snapshot()
    try:
        click_first(page, start_selectors())  # ensure running
        page.wait_for_timeout(500)
        if not click_first(page, ['[data-testid="pause"]', 'button:has-text("Pause")']):
            raise RuntimeError("Pause control not found/clickable")
        page.wait_for_timeout(700)
        if not click_first(page, ['[data-testid="resume"]', 'button:has-text("Resume")',
                                  'button:has-text("Start")']):
            raise RuntimeError("Resume/Start control not found after Pause")
        page.wait_for_timeout(700)
        probes.append(probe_result(page, watch, snap, "pause_resume"))
    except Exception as exc:
        probes.append({"name": "pause_resume", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    context.close()
    return {"passed": all(p["ok"] for p in probes), "probes": probes}


def write_contact_sheet(report: dict) -> None:
    rows = []
    for cap in report["role1a"]["captures"]:
        rows.append(
            f'<figure><img src="{html.escape(cap["file"])}" alt="Unit {cap["unit"]} '
            f'{html.escape(cap["viewport"])}"><figcaption>Unit {cap["unit"]} · '
            f'{html.escape(cap["viewport"])}</figcaption></figure>'
        )
    failures = "".join(f"<li>{html.escape(f)}</li>" for f in report["role1a"]["failures"])
    probes = "".join(
        f'<li>{"PASS" if p["ok"] else "FAIL"} — {html.escape(p["name"])}'
        f'{": " + html.escape(p.get("detail", "")) if p.get("detail") else ""}</li>'
        for p in report["role1b"]["probes"]
    )
    (CAPTURES / "contact-sheet.html").write_text(
        "<!doctype html><meta charset='utf-8'><title>Role 1 captures</title>"
        "<style>body{font-family:system-ui}figure{display:inline-block;margin:8px}"
        "img{width:640px;border:1px solid #999}</style>"
        f"<h1>Role 1a captures ({'PASS' if report['role1a']['passed'] else 'FAIL'})</h1>"
        + ("".join(rows) or "<p>No captures.</p>")
        + (f"<h2>Role 1a failures</h2><ul>{failures}</ul>" if failures else "")
        + f"<h2>Role 1b probes (non-blocking)</h2><ul>{probes}</ul>",
        encoding="utf-8",
    )


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--root", type=Path, default=REPO_ROOT, help="directory to serve")
    args = ap.parse_args()

    # Verified launch recipe: WSLg display env makes headless Chromium hang.
    os.environ.pop("DISPLAY", None)
    os.environ.pop("WAYLAND_DISPLAY", None)

    CAPTURES.mkdir(parents=True, exist_ok=True)
    server = serve(args.root, args.port)
    base_url = f"http://127.0.0.1:{args.port}/"
    started = time.time()
    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--no-sandbox"])
            try:
                report = {
                    "base_url": base_url,
                    "role1a": role1a(browser, base_url),
                    "role1b": role1b(browser, base_url),
                }
            finally:
                browser.close()
    finally:
        server.shutdown()
    report["duration_s"] = round(time.time() - started, 2)

    (CAPTURES / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    write_contact_sheet(report)

    print(f"Role 1a: {'PASS' if report['role1a']['passed'] else 'FAIL'} "
          f"({len(report['role1a']['captures'])} captures, "
          f"{len(report['role1a']['failures'])} failures)")
    for f in report["role1a"]["failures"]:
        print(f"  1a FAIL: {f}")
    print(f"Role 1b: {'PASS' if report['role1b']['passed'] else 'FAIL (non-blocking)'}")
    for p in report["role1b"]["probes"]:
        print(f"  1b {'PASS' if p['ok'] else 'FAIL'}: {p['name']}"
              + (f" — {p['detail']}" if p.get("detail") else ""))
    print(f"Report: {CAPTURES / 'report.json'}")
    return 0 if report["role1a"]["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
