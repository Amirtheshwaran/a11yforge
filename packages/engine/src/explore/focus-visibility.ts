import type { Page } from "playwright";
import type { ElementFacts } from "./page-tools.js";
import { areaOf, changedTiles, decodePng, isAround, tilesAround, withNeighbors, type Pixels } from "./pixels.js";

/** Whether focus was there, picture by picture. Never strictly in turns, or something that blinks could keep up. */
const QUICK = [true, false, true, true, false, false, true, false, false, true, true, false];
const PATIENT = QUICK.map((focused) => !focused);
const PATIENCE_MS = 100;

interface Shot {
  png: Buffer;
  pixels: Pixels | null;
}

const NONE: Set<string> = new Set();

type Area = NonNullable<ReturnType<typeof areaOf>>;
/** "elsewhere": something changes with focus, but not where the element is. */
type Answer = "yes" | "no" | "unclear" | "elsewhere";

function difference(a: Shot, b: Shot, area?: Area): Set<string> {
  if (a.png.equals(b.png)) return NONE;
  a.pixels ??= decodePng(a.png);
  b.pixels ??= decodePng(b.png);
  return changedTiles(a.pixels, b.pixels, area);
}

/** Runs inside the page: where an element is once it stands still. */
async function settledBox(id: number): Promise<ElementFacts["box"]> {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  let box = el === null ? null : tools.boxOf(el);
  for (let looks = 0; el !== null && looks < 25; looks += 1) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    const now = tools.boxOf(el);
    // It may not even have come into view yet.
    if (now?.x === box?.x && now?.y === box?.y && (now !== null || looks > 10)) return now;
    box = now;
  }
  return box;
}

/**
 * Whether someone who looks at the screen can see that this element, which has
 * focus now, has it.
 *
 * The screen is photographed with and without focus, more than once: at first
 * only around the element, and all of it when nothing shows there. A spot that
 * looks the same every time focus is there, and different every time it is not,
 * is a sign of focus, whatever its style: at the element, or around it like the
 * frame of a card. A slideshow or a ticker is not. When the element itself is
 * in something that keeps moving, the answer is "unclear". Also returns where
 * the element was when the pictures were taken. A brief look only covers what is
 * right around it.
 */
export async function focusShows(page: Page, { id, box }: Pick<ElementFacts, "id" | "box">, isBrief = false): Promise<{ answer: Answer; box: ElementFacts["box"] }> {
  let where = box;
  let near = NONE;
  let hasFocus = true;

  const watch = async (order: boolean[], patience: number, area?: Area): Promise<Answer> => {
    const latest = new Map<boolean, Shot>();
    let changed: Set<string> | null = null;
    const restless = new Set<string>();
    let answer: Answer = "yes";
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
      const shot: Shot = { png: await page.screenshot({ animations: "disabled", caret: "hide", scale: "css", timeout: 5000, ...(area === undefined ? {} : { clip: area }) }), pixels: null };
      const [same, other] = [latest.get(focused), latest.get(!focused)];
      if (same !== undefined) for (const tile of withNeighbors(difference(same, shot, area))) restless.add(tile);
      if (changed === null && other !== undefined) changed = difference(other, shot, area);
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
      // Something far away that blinks can keep up for a while, so that needs every picture.
      answer = close || isAround(signs, near) ? "yes" : calm ? "elsewhere" : "unclear";
      if (index >= 2 && close && calm) break;
    }
    return answer;
  };

  /** Most controls stand still and show focus right there, so a few small pictures are enough. */
  const glance = async (): Promise<Answer> => {
    near = where === null ? NONE : tilesAround(where);
    const area = areaOf(near, page.viewportSize() ?? { width: 0, height: 0 });
    return area === null ? "unclear" : watch(QUICK, 0, area);
  };
  let answer = await glance();
  if (answer !== "yes") {
    // It may have been on its way, as in a strip that scrolls.
    const now = await page.evaluate(settledBox, id);
    const hasMoved = now?.x !== where?.x || now?.y !== where?.y;
    where = now;
    if (hasMoved) answer = await glance();
  }
  // A sign that a script adds or removes late needs a slower look.
  if (answer !== "yes" && !isBrief) answer = await watch(PATIENT, PATIENCE_MS);
  if (!hasFocus) await page.evaluate((elementId) => (window.__a11yforge.byId(elementId) as HTMLElement | null)?.focus({ preventScroll: true }), id);
  return { answer, box: where };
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

