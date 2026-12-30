#!/usr/bin/env python3
"""M2 r4 deterministic DOM+SVG Geometry & Spacing Gate.

Drives Units 1-4 through idle / drawer / mid-run states (plus Unit 1
near-trip + debrief scorecard and Unit 4 near-trip) at 1280x720 AND
1366x768 in headless Chromium, collects getBoundingClientRect() for
every visible text-bearing element, SVG <text>, button and pill/badge,
and FAILS (exit nonzero) on any of:

  overlaps  intersection > 0.5px in both axes between two elements
            that are not ancestor/descendant. Declared containment
            excluded: parent-child (ancestor rule), canvas chart
            overlays (canvas has no DOM children; canvas itself is
            not a text candidate), and the #drawer / #scorecard
            overlays versus the background behind them. Overlaps
            *inside* an overlay still count.
  clips     bbox outside the viewport (>1px), scrollWidth/Height
            exceeding clientWidth/Height by >1px on a non-scrollable
            element (overflow auto/scroll is a declared scroll region
            and is skipped), or SVG text extending outside its <svg>.
  spacing   sibling clearance < 4px: two candidates with the same
            parent, projections overlapping on one axis, gap >= 0 and
            < 4px on the other axis. (Overlapping siblings are
            reported as overlaps, not double-counted as spacing.)

  svg_path_text_collisions (M2 r5 ratchet)
            a stroke-only SVG path/line/polyline/rect in a mimic whose
            sampled stroke centreline (expanded by half the client
            stroke width) intersects an SVG <text> bbox. Declared
            exclusions, principled not per-element: (1) filled shapes
            (fill != none) are backgrounds/containers/bars/slices/
            arrowheads/valve+pump bodies -- text on or inside them is
            the design, only stroke-only pipes/outlines/coils/lines
            can strike a label; (2) a collision occluded by an opaque
            (effective opacity >= 0.9) filled shape drawn between the
            stroke and the text covering >=95% of the text bbox (the
            CSTR readout box over the agitator, pump body over the
            outflow pipe) is not visible and does not count.
  card_scroll_clips (M2 r5 ratchet)
            visible #scorecard with scrollHeight > clientHeight + 1
            or scrollWidth > clientWidth + 1 (rows scroll-clipped),
            or scorecard bbox overlapping the #banner bbox.

Prints per-state and total counts
(overlaps/clips/spacing/svg_path_text_collisions/card_scroll_clips)
plus the top offenders with element descriptors, deduplicated
across states.

Run (nvidia4060, uv cache):
  uv run --no-project --offline --with playwright python harness/geometry_gate.py --port 8131
Local fallback (Muse VM): PYTHONPATH=~/workspace/.pylibs
  PLAYWRIGHT_BROWSERS_PATH=~/workspace/.playwright-browsers python3 harness/geometry_gate.py
Launch recipe: DISPLAY/WAYLAND_DISPLAY unset (done in-process below),
chromium --no-sandbox.
"""

import argparse
import collections
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

# Headless Chromium must not see the WSLg compositor (screenshot hangs).
os.environ.pop("DISPLAY", None)
os.environ.pop("WAYLAND_DISPLAY", None)

try:
    from playwright.sync_api import sync_playwright
except ModuleNotFoundError:  # Muse VM local fallback libs
    sys.path.insert(0, str(Path.home() / "workspace" / ".pylibs"))
    os.environ.setdefault(
        "PLAYWRIGHT_BROWSERS_PATH",
        str(Path.home() / "workspace" / ".playwright-browsers"))
    from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
VIEWPORTS = [(1280, 720), (1366, 768)]
UNITS = [1, 2, 3, 4]
MIN_CLEARANCE_PX = 4

