import type { Page } from "playwright";
import type { ElementFacts } from "./page-tools.js";
import { changedTiles, decodePng, tilesAround, withNeighbors, type Pixels } from "./pixels.js";

/** Whether focus was there, picture by picture. Never strictly in turns, or something that blinks could keep up. */
const QUICK = [true, false, true, true, false, false, true, false, false, true, true, false];
const PATIENT = QUICK.map((focused) => !focused);
const PATIENCE_MS = 100;

interface Shot {
  png: Buffer;
  pixels: Pixels | null;
}

const NONE: Set<string> = new Set();

function difference(a: Shot, b: Shot): Set<string> {
  if (a.png.equals(b.png)) return NONE;
  a.pixels ??= decodePng(a.png);
  b.pixels ??= decodePng(b.png);
  return changedTiles(a.pixels, b.pixels);
}

/**
 * Whether someone who looks at the screen can see that this element, which has
 * focus now, has it.
 *
 * The whole screen is photographed with and without focus, more than once. A
 * spot that looks the same every time focus is there, and different every time
 * it is not, is a sign of focus, whatever its style and wherever it is. A
 * slideshow or a ticker is not. When the element itself is in something that
 * keeps moving, the answer is "unclear".
 */
export async function focusShows(page: Page, { id, box }: Pick<ElementFacts, "id" | "box">): Promise<"yes" | "no" | "unclear"> {
  const near = box === null ? NONE : tilesAround(box);
  let hasFocus = true;

  const watch = async (order: boolean[], patience: number): Promise<"yes" | "no" | "unclear"> => {
    const latest = new Map<boolean, Shot>();
    let changed: Set<string> | null = null;
    const restless = new Set<string>();
    let answer: "yes" | "no" | "unclear" = "yes";
    for (const [index, focused] of order.entries()) {
      if (focused !== hasFocus) {
        await page.evaluate(({ elementId, on }) => {
          const tools = window.__a11yforge;
          if (on) (tools.byId(elementId) as HTMLElement | null)?.focus({ preventScroll: true });
          else (tools.activeElement() as HTMLElement | null)?.blur();
        }, { elementId: id, on: focused });
        hasFocus = focused;
      }
      if (patience > 0) await page.waitForTimeout(patience);
      const shot: Shot = { png: await page.screenshot({ animations: "disabled", caret: "hide", scale: "css", timeout: 5000 }), pixels: null };
      const [same, other] = [latest.get(focused), latest.get(!focused)];
      if (same !== undefined) for (const tile of withNeighbors(difference(same, shot))) restless.add(tile);
      if (changed === null && other !== undefined) changed = difference(other, shot);
      latest.set(focused, shot);
      if (changed === null) continue;

      const signs = [...changed].filter((tile) => !restless.has(tile));
      const calm = [...near].every((tile) => !restless.has(tile));
      if (signs.length === 0) {
        answer = calm ? "no" : "unclear";
        break;
      }
      const close = signs.some((tile) => near.has(tile));
      if (patience === 0 && index === 1 && !close) return "unclear"; // Not worth more pictures at this speed.
      if (index >= 2 && close && calm) break;
    }
    return answer;
  };

  // A sign that a script adds or removes late needs a second, slower look.
  const quick = await watch(QUICK, 0);
  const answer = quick === "yes" ? quick : await watch(PATIENT, PATIENCE_MS);
  if (!hasFocus) await page.evaluate((elementId) => (window.__a11yforge.byId(elementId) as HTMLElement | null)?.focus({ preventScroll: true }), id);
  return answer;
}

/** What keeps a focused control out of sight. */
export interface Hiding {
  /** The largest part around it that cannot be seen at all, such as a slide or a closed menu. */
  part: number;
  /** The element that cuts the part off. Null when the part lies outside the window, or is see-through. */
  frame: ElementFacts | null;
  isSeeThrough: boolean;
}

/**
 * Runs inside the page: whether a control with focus is in a slide or menu that
 * is not on show. Controls that are hidden for good reason are left out: the
 * real checkbox behind a drawn one, and a skip link.
 */
export async function findHiding(id: number): Promise<Hiding | null> {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  if (el === null || el.matches("input, select, textarea")) return null;
  const parentOf = (node: Element): Element | null => node.parentElement ?? (node.getRootNode() as Partial<ShadowRoot>).host ?? null;
  const holdsSeveral = (part: Element): boolean => tools.tabStops().filter((stop) => tools.contains(part, stop)).length > 1;

  let seeThrough: Element | null = null;
  for (let node: Element | null = el; node !== null; node = parentOf(node)) if (getComputedStyle(node).opacity === "0") seeThrough = node;
  if (seeThrough !== null) return holdsSeveral(seeThrough) ? { part: tools.idOf(seeThrough), frame: null, isSeeThrough: true } : null;

  // The browser knows best what is left of an element after everything around it has cut it off.
  const isShown = (part: Element): Promise<boolean> => new Promise((resolve) => {
    const watcher = new IntersectionObserver((entries) => {
      watcher.disconnect();
      resolve(entries.some(({ intersectionRatio }) => intersectionRatio > 0));
    });
    watcher.observe(part);
    setTimeout(() => resolve(true), 1000);
  });
  if ((await Promise.all([el, ...Array.from(el.children)].map(isShown))).includes(true)) return null;

  type Edges = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
  /** A link around a floated picture has no size of its own. */
  const edgesOf = (node: Element): Edges => [node, ...Array.from(node.querySelectorAll("*")).slice(0, 60)]
    .map((inner) => inner.getBoundingClientRect()).find(({ width, height }) => width > 0 && height > 0) ?? node.getBoundingClientRect();
  const largestOutside = (frame: Edges, limit: Element | null): Element | null => {
    const isOutside = (node: Element): boolean => {
      const { left, top, right, bottom } = edgesOf(node);
      return right <= frame.left + 1 || left >= frame.right - 1 || bottom <= frame.top + 1 || top >= frame.bottom - 1;
    };
    if (!isOutside(el)) return null;
    let part = el;
    for (let next = parentOf(part); next !== null && next !== limit && next !== document.body && isOutside(next); next = parentOf(next)) part = next;
    return part;
  };
  // Of all the parts that cut it off, the outermost is the one that decides.
  let hiding: Hiding | null = null;
  for (let node = parentOf(el); node !== null && node !== document.body && node !== document.documentElement; node = parentOf(node)) {
    const { overflowX, overflowY } = getComputedStyle(node);
    const frame = node.getBoundingClientRect();
    // A frame of a pixel or two is a way to hide text from sight, not a window onto slides.
    if ((overflowX === "visible" && overflowY === "visible") || frame.width < 5 || frame.height < 5) continue;
    const part = largestOutside(frame, node);
    if (part !== null) hiding = { part: tools.idOf(part), frame: tools.describe(node), isSeeThrough: false };
  }
  if (hiding !== null) return hiding;
  const part = largestOutside({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }, null);
  return part !== null && holdsSeveral(part) ? { part: tools.idOf(part), frame: null, isSeeThrough: false } : null;
}
