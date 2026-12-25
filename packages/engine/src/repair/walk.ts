import { basename } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { nameOfStep, type RepairCheck, type Walk, type WalkStep } from "@a11yforge/shared";
import { loadAxe, type AxeWindow } from "../explore/probes/axe-probe.js";
import { installPageTools, type ElementFacts } from "../explore/page-tools.js";

/** Uses the practice shop in a real browser: opens its dialog and presses a key again and again, or runs the automated rules. */

export const OPENER = ".proceed-to-checkout";
export const DIALOG = "#checkout-modal";
const VIEWPORT = { width: 1280, height: 720 };
const PATIENCE_MS = 3000;
const TIME_LIMIT_MS = 30_000;

/** What stops the shop from being used, in words for everyone. */
export class UseError extends Error {}

export interface DialogWalk {
  walk: Walk;
  dialog: ElementFacts;
  /** The opening tag of what had focus at each step. Empty for the page itself. */
  tags: string[];
}

/** Code by a model can keep a page busy forever, so nothing here waits for it forever. */
async function inPage<T>(browser: Browser, use: (page: Page, context: BrowserContext) => Promise<T>): Promise<T> {
  // Twice as sharp, because people look at the pictures.
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  context.setDefaultTimeout(PATIENCE_MS);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      context.newPage().then((page) => use(page, context)),
      new Promise<never>((_done, fail) => { timer = setTimeout(() => fail(new UseError("The page stopped responding.")), TIME_LIMIT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

/** Runs inside the page: the dialog and what has focus. Null when the dialog cannot be seen. */
function readFocus(selector: string): { dialog: ElementFacts; focus: ElementFacts | null; inside: boolean } | null {
  const tools = window.__a11yforge;
  const dialog = document.querySelector(selector);
  if (dialog === null || !tools.isRendered(dialog)) return null;
  const el = tools.activeElement();
  return { dialog: tools.describe(dialog), focus: el === null ? null : tools.describe(el), inside: el !== null && tools.contains(dialog, el) };
}

const times = (count: number): string => (count === 1 ? "once" : `${count} times`);

export function walkDialog(browser: Browser, url: string, { key, presses, picture }: { key: string; presses: number; picture?: string }): Promise<DialogWalk> {
  return inPage(browser, async (page, context) => {
    await context.addInitScript(installPageTools);
    await page.goto(url);
    await page.click(OPENER).then(() => page.waitForSelector(DIALOG)).catch(() => { throw new UseError("The dialog did not open."); });
    // A script may move focus a moment later.
    await page.waitForTimeout(100);
    const stops: { step: WalkStep; id: number | null; tag: string }[] = [];
    let dialog: ElementFacts | null = null;
    for (let pressed = 0; pressed <= presses && stops.at(-1)?.step.inside !== false; pressed += 1) {
      if (pressed > 0) await page.keyboard.press(key).then(() => page.waitForTimeout(20));
      const now = await page.evaluate(readFocus, DIALOG);
      if (now === null) throw new UseError(pressed === 0 ? "The dialog did not stay open." : `The dialog closed after ${key} was pressed ${times(pressed)}.`);
      dialog ??= now.dialog;
      const { focus, inside } = now;
      stops.push({ step: { key: pressed === 0 ? null : key, selector: focus?.selector ?? "body", role: focus?.role ?? null, name: focus?.name ?? "", inside, box: null }, id: focus?.id ?? null, tag: focus?.html ?? "" });
    }
    if (dialog === null) throw new UseError("The dialog did not open.");
    // All at once and right before the picture, because a page can scroll while it is used.
    const boxes = await page.evaluate((ids) => ids.map((id) => {
      const el = id === null ? null : window.__a11yforge.byId(id);
      return el === null ? null : window.__a11yforge.boxOf(el);
    }), stops.map(({ id }) => id));
    if (picture !== undefined) await page.screenshot({ path: picture });
    const steps = stops.map(({ step }, index): WalkStep => {
      const box = boxes[index] ?? null;
      const isOnPicture = box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= VIEWPORT.width && box.y + box.height <= VIEWPORT.height;
      return { ...step, box: isOnPicture ? { x: box.x, y: box.y, width: box.width, height: box.height } : null };
    });
    return { walk: { dialog: DIALOG, steps, picture: picture === undefined ? null : { file: basename(picture), ...VIEWPORT } }, dialog, tags: stops.map(({ tag }) => tag) };
  });
}

/** Whether focus stayed in the dialog, and where it went. */
export function resultOf({ steps }: Walk): Pick<RepairCheck, "result" | "detail"> {
  const key = steps[1]?.key ?? "";
  const left = steps.findIndex(({ inside }) => !inside);
  const outside = steps[left];
  if (outside === undefined) return { result: "passed", detail: `${key} was pressed ${times(steps.length - 1)}, and focus stayed in the dialog.` };
  return { result: "failed", detail: `${left === 0 ? "When the dialog opened" : `After ${key} was pressed ${times(left)}`}, focus was on ${nameOfStep(outside)}, outside the dialog.` };
}

/** How many problems each automated rule finds on the page. */
export function countProblems(browser: Browser, url: string): Promise<Record<string, number>> {
  return inPage(browser, async (page) => {
    await page.goto(url);
    await page.waitForSelector(OPENER).catch(() => { throw new UseError("The page stayed empty."); });
    await loadAxe(page);
    const found = await page.evaluate(async () => (await (window as unknown as AxeWindow).axe.run(document, { resultTypes: ["violations"] })).violations.map(({ id, nodes }) => [id, nodes.length] as const));
    return Object.fromEntries(found.sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}
