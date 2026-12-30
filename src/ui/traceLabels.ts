/**
 * Pure live trace-label ordering (r6 Priority #0): labels are sorted
 * strictly by their trace's live screen y (top trace gets the top
 * label — a label can never read as belonging to another trace), then
 * separated by at least minSepPx, clamped inside [topPx, bottomPx].
 * No DOM, no canvas: unit-tested directly.
 */
export interface TraceLabelItem {
  id: string;
  /** Live screen y of the trace end the label belongs to, px. */
  y: number;
}

export interface PlacedTraceLabel extends TraceLabelItem {
  /** Label baseline y after ordering/separation, px. */
  labelY: number;
  /** True when separation displaced the label >4 px from its trace. */
  displaced: boolean;
}

export function sortTraceLabels(
  items: readonly TraceLabelItem[],
  topPx: number,
  bottomPx: number,
  minSepPx = 14,
): PlacedTraceLabel[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
  const placed: PlacedTraceLabel[] = sorted.map((it) => ({
    ...it,
    labelY: Math.min(bottomPx, Math.max(topPx, it.y)),
    displaced: false,
  }));
  // Forward pass: each label at least minSep below the one above.
  for (let i = 1; i < placed.length; i++) {
    placed[i].labelY = Math.max(placed[i].labelY, placed[i - 1].labelY + minSepPx);
  }
  // Backward pass: pull the stack up inside the bottom bound.
  if (placed.length && placed[placed.length - 1].labelY > bottomPx) {
    placed[placed.length - 1].labelY = bottomPx;
    for (let i = placed.length - 2; i >= 0; i--) {
      placed[i].labelY = Math.min(placed[i].labelY, placed[i + 1].labelY - minSepPx);
    }
    // Forward again from the top bound if the stack was pulled above it.
    placed[0].labelY = Math.max(placed[0].labelY, topPx);
    for (let i = 1; i < placed.length; i++) {
      placed[i].labelY = Math.max(placed[i].labelY, placed[i - 1].labelY + minSepPx);
    }
  }
  for (const p of placed) p.displaced = Math.abs(p.labelY - p.y) > 4;
  return placed;
}
