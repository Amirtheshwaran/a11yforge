import type { ElementHighlight, ExplorationFinding, ExplorationRun } from "@a11yforge/shared";

/** Only captures registered to a selected finding or its page belong in source inspection. */
export function sourceEvidenceOf(run: ExplorationRun | null, findingId: string): {
  finding: ExplorationFinding | null; screenshot: string | null; highlight: ElementHighlight | null;
} {
  const finding = run?.findings.find((item) => item.findingId === findingId) ?? null;
  if (run === null || finding === null) return { finding: null, screenshot: null, highlight: null };
  const known = new Set(run.screenshots);
  const measured = finding.highlights.find((box) => known.has(box.screenshot) && isDrawableHighlight(box)) ?? null;
  const screenshot = measured?.screenshot ?? finding.screenshots.find((name) => known.has(name))
    ?? run.pageCaptures?.find((capture) => capture.pageUrl === finding.pageUrl && known.has(capture.screenshot))?.screenshot ?? null;
  return { finding, screenshot, highlight: measured };
}

/**
 * Overlay geometry helpers (single owner for highlight positioning).
 *
 * Highlight boxes are viewport-relative CSS pixels measured against a
 * screenshot of known viewport size. The overlay renders with PERCENTAGE
 * coordinates, so boxes stay aligned at any display size:
 *   percent = box / native * 100
 * No fixed CSS pixels from the capture are ever used for positioning.
 */

export interface PercentBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Convert a measured box to overlay percentages of the native shot. */
export function toPercentBox(
  box: Pick<ElementHighlight, "x" | "y" | "width" | "height" | "viewportWidth" | "viewportHeight">,
): PercentBox {
  const width = box.viewportWidth > 0 ? (box.width / box.viewportWidth) * 100 : 0;
  const height = box.viewportHeight > 0 ? (box.height / box.viewportHeight) * 100 : 0;
  return {
    left: box.viewportWidth > 0 ? (box.x / box.viewportWidth) * 100 : 0,
    top: box.viewportHeight > 0 ? (box.y / box.viewportHeight) * 100 : 0,
    width,
    height,
  };
}

/**
 * Whether a highlight is worth drawing. Rejects degenerate boxes
 * (tracking pixels), boxes fully outside the captured viewport, and
 * page-level boxes that would outline the entire screenshot.
 */
export function isDrawableHighlight(
  highlight: Pick<ElementHighlight, "x" | "y" | "width" | "height" | "viewportWidth" | "viewportHeight">,
): boolean {
  const { x, y, width, height, viewportWidth, viewportHeight } = highlight;
  if (viewportWidth <= 0 || viewportHeight <= 0) return false;
  if (width < 2 || height < 2) return false;
  const intersects =
    x + width > 0 && y + height > 0 && x < viewportWidth && y < viewportHeight;
  if (!intersects) return false;
  const coverage = (width * height) / (viewportWidth * viewportHeight);
  if (coverage >= 0.95) return false;
  return true;
}

/** Drawable subset of a finding's highlights (invalid boxes excluded). */
export function drawableHighlights(highlights: ElementHighlight[]): ElementHighlight[] {
  return highlights.filter(isDrawableHighlight);
}

/** The smallest box around all of these, which come from one picture. */
export function boundsOf<T extends Pick<ElementHighlight, "x" | "y" | "width" | "height">>(boxes: T[]): T | null {
  const [first] = boxes;
  if (first === undefined) return null;
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { ...first, x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

/**
 * Where to move a picture, in percent of its own size, and how far to enlarge it,
 * so that the marked places are in the middle and the frame stays filled.
 */
export function poseFor(boxes: Pick<ElementHighlight, "x" | "y" | "width" | "height" | "viewportWidth" | "viewportHeight">[], largest = 2.4): { x: number; y: number; scale: number } {
  const bounds = boundsOf(boxes);
  if (bounds === null) return { x: 0, y: 0, scale: 1 };
  const { left, top, width, height } = toPercentBox(bounds);
  const scale = Math.min(largest, Math.max(1, 50 / Math.max(width, height)));
  const room = (scale - 1) * 50;
  const toMiddle = (from: number, size: number): number => Math.round(Math.min(room, Math.max(-room, (50 - from - size / 2) * scale)) * 100) / 100 + 0;
  return { x: toMiddle(left, width), y: toMiddle(top, height), scale };
}

/** Clip-path cutout for dimming everything except the active box. */
export function dimCutoutClip(active: PercentBox): string {
  const x2 = active.left + active.width;
  const y2 = active.top + active.height;
  return (
    `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ` +
    `${active.left}% ${active.top}%, ${active.left}% ${y2}%, ${x2}% ${y2}%, ${x2}% ${active.top}%, ${active.left}% ${active.top}%)`
  );
}