/** Something that stays in place while the page scrolls, and that hides a control behind it. */
export interface Cover {
  selector: string;
  /** What to call it, such as 'the bar "Free delivery"'. */
  called: string;
  box: ElementFacts["box"];
  /** The edge of the screen to keep free for it, and how many pixels. Null when hardly any screen would be left. */
  room: { edge: "top" | "bottom"; size: number } | null;
}

/** Runs inside the page: what hides every part of a control. Only bars and boxes that stay in place count, and nothing see-through. */
export function findCover(id: number): Cover | null {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  const box = el === null ? null : tools.boxOf(el);
  if (el === null || box === null) return null;
  const parentOf = (node: Element): Element | null => node.parentElement ?? (node.getRootNode() as Partial<ShadowRoot>).host ?? null;
  /** What stays in place there, and the part of it that nothing shows through. */
  const coverAt = (x: number, y: number): { cover: Element; panel: Element } | null => {
    let cover: Element | null = null;
    let panel: Element | null = null;
    for (let node = tools.hitAt(x, y); node !== null && !tools.contains(node, el); node = parentOf(node)) {
      const { position, backgroundColor, opacity } = getComputedStyle(node);
      const { left, top, right, bottom } = node.getBoundingClientRect();
      if (!/^rgba\(| \/ /.test(backgroundColor) && x >= left && x <= right && y >= top && y <= bottom) panel = node;
      if (opacity !== "1") panel = null;
      if (position === "fixed" || position === "sticky") cover = node;
    }
    return cover === null || panel === null ? null : { cover, panel };
  };

  const [left, right] = [Math.max(box.x, 0), Math.min(box.x + box.width, window.innerWidth)];
  const [top, bottom] = [Math.max(box.y, 0), Math.min(box.y + box.height, window.innerHeight)];
  if (right - left < 1 || bottom - top < 1) return null;
  const covers = [0.5, 0.04, 0.27, 0.73, 0.96].flatMap((across) => [0.5, 0.1, 0.9].map((down) => coverAt(left + (right - left) * across, top + (bottom - top) * down)));
  const [middle] = covers;
  if (middle === undefined || middle === null || covers.includes(null)) return null;
  const { cover, panel } = middle;

  const { role, selector } = tools.describe(cover);
  const rect = panel.getBoundingClientRect();
  const inside = (wanted: string): Element[] => tools.queryAll(wanted).filter((node) => tools.contains(cover, node) && tools.isRendered(node));
  const kind = { header: "header", banner: "header", footer: "footer", contentinfo: "footer", navigation: "navigation", dialog: "dialog", alertdialog: "dialog" }[role]
    ?? (rect.top <= 0 && inside("nav, [role=navigation]").length > 0 ? "header" : rect.width >= window.innerWidth * 0.8 ? "bar" : "box");
  const name = tools.explicitNameOf(cover);
  // Its heading says best what people see there. A box may have a name for other purposes.
  const words = kind === "header" || kind === "footer" ? "" : kind !== "bar" && kind !== "box" ? name
    : [...inside("h1, h2, h3, h4, h5, h6, [role=heading]").map((node) => tools.textOf(node)), name, tools.textOf(cover), ...inside("*").map((node) => tools.textOf(node))].find((text) => text !== "") ?? "";
  const edge = rect.top > window.innerHeight - rect.bottom ? "bottom" : "top";
  const size = Math.ceil(edge === "bottom" ? window.innerHeight - rect.top : rect.bottom);
  return {
    selector, box: tools.boxOf(panel),
    called: `the ${kind}${words === "" ? "" : ` "${words.length <= 60 ? words : `${words.slice(0, 59).trimEnd()}…`}"`}`,
    room: size > window.innerHeight * 0.6 ? null : { edge, size },
  };
}