COLLECT_JS = r"""
() => {
  const SELECTOR = [
    'button', 'input', 'select', 'a[href]', '[role="status"]',
    '[class*="pill"]', '[class*="chip"]', '[class*="badge"]',
    'h1', 'h2', 'h3', 'p', 'span', 'strong', 'label', 'li',
    'dt', 'dd', 'td', 'th', 'svg text',
  ].join(',');
  const els = [...document.querySelectorAll(SELECTOR)];
  const index = new Map(els.map((el, i) => [el, i]));
  const out = [];
  const directText = (el) => {
    let t = '';
    for (const n of el.childNodes)
      if (n.nodeType === 3) t += n.textContent;
    return t.trim();
  };
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/)
      .filter(Boolean).slice(0, 2).map(c => '.' + c).join('');
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 42);
    return `${tag}${id}${cls} "${text}"`;
  };
  for (const el of els) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    // Effective opacity: an opacity="0" SVG group hides its text too.
    let effOpacity = 1;
    for (let n = el; n; n = n.parentElement)
      effOpacity *= parseFloat(getComputedStyle(n).opacity || '1');
    if (effOpacity === 0) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    if (el.hidden || el.closest('[hidden]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const isSvgText = el.namespaceURI.includes('svg');
    const text = directText(el);
    const control = ['BUTTON', 'INPUT', 'SELECT', 'A'].includes(el.tagName);
    if (!text && !control && !isSvgText) continue;
    if (el.tagName === 'INPUT' && el.type === 'range' && !text) {
      // Slider is a control: keep it (its box must clear neighbours).
    }
    // Ancestor candidate indices (declared containment exclusion).
    const ancestors = [];
    let p = el.parentElement;
    while (p) { if (index.has(p)) ancestors.push(index.get(p)); p = p.parentElement; }
    const overlayRoot = el.closest('#drawer, #scorecard');
    let svgBox = null;
    if (isSvgText) {
      const svg = el.closest('svg');
      if (svg) { const sr = svg.getBoundingClientRect();
        svgBox = [sr.left, sr.top, sr.right, sr.bottom]; }
    }
    out.push({
      i: index.get(el),
      desc: describe(el),
      box: [r.left, r.top, r.right, r.bottom],
      parent: el.parentElement ? describe(el.parentElement) : '',
      parentKey: el.parentElement
        ? (el.parentElement.id || el.parentElement.className || el.parentElement.tagName)
          + '@' + [...document.querySelectorAll('*')].indexOf(el.parentElement)
        : '',
      ancestors,
      overlay: overlayRoot ? overlayRoot.id : null,
      scroll: isSvgText ? null : [el.scrollWidth, el.clientWidth,
                                  el.scrollHeight, el.clientHeight],
      overflow: [style.overflowX, style.overflowY],
      // Inside a declared scroll region (drawer/scorecard body) content
      // below the fold is reachable by scrolling, not clipped.
      inScrollRegion: (() => {
        for (let n = el.parentElement; n; n = n.parentElement) {
          const ns = getComputedStyle(n);
          if (['auto', 'scroll'].includes(ns.overflowY)
              || ['auto', 'scroll'].includes(ns.overflowX)) return true;
        }
        return false;
      })(),
      svgBox,
    });
  }
  // ---- M2 r5: SVG stroke-vs-text + scorecard scroll-clip ----
  const order = new Map([...document.querySelectorAll('*')].map((el, i) => [el, i]));
  const effOp = (el) => {
    let o = 1;
    for (let n = el; n; n = n.parentElement)
      o *= parseFloat(getComputedStyle(n).opacity || '1');
    return o;
  };
  const visible = (el) => {
    const st = getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden'
      && effOp(el) > 0 && !el.closest('[hidden]');
  };
  const svgTexts = [...document.querySelectorAll('svg text')].filter(visible)
    .map(el => { const r = el.getBoundingClientRect();
      return { desc: describe(el), box: [r.left, r.top, r.right, r.bottom],
               order: order.get(el) }; })
    .filter(t => t.box[2] > t.box[0] && t.box[3] > t.box[1]);
  const toClient = (el, x, y) => {
    const pt = new DOMPoint(x, y).matrixTransform(el.getScreenCTM());
    return [pt.x, pt.y];
  };
  const svgShapes = [], occluders = [];
  for (const el of document.querySelectorAll(
      'svg path, svg line, svg polyline, svg rect, svg circle')) {
    if (!visible(el)) continue;
    const st = getComputedStyle(el);
    const fill = st.fill, stroke = st.stroke;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) continue;
    // Opaque filled shape: candidate occluder (readout box, pump body).
    const fillOp = parseFloat(st.fillOpacity || '1');
    if (fill && fill !== 'none' && effOp(el) * fillOp >= 0.9) {
      occluders.push({ desc: describe(el), order: order.get(el),
        box: [r.left, r.top, r.right, r.bottom] });
    }
    if (el.tagName === 'circle') continue;  // gate scope: path/line/polyline/rect
    if (!stroke || stroke === 'none') continue;
    // Declared: filled = background/container/bar. <line> has no
    // fill area (computed fill is meaningless), so lines always count.
    if (el.tagName !== 'line' && fill && fill !== 'none') continue;
    const sw = parseFloat(st.strokeWidth || '0');
    if (!(sw > 0)) continue;
    // Client stroke width: scale by svg client/viewBox ratio.
    const svg = el.closest('svg');
    const vb = svg && svg.viewBox.baseVal;
    const scale = vb && vb.width ? svg.getBoundingClientRect().width / vb.width : 1;
    let pts = [];
    if (el.tagName === 'path') {
      const total = el.getTotalLength();
      const steps = Math.max(2, Math.min(400, Math.ceil(total / 2)));
      for (let k = 0; k <= steps; k++) {
        const p = el.getPointAtLength(total * k / steps);
        pts.push(toClient(el, p.x, p.y));
      }
    } else if (el.tagName === 'line') {
      pts = [toClient(el, +el.getAttribute('x1'), +el.getAttribute('y1')),
             toClient(el, +el.getAttribute('x2'), +el.getAttribute('y2'))];
    } else if (el.tagName === 'polyline') {
      pts = el.points && [...el.points].map(p => toClient(el, p.x, p.y));
    } else if (el.tagName === 'rect') {
      const x = +el.getAttribute('x'), y = +el.getAttribute('y');
      const w = +el.getAttribute('width'), h = +el.getAttribute('height');
      pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]
        .map(([px, py]) => toClient(el, px, py));
    }
    // Densify segment endpoints (line/polyline/rect) to <=2px steps.
    const dense = [];
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[k + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
      for (let j = 0; j < n; j++)
        dense.push([ax + (bx - ax) * j / n, ay + (by - ay) * j / n]);
    }
    if (pts.length) dense.push(pts[pts.length - 1]);
    svgShapes.push({ desc: describe(el), order: order.get(el),
      halfStroke: sw * scale / 2, pts: dense });
  }
  const cardEl = document.querySelector('#scorecard');
  const bannerEl = document.querySelector('#banner');
  let card = null;
  if (cardEl && !cardEl.hidden && visible(cardEl)) {
    const cr = cardEl.getBoundingClientRect();
    const br = bannerEl ? bannerEl.getBoundingClientRect() : null;
    card = { box: [cr.left, cr.top, cr.right, cr.bottom],
      scroll: [cardEl.scrollWidth, cardEl.clientWidth,
               cardEl.scrollHeight, cardEl.clientHeight],
      bannerBox: br && bannerEl.textContent.trim()
        ? [br.left, br.top, br.right, br.bottom] : null };
  }
  return { iw: window.innerWidth, ih: window.innerHeight, items: out,
           svgTexts, svgShapes, occluders, card };
}
"""


