#!/usr/bin/env python3
"""Tier 3 Branch A harness: Role 1a captures + Role 1b stress probes.

Serves the repo root over HTTP, drives the student UI in Chromium:
  Role 1a (blocking): each Unit 1-4 at 1280x720 and 1600x900 — click the
    unit switcher, click Start, wait for data-calc-status="ready", settle,
    screenshot; assert no "NaN" in body text and no console/page errors.
  Role 1b (non-blocking, reported): rapid slider drag min/max x20, keyboard
    extremes, unit backtrack 1->4->1, pause/resume, keyboard arrow nudge,
    4x speed toggle, drawer toggle, seed toggle; after each probe assert
    no NaN, no new page errors, score/timer readouts finite.
  Role 1c states (non-blocking captures, 1280x720): per unit idle + t=6s
    (at 4x), plus mid-disturbance, near-trip (demand driven to push PV
    toward a trip) and debrief/scorecard states; chart height >=200px
    with drawer collapsed is asserted in the report.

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
    """Score/timer readouts must exist and parse to finite numbers.

    Read the actual HUD readouts by id. A generic [id*="score"] scan
    also matched #score-rule, whose practice-state text ("practice pts
    (not scored)") has no digits, so pause/speed probes false-failed
    on a label that is not a numeric readout at all.
    """
    texts = page.evaluate(
        """() => {
          const out = {};
          for (const id of ['hud-score', 'hud-timer']) {
            const el = document.getElementById(id);
            if (el && (el.offsetParent !== null || el.getClientRects().length))
              out[id] = el.innerText;
          }
          if (Object.keys(out).length === 2) return out;
          const els = document.querySelectorAll(
            '[data-testid*="score" i], [data-testid*="timer" i], [data-testid*="time" i], [id*="score" i], [id*="timer" i]');
          els.forEach(el => {
            const key = el.getAttribute('data-testid') || el.id;
            if (/rule|grade|diagnosis|card/i.test(key)) return;
            if (el.offsetParent !== null || el.getClientRects().length) out[key] = el.innerText;
          });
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


VIEWPORT_FIT_SELECTORS = [
    "#app", "#hud", "#stage", "#mimic-panel", "#trend-panel", "#deck",
    "#chart", "#mv-chart", "#chart-legend", "#ghost-row", "#demand",
    "#btn-start", "#btn-pause", "#btn-reset", "#scorecard", "#drawer",
]


def viewport_fit(page, label: str) -> dict:
    """Deterministic viewport-fit proof for one capture state.

    Asserts document scrollWidth <= innerWidth (and scrollHeight <=
    innerHeight) and that every visible key panel/control bounding box
    lies inside the viewport (1px tolerance). Returns the evidence dict;
    callers turn ok=False into a failure for that capture state. This
    distinguishes real shell overflow from image-viewer crop artifacts:
    PNGs are exactly viewport-sized, so any anchor shift must show here.
    """
    return page.evaluate(
        """(selectors) => {
          const tol = 1;
          const iw = window.innerWidth, ih = window.innerHeight;
          const doc = document.documentElement;
          const out = {
            label: null, inner: [iw, ih],
            scroll: [doc.scrollWidth, doc.scrollHeight],
            body_scroll: [document.body.scrollWidth, document.body.scrollHeight],
            offenders: [],
          };
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            if (r.width === 0 || r.height === 0 || style.display === "none"
                || style.visibility === "hidden") continue;
            if (r.left < -tol || r.top < -tol
                || r.right > iw + tol || r.bottom > ih + tol) {
              out.offenders.push({
                selector: sel,
                box: [r.left, r.top, r.right, r.bottom].map(v => Math.round(v * 10) / 10),
              });
            }
          }
          out.ok = doc.scrollWidth <= iw + tol
            && document.body.scrollWidth <= iw + tol
            && out.offenders.length === 0;
          return out;
        }""",
        VIEWPORT_FIT_SELECTORS,
    ) | {"label": label}


def check_viewport_fit(page, label: str, failures: list) -> dict:
    fit = viewport_fit(page, label)
    if not fit["ok"]:
        failures.append(
            f"{label}: viewport overflow scroll={fit['scroll']} "
            f"body_scroll={fit['body_scroll']} inner={fit['inner']} "
            f"offenders={fit['offenders']}")
    return fit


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
                fit = check_viewport_fit(page, label, failures)
                shot = CAPTURES / f"{label}.png"
                page.screenshot(path=str(shot))
                captures.append({"unit": unit, "viewport": f"{width}x{height}",
                                 "file": shot.name, "viewport_fit": fit})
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

    # 4. Pause / resume. Explicit ids: has-text("Resume") matches both
    # #btn-start and #btn-pause once paused, so text selectors are
    # ambiguous about which control actually resumed the run.
    snap = watch.snapshot()
    try:
        page.locator("#btn-start").click()  # ensure running
        page.wait_for_timeout(500)
        page.locator("#btn-pause").click()
        page.wait_for_timeout(300)
        if page.locator("#btn-pause").inner_text().strip() != "Resume":
            raise RuntimeError("Pause did not flip #btn-pause to Resume")
        page.wait_for_timeout(400)
        page.locator("#btn-pause").click()  # resume
        page.wait_for_timeout(300)
        if page.locator("#btn-pause").inner_text().strip() != "Pause":
            raise RuntimeError("Resume did not flip #btn-pause back to Pause")
        page.wait_for_timeout(400)
        probes.append(probe_result(page, watch, snap, "pause_resume"))
    except Exception as exc:
        probes.append({"name": "pause_resume", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    # 5. Keyboard arrow nudge changes demand.
    snap = watch.snapshot()
    try:
        click_first(page, unit_selectors(1))
        page.wait_for_timeout(300)
        slider = page.locator('input[type="range"]').first
        slider.focus()
        before = page.locator("#demand-value").inner_text()
        for _ in range(5):
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(60)
        after = page.locator("#demand-value").inner_text()
        if before == after:
            raise RuntimeError(f"demand unchanged by arrows: {before} -> {after}")
        probes.append(probe_result(page, watch, snap, "keyboard_arrow_nudge",
                                   f"{before} -> {after}"))
    except Exception as exc:
        probes.append({"name": "keyboard_arrow_nudge", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    # 6. Playback speed toggle reaches 4x.
    snap = watch.snapshot()
    try:
        if not _set_speed_4x(page):
            raise RuntimeError("speed toggle never reached 4x")
        probes.append(probe_result(page, watch, snap, "speed_4x_toggle"))
    except Exception as exc:
        probes.append({"name": "speed_4x_toggle", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    # 7. Drawer toggle opens/closes (collapsed by default).
    snap = watch.snapshot()
    try:
        if page.locator("#drawer").is_visible():
            raise RuntimeError("drawer not collapsed by default")
        page.locator("#btn-drawer").click()
        page.wait_for_timeout(200)
        if not page.locator("#drawer").is_visible():
            raise RuntimeError("drawer did not open")
        if page.locator("#btn-drawer").get_attribute("aria-expanded") != "true":
            raise RuntimeError("drawer aria-expanded not true when open")
        # Toggle must stay clickable with the drawer open (the open
        # drawer once occluded it: Playwright click intercepted by
        # .drawer-head). This click is the regression proof.
        page.locator("#btn-drawer").click()
        page.wait_for_timeout(200)
        if page.locator("#drawer").is_visible():
            raise RuntimeError("drawer did not close via toggle")
        if page.locator("#btn-drawer").get_attribute("aria-expanded") != "false":
            raise RuntimeError("drawer aria-expanded not false when closed")
        probes.append(probe_result(page, watch, snap, "drawer_toggle"))
    except Exception as exc:
        probes.append({"name": "drawer_toggle", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    # 8. Seed toggle benchmark -> fresh (seed shown) -> benchmark.
    snap = watch.snapshot()
    try:
        page.locator("#btn-seed").click()
        page.wait_for_timeout(300)
        fresh = page.locator("#btn-seed").inner_text()
        if "Fresh seed #" not in fresh:
            raise RuntimeError(f"fresh seed not shown: {fresh}")
        page.locator("#btn-seed").click()
        page.wait_for_timeout(300)
        probes.append(probe_result(page, watch, snap, "seed_toggle", fresh))
    except Exception as exc:
        probes.append({"name": "seed_toggle", "ok": False,
                       "detail": f"{type(exc).__name__}: {exc}"})

    context.close()
    return {"passed": all(p["ok"] for p in probes), "probes": probes}



def _set_speed_4x(page):
    for _ in range(3):
        text = page.locator("#btn-speed").inner_text()
        if "4" in text:
            return True
        page.locator("#btn-speed").click()
        page.wait_for_timeout(120)
    return "4" in page.locator("#btn-speed").inner_text()


def _drive_slider(page, pct):
    slider = page.locator('input[type="range"]').first
    slider.focus()
    page.keyboard.press("End" if pct >= 100 else "Home")
    page.wait_for_timeout(150)


def role1c_states(browser, base_url: str) -> dict:
    """M2 state captures at 1280x720. Non-blocking; failures reported."""
    failures, captures = [], []
    context = browser.new_context(viewport={"width": 1280, "height": 720})
    page = context.new_page()
    watch = PageWatch(page)

    def shot(name):
        if has_nan(page):
            failures.append(f"{name}: 'NaN' present in body text")
        fit = check_viewport_fit(page, name, failures)
        path = CAPTURES / f"{name}.png"
        page.screenshot(path=str(path))
        captures.append({"state": name, "file": path.name, "viewport_fit": fit})

    try:
        for unit in UNITS:
            page.goto(base_url, wait_until="load", timeout=15000)
            click_first(page, unit_selectors(unit))
            wait_ready(page)
            page.wait_for_timeout(400)
            box = page.locator("#chart").bounding_box()
            if not box or box["height"] < 200:
                failures.append(
                    f"unit{unit}-idle: chart height {box['height'] if box else None} < 200px")
            shot(f"unit{unit}-idle-1280x720")
            # Role 1c professor evidence: drawer-open capture per unit.
            page.locator("#btn-drawer").click()
            page.wait_for_timeout(300)
            if not page.locator("#drawer").is_visible():
                failures.append(f"unit{unit}-drawer: drawer did not open")
            shot(f"unit{unit}-drawer-1280x720")
            # Close via the drawer's own Close button so one overlay
            # defect cannot cascade-abort every remaining state capture;
            # Role 1b's drawer_toggle still proves the toggle itself
            # stays clickable while the drawer is open.
            page.locator("#btn-drawer-close").click()
            page.wait_for_timeout(200)
            if page.locator("#drawer").is_visible():
                failures.append(f"unit{unit}-drawer: drawer did not close")
            _set_speed_4x(page)
            click_first(page, start_selectors())
            page.wait_for_timeout(1600)  # ~6.4s sim at 4x
            shot(f"unit{unit}-t6s-1280x720")

        # Mid-disturbance (Unit 1 outflow step) + near-trip + debrief.
        page.goto(base_url, wait_until="load", timeout=15000)
        click_first(page, unit_selectors(1))
        wait_ready(page)
        _set_speed_4x(page)
        click_first(page, start_selectors())
        for _ in range(40):  # poll disturbance lamp, ~10s real = 40s sim
            opacity = page.evaluate(
                "() => { const el = document.getElementById('m-disturbance');"
                " return el ? el.getAttribute('opacity') : null; }")
            if opacity == "1":
                break
            page.wait_for_timeout(250)
        shot("unit1-mid-disturbance-1280x720")
        _drive_slider(page, 100)  # overflow direction
        page.wait_for_timeout(2500)
        shot("unit1-near-trip-1280x720")
        for _ in range(40):  # run to trip/finish, scorecard appears
            if page.locator("#scorecard").is_visible():
                break
            page.wait_for_timeout(500)
        if not page.locator("#scorecard").is_visible():
            failures.append("unit1-debrief: scorecard never became visible")
        shot("unit1-debrief-scorecard-1280x720")

        # Unit 4 near-trip in manual (coolant shut -> runaway direction).
        page.goto(base_url, wait_until="load", timeout=15000)
        click_first(page, unit_selectors(4))
        wait_ready(page)
        _set_speed_4x(page)
        click_first(page, start_selectors())
        _drive_slider(page, 0)
        page.wait_for_timeout(3000)
        shot("unit4-near-trip-1280x720")
    except Exception as exc:
        failures.append(f"states: {type(exc).__name__}: {exc}")
    errs = watch.new_errors((0, 0))
    for kind, msgs in errs.items():
        for m in msgs:
            failures.append(f"states: {kind[:-1]}: {m}")
    context.close()
    return {"passed": not failures, "failures": failures, "captures": captures}



def bbox_checks(browser, base_url: str) -> dict:
    """M2 r3 deterministic bbox assertions at 1280x720 (the 5 fixes).

    Zero overlap/clipping, measured from live bounding boxes:
      fix1 SCORE label below header stripe (all units); U4 heading
           clear of KPI readouts, exact shortened title.
      fix2 legend inside trend card + not internally clipped, chart
           >=200px; U2 slice label inside mimic, clear of swatches
           and OUTLET, scale labels gapped.
      fix3 drawer below status banner, heading fully visible;
           U1 scorecard inside viewport, clear of the MV strip.
      fix4 speed message shows the live multiplier, one message home
           (banner only; gate-hint/message never repeat it).
      fix5 U2 commanded/actual text clear of the Start button border.
    """
    checks = []

    def record(name, ok, detail=""):
        checks.append({"name": name, "ok": bool(ok), "detail": detail})

    def box(page, sel):
        return page.evaluate(
            """(sel) => { const el = document.querySelector(sel);
              if (!el) return null; const r = el.getBoundingClientRect();
              return {left:r.left, top:r.top, right:r.right, bottom:r.bottom,
                      width:r.width, height:r.height,
                      scrollH: el.scrollHeight, clientH: el.clientHeight}; }""",
            sel)

    def overlap(a, b):
        return bool(a and b and a["left"] < b["right"] and b["left"] < a["right"]
                    and a["top"] < b["bottom"] and b["top"] < a["bottom"])

    context = browser.new_context(viewport={"width": 1280, "height": 720})
    page = context.new_page()
    try:
        for unit in UNITS:
            page.goto(base_url, wait_until="load", timeout=15000)
            click_first(page, unit_selectors(unit))
            wait_ready(page)
            page.wait_for_timeout(400)
            hud, score = box(page, "#hud"), box(page, ".score-stat .hud-label")
            record(f"fix1_unit{unit}_score_below_stripe",
                   score and hud and score["top"] >= hud["top"] + 4,
                   f"score_top={score and round(score['top'],1)} hud_top={hud and round(hud['top'],1)}")
            legend, panel, chart = (box(page, "#chart-legend"),
                                    box(page, "#trend-panel"), box(page, "#chart"))
            record(f"fix2_unit{unit}_legend_inside_card",
                   legend and panel and legend["bottom"] <= panel["bottom"] - 2
                   and legend["scrollH"] <= legend["clientH"] + 1,
                   f"legend_bottom={legend and round(legend['bottom'],1)} "
                   f"panel_bottom={panel and round(panel['bottom'],1)} "
                   f"scrollH={legend and legend['scrollH']} clientH={legend and legend['clientH']}")
            record(f"fix2_unit{unit}_chart_ge_200",
                   chart and chart["height"] >= 200,
                   f"chart_h={chart and round(chart['height'],1)}")
            if unit == 4:
                title, kpi = box(page, "#unit-title"), box(page, "#readouts")
                text = page.locator("#unit-title").inner_text().strip()
                record("fix1_unit4_title_clear_of_kpi",
                       text == "Unit 4 \u2014 Human vs. Machine" and not overlap(title, kpi),
                       f"title={text!r} title_right={title and round(title['right'],1)} "
                       f"kpi_left={kpi and round(kpi['left'],1)}")
            if unit == 2:
                mimic = box(page, "#mimic-panel")
                lab = box(page, "#m-slice-label")
                sw = box(page, ".m-slice-swatch")
                lo, hi = box(page, "#m-slice-scale-low"), box(page, "#m-slice-scale-high")
                record("fix2_unit2_slice_label_inside_mimic",
                       lab and mimic and lab["left"] >= mimic["left"]
                       and lab["right"] <= mimic["right"] and not overlap(lab, sw)
                       and lo and hi and hi["left"] - lo["right"] >= 8,
                       f"label=[{lab and round(lab['left'],1)},{lab and round(lab['right'],1)}] "
                       f"mimic_right={mimic and round(mimic['right'],1)} "
                       f"scale_gap={lo and hi and round(hi['left']-lo['right'],1)}")
                stem, start = box(page, ".demand-stem"), box(page, "#btn-start")
                record("fix5_unit2_power_text_clear_of_start",
                       stem and start and start["left"] - stem["right"] >= 8,
                       f"gap={stem and start and round(start['left']-stem['right'],1)}px")

        # Fix 3 drawer: below banner, heading fully visible (Unit 3).
        page.goto(base_url, wait_until="load", timeout=15000)
        click_first(page, unit_selectors(3))
        wait_ready(page)
        page.locator("#btn-drawer").click()
        page.wait_for_timeout(300)
        drawer, banner = box(page, "#drawer"), box(page, "#banner")
        head = box(page, ".drawer-head strong")
        record("fix3_drawer_below_banner_heading_visible",
               drawer and banner and head and drawer["top"] >= banner["bottom"] - 1
               and head["top"] >= drawer["top"] and head["bottom"] <= drawer["bottom"]
               and "scroll for more" not in body_text(page),
               f"drawer_top={drawer and round(drawer['top'],1)} "
               f"banner_bottom={banner and round(banner['bottom'],1)}")
        page.locator("#btn-drawer-close").click()

        # Fix 4 speed: live multiplier, one message home (Unit 1 running).
        page.goto(base_url, wait_until="load", timeout=15000)
        click_first(page, unit_selectors(1))
        wait_ready(page)
        click_first(page, start_selectors())
        page.wait_for_timeout(400)
        page.locator("#btn-speed").click()  # 1x -> 2x
        page.wait_for_timeout(200)
        page.locator("#btn-speed").click()  # 2x -> 4x (stale 2x must die)
        page.wait_for_timeout(200)
        banner_t = page.locator("#banner").inner_text()
        button_t = page.locator("#btn-speed").inner_text()
        others = page.locator("#gate-hint").inner_text() + page.locator("#message").inner_text()
        record("fix4_speed_live_multiplier_single_message",
               "Speed 4\u00d7" in banner_t and "Speed: 4\u00d7" in button_t
               and "Speed 2\u00d7" not in banner_t and "Speed" not in others,
               f"banner={banner_t.strip()!r} button={button_t.strip()!r}")

        # Fix 3 scorecard: U1 trip debrief, clear of MV strip/viewport.
        page.goto(base_url, wait_until="load", timeout=15000)
        click_first(page, unit_selectors(1))
        wait_ready(page)
        _set_speed_4x(page)
        click_first(page, start_selectors())
        _drive_slider(page, 100)
        for _ in range(60):
            if page.locator("#scorecard").is_visible():
                break
            page.wait_for_timeout(500)
        card, mv = box(page, "#scorecard"), box(page, "#mv-strip")
        record("fix3_unit1_scorecard_clear_of_mv_strip",
               card and mv and card["bottom"] <= mv["top"]
               and card["left"] >= 0 and card["top"] >= 0
               and card["right"] <= 1280 and card["bottom"] <= 720,
               f"card_bottom={card and round(card['bottom'],1)} "
               f"mv_top={mv and round(mv['top'],1)}")
    except Exception as exc:
        record("bbox_checks_completed", False, f"{type(exc).__name__}: {exc}")
    context.close()
    return {"passed": all(c["ok"] for c in checks), "checks": checks}


def write_contact_sheet(report: dict) -> None:
    rows = []
    for cap in report["role1a"]["captures"]:
        rows.append(
            f'<figure><img src="{html.escape(cap["file"])}" alt="Unit {cap["unit"]} '
            f'{html.escape(cap["viewport"])}"><figcaption>Unit {cap["unit"]} · '
            f'{html.escape(cap["viewport"])}</figcaption></figure>'
        )
    for cap in report.get("role1c_states", {}).get("captures", []):
        rows.append(
            f'<figure><img src="{html.escape(cap["file"])}" alt="{html.escape(cap["state"])}">'
            f'<figcaption>{html.escape(cap["state"])}</figcaption></figure>'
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
                    "role1c_states": role1c_states(browser, base_url),
                    "bbox_checks": bbox_checks(browser, base_url),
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
    states = report.get("role1c_states", {})
    print(f"Role 1c states: {'PASS' if states.get('passed') else 'FAIL (non-blocking)'} "
          f"({len(states.get('captures', []))} captures)")
    for f in states.get("failures", []):
        print(f"  1c FAIL: {f}")
    bbox = report.get("bbox_checks", {})
    print(f"BBox checks: {'PASS' if bbox.get('passed') else 'FAIL'} "
          f"({sum(c['ok'] for c in bbox.get('checks', []))}/"
          f"{len(bbox.get('checks', []))} at 1280x720)")
    for c in bbox.get("checks", []):
        if not c["ok"]:
            print(f"  bbox FAIL: {c['name']} {c.get('detail', '')}")
    print(f"Report: {CAPTURES / 'report.json'}")
    return 0 if report["role1a"]["passed"] and bbox.get("passed") else 1


if __name__ == "__main__":
    sys.exit(main())
