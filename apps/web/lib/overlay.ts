import type { ElementHighlight } from "@a11yforge/shared";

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

/**
 * Where a box is on the page in the 3D view, which is `plane.width` wide, has its
 * middle at 0 and grows upwards. The rect starts at its lower left corner.
 */
export function highlightToPlane(box: Pick<ElementHighlight, "x" | "y" | "width" | "height" | "viewportWidth" | "viewportHeight">, plane: { width: number; height: number }): { center: { x: number; y: number }; rect: { x: number; y: number; width: number; height: number } } {
  const { left, top, width: percentWidth, height: percentHeight } = toPercentBox(box);
  const [width, height] = [percentWidth / 100 * plane.width, percentHeight / 100 * plane.height];
  const [x, y] = [(left / 100 - 0.5) * plane.width, (0.5 - top / 100) * plane.height - height];
  return { center: { x: x + width / 2, y: y + height / 2 }, rect: { x, y, width, height } };
}