def analyse(state: str, data: dict) -> list[dict]:
    """Return violation dicts {kind, state, a, b, detail} for one state."""
    items = data["items"]
    iw, ih = data["iw"], data["ih"]
    violations = []

    def add(kind, a, b, detail):
        violations.append({"kind": kind, "state": state, "a": a, "b": b,
                           "detail": detail})

    # Clips.
    for it in items:
        l, t, r, b = it["box"]
        if not it.get("inScrollRegion") and (
                l < -1 or t < -1 or r > iw + 1 or b > ih + 1):
            add("clip", it["desc"], "viewport",
                f"box {[round(v,1) for v in it['box']]} outside {iw}x{ih}")
        if it["svgBox"]:
            sl, st, sr, sb = it["svgBox"]
            if l < sl - 1 or t < st - 1 or r > sr + 1 or b > sb + 1:
                add("clip", it["desc"], "svg",
                    f"box {[round(v,1) for v in it['box']]} outside svg "
                    f"{[round(v,1) for v in it['svgBox']]}")
        if it["scroll"]:
            sw, cw, sh, ch = it["scroll"]
            ox, oy = it["overflow"]
            if ox not in ("auto", "scroll") and sw > cw + 1:
                add("clip", it["desc"], "scrollWidth",
                    f"scrollWidth {sw} > clientWidth {cw} (overflow-x {ox})")
            if oy not in ("auto", "scroll") and sh > ch + 1:
                add("clip", it["desc"], "scrollHeight",
                    f"scrollHeight {sh} > clientHeight {ch} (overflow-y {oy})")

    # Overlaps + sibling spacing.
    for x in range(len(items)):
        for y in range(x + 1, len(items)):
            a, b = items[x], items[y]
            if a["i"] in b["ancestors"] or b["i"] in a["ancestors"]:
                continue  # declared containment: parent-child
            # Overlay vs background is declared; inside-overlay counts.
            if (a["overlay"] is None) != (b["overlay"] is None):
                continue
            if a["overlay"] and b["overlay"] and a["overlay"] != b["overlay"]:
                continue
            al, at, ar, ab = a["box"]
            bl, bt, br, bb = b["box"]
            ox = min(ar, br) - max(al, bl)
            oy = min(ab, bb) - max(at, bt)
            if ox > 0.5 and oy > 0.5:
                add("overlap", a["desc"], b["desc"],
                    f"intersect {ox:.1f}x{oy:.1f}px")
                continue
            if a["parentKey"] and a["parentKey"] == b["parentKey"]:
                # Adjacent siblings: projections overlap on one axis,
                # gap on the other axis must be >= MIN_CLEARANCE_PX.
                if oy > 0.5 and 0 <= max(al - br, bl - ar) < MIN_CLEARANCE_PX:
                    gap = max(al - br, bl - ar)
                    add("spacing", a["desc"], b["desc"],
                        f"sibling horizontal gap {gap:.1f}px < {MIN_CLEARANCE_PX}px")
                elif ox > 0.5 and 0 <= max(at - bb, bt - ab) < MIN_CLEARANCE_PX:
                    gap = max(at - bb, bt - ab)
                    add("spacing", a["desc"], b["desc"],
                        f"sibling vertical gap {gap:.1f}px < {MIN_CLEARANCE_PX}px")

    # M2 r5: SVG stroke-only shape centreline vs SVG text bbox.
    for shape in data.get("svgShapes", []):
        half = shape["halfStroke"] + 0.5
        for text in data.get("svgTexts", []):
            l, t, r, b = text["box"]
            hit = any(l - half <= px <= r + half and t - half <= py <= b + half
                      for px, py in shape["pts"])
            if not hit:
                continue
            # Declared occlusion: opaque filled shape drawn between
            # stroke and text covering >=95% of the text bbox.
            area = max(1e-9, (r - l) * (b - t))
            occluded = False
            for occ in data.get("occluders", []):
                if not (shape["order"] < occ["order"] < text["order"]):
                    continue
                ol, ot, orr, ob = occ["box"]
                cover = (max(0, min(r, orr) - max(l, ol))
                         * max(0, min(b, ob) - max(t, ot))) / area
                if cover >= 0.95:
                    occluded = True
                    break
            if not occluded:
                add("svg_path_text_collision", shape["desc"], text["desc"],
                    "stroke centreline intersects text bbox "
                    f"(half-stroke {shape['halfStroke']:.1f}px)")

    # M2 r5: scorecard scroll-clip + banner overlap.
    card = data.get("card")
    if card:
        sw, cw, sh, ch = card["scroll"]
        if sh > ch + 1 or sw > cw + 1:
            add("card_scroll_clip", "#scorecard", "scroll",
                f"scroll {sw}x{sh} > client {cw}x{ch}")
        if card.get("bannerBox"):
            cl, ct, cr, cb = card["box"]
            bl, bt, br, bb = card["bannerBox"]
            ox = min(cr, br) - max(cl, bl)
            oy = min(cb, bb) - max(ct, bt)
            if ox > 0.5 and oy > 0.5:
                add("card_scroll_clip", "#scorecard", "#banner",
                    f"overlaps banner {ox:.1f}x{oy:.1f}px")
    return violations


