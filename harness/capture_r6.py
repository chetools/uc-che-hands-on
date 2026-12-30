#!/usr/bin/env python3
"""r6 full-horizon Unit 4 captures: Stage 1 (Manual vs PID) and
Stage 2 (vs MPC) at t=40 s and t=115 s, 1280x720.

Manual run is driven by a scripted proportional operator
(demand = 50 + 4*(PV-SP), polled from the DOM) at 4x speed
(practice classification is fine for capture). Finishing the manual
Stage 1 run unlocks Stage 2; the MPC then drives itself.

Run (nvidia4060): uv run --no-project --offline --with playwright \
    python harness/capture_r6.py --port 8123
Launch recipe: DISPLAY/WAYLAND_DISPLAY unset, chromium --no-sandbox.
Writes harness/captures/unit4-stage{1,2}-t{40,115}-1280x720.png.
"""
import argparse
import functools
import http.server
import os
import re
import threading
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CAPTURES = Path(__file__).resolve().parent / "captures"


def serve(root: Path, port: int):
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root))
    handler.log_message = lambda *a, **k: None
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def sim_time(page) -> float:
    text = page.locator("#hud-timer").inner_text()
    return float(re.search(r"([\d.]+)", text).group(1))


def pv_value(page) -> float:
    text = page.locator("#pv-value").inner_text()
    return float(re.search(r"(-?[\d.]+)", text).group(1))


def set_speed_4x(page):
    for _ in range(3):
        if "4" in page.locator("#btn-speed").inner_text():
            return
        page.locator("#btn-speed").click()
        page.wait_for_timeout(120)


def set_demand(page, pct: float):
    page.evaluate(
        """(pct) => {
          const s = document.querySelector('input[type="range"]');
          s.value = String(Math.max(0, Math.min(100, pct)));
          s.dispatchEvent(new Event('input', { bubbles: true }));
        }""",
        pct,
    )


def drive_manual_until(page, target_t: float, shots: dict):
    """Scripted P operator; screenshot at each time in shots {t: name}."""
    pending = sorted(shots)
    while True:
        t = sim_time(page)
        if pending and t >= pending[0]:
            name = shots.pop(pending.pop(0))
            page.screenshot(path=str(CAPTURES / name))
            print(f"captured {name} at t={t:.1f}")
        if t >= target_t:
            return
        sp = 364.0 if t >= 55 else 360.0
        set_demand(page, 50 + 4 * (pv_value(page) - sp))
        page.wait_for_timeout(200)


def wait_until(page, target_t: float, shots: dict, timeout_s: float = 120):
    pending = sorted(shots)
    waited = 0.0
    while waited < timeout_s:
        t = sim_time(page)
        if pending and t >= pending[0]:
            name = shots.pop(pending.pop(0))
            page.screenshot(path=str(CAPTURES / name))
            print(f"captured {name} at t={t:.1f}")
        if t >= target_t:
            return
        page.wait_for_timeout(200)
        waited += 0.2
    raise RuntimeError(f"timeout waiting for t={target_t}, at t={sim_time(page)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8123)
    args = ap.parse_args()
    os.environ.pop("DISPLAY", None)
    os.environ.pop("WAYLAND_DISPLAY", None)
    CAPTURES.mkdir(exist_ok=True)
    serve(REPO_ROOT, args.port)
    from playwright.sync_api import sync_playwright

    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"http://127.0.0.1:{args.port}/index.html")
        page.wait_for_selector('[data-calc-status="ready"]', timeout=10000)
        page.locator('button:has-text("Unit 4")').first.click()
        page.wait_for_timeout(300)
        set_speed_4x(page)
        page.locator("#btn-start").click()
        # Stage 1 manual full horizon; finish unlocks Stage 2.
        drive_manual_until(page, 119.5, {
            40: "unit4-stage1-t40-1280x720.png",
            115: "unit4-stage1-t115-1280x720.png",
        })
        page.wait_for_timeout(1500)  # run finishes, Stage 2 unlocks
        stage = page.locator("#stage-label").inner_text()
        print(f"stage label after Stage 1: {stage}")
        # Stage 2: select MPC drive, reset, start; MPC drives itself.
        page.locator('#mode-switcher button:has-text("MPC")').click()
        page.wait_for_timeout(300)
        set_speed_4x(page)
        page.locator("#btn-start").click()
        wait_until(page, 119.5, {
            40: "unit4-stage2-t40-1280x720.png",
            115: "unit4-stage2-t115-1280x720.png",
        })
        browser.close()
        if errors:
            raise RuntimeError(f"page errors: {errors}")
    print("capture_r6: 4 PNGs written")


if __name__ == "__main__":
    main()