def serve(root: Path, port: int) -> http.server.ThreadingHTTPServer:
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a, **k):  # silence request logging
            pass
    handler = functools.partial(Handler, directory=str(root))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def set_speed_4x(page) -> None:
    for _ in range(3):
        if "4" in page.locator("#btn-speed").inner_text():
            return
        page.locator("#btn-speed").click()
        page.wait_for_timeout(120)


def run_states(page, base_url: str, width: int, height: int,
               collect) -> None:
    tag = f"{width}x{height}"
    for unit in UNITS:
        page.goto(base_url, wait_until="load", timeout=15000)
        page.locator("#unit-switcher button").nth(unit - 1).click()
        page.wait_for_selector('[data-calc-status="ready"]', timeout=10000)
        page.wait_for_timeout(400)
        collect(page, f"unit{unit}-idle-{tag}")
        page.locator("#btn-drawer").click()
        page.wait_for_timeout(300)
        collect(page, f"unit{unit}-drawer-{tag}")
        page.locator("#btn-drawer-close").click()
        page.wait_for_timeout(200)
        set_speed_4x(page)
        page.locator("#btn-start").click()
        page.wait_for_timeout(1600)  # ~6.4s sim at 4x
        collect(page, f"unit{unit}-midrun-{tag}")

    # Unit 1 near-trip + debrief scorecard.
    page.goto(base_url, wait_until="load", timeout=15000)
    page.locator("#unit-switcher button").nth(0).click()
    page.wait_for_selector('[data-calc-status="ready"]', timeout=10000)
    set_speed_4x(page)
    page.locator("#btn-start").click()
    page.wait_for_timeout(1200)
    slider = page.locator('input[type="range"]').first
    slider.focus()
    page.keyboard.press("End")  # overflow direction
    page.wait_for_timeout(2000)
    collect(page, f"unit1-neartrip-{tag}")
    for _ in range(40):
        if page.locator("#scorecard").is_visible():
            break
        page.wait_for_timeout(500)
    collect(page, f"unit1-debrief-{tag}")

    # Unit 4 near-trip (coolant shut -> runaway direction).
    page.goto(base_url, wait_until="load", timeout=15000)
    page.locator("#unit-switcher button").nth(3).click()
    page.wait_for_selector('[data-calc-status="ready"]', timeout=10000)
    set_speed_4x(page)
    page.locator("#btn-start").click()
    slider = page.locator('input[type="range"]').first
    slider.focus()
    page.keyboard.press("Home")
    page.wait_for_timeout(3000)
    collect(page, f"unit4-neartrip-{tag}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--port", type=int, default=8131)
    ap.add_argument("--root", type=Path, default=REPO_ROOT)
    ap.add_argument("--json", type=Path, default=None,
                    help="optional path to write full violation list")
    args = ap.parse_args()

    server = serve(args.root, args.port)
    base_url = f"http://127.0.0.1:{args.port}/index.html"
    all_violations: list[dict] = []
    states = 0

    def collect(page, state):
        nonlocal states
        states += 1
        data = page.evaluate(COLLECT_JS)
        found = analyse(state, data)
        counts = collections.Counter(v["kind"] for v in found)
        print(f"{state}: elements={len(data['items'])} "
              f"overlaps={counts['overlap']} clips={counts['clip']} "
              f"spacing={counts['spacing']} "
              f"svg_path_text_collisions={counts['svg_path_text_collision']} "
              f"card_scroll_clips={counts['card_scroll_clip']}")
        all_violations.extend(found)

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--no-sandbox"])
            for width, height in VIEWPORTS:
                context = browser.new_context(
                    viewport={"width": width, "height": height})
                page = context.new_page()
                run_states(page, base_url, width, height, collect)
                context.close()
            browser.close()
    finally:
        server.shutdown()

    totals = collections.Counter(v["kind"] for v in all_violations)
    print(f"\nGeometry gate: {states} states, "
          f"overlaps={totals['overlap']} clips={totals['clip']} "
          f"spacing={totals['spacing']} "
          f"svg_path_text_collisions={totals['svg_path_text_collision']} "
          f"card_scroll_clips={totals['card_scroll_clip']}")
    if all_violations:
        offenders = collections.Counter(
            (v["kind"], v["a"], v["b"]) for v in all_violations)
        print("Top offenders (kind, count, a, b, example detail/state):")
        examples = {}
        for v in all_violations:
            examples.setdefault((v["kind"], v["a"], v["b"]), v)
        for (kind, a, b), n in offenders.most_common(40):
            ex = examples[(kind, a, b)]
            print(f"  [{kind}] x{n} {a}  <>  {b}  "
                  f"({ex['detail']}; e.g. {ex['state']})")
    if args.json:
        args.json.write_text(json.dumps(
            {"states": states, "totals": dict(totals),
             "violations": all_violations}, indent=1))
    ok = not all_violations
    print("Geometry gate:", "PASS (0/0/0/0/0)" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
