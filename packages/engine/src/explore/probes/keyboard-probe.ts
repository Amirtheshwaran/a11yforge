import type { Page } from "playwright";
import type { ProbeResult } from "@a11yforge/shared";
import { findHiding, focusShows } from "../focus-visibility.js";
import type { ElementFacts } from "../page-tools.js";
import {
  buildProbeResult,
  elementEvidence,
  listOf,
  newTraceRecorder,
  plural,
  type AccessibilityProbe,
  type ProbeContext,
} from "./types.js";

/**
 * Walks the page with the Tab key, as someone without a mouse would.
 *
 * Three failures are reported, and only when they were seen to happen: focus
 * that no ordinary key can move on (a trap), focus that changes nothing on
 * screen, and focus that goes to a slide or menu nobody can see. What the walk
 * could not reach within its limit is said, not guessed.
 */

export interface FocusStop extends ElementFacts {
  /** Tab presses this element may use up by itself: date fields, players and embedded pages have parts. */
  presses: number;
  /** A text field shows a blinking cursor, which counts as visible focus. */
  hasCursor: boolean;
  inModal: boolean;
  /** The browser draws an outline here that nothing covers, cuts off or makes see-through. */
  outlined: boolean;
}

/** Runs inside the page: what has keyboard focus right now. */
export function readFocus(): { leftPage: boolean; stop: FocusStop | null } {
  const tools = window.__a11yforge;
  const el = tools.activeElement();
  if (el === null) return { leftPage: !document.hasFocus(), stop: null };
  const type = el.localName === "input" ? (el as HTMLInputElement).type : "";
  const embedded = ["iframe", "object", "embed"].includes(el.localName);
  const player = ["video", "audio"].includes(el.localName);
  const closedComponent = el.localName.includes("-") && el.shadowRoot === null;
  const presses = embedded ? 40 : player || closedComponent ? 15 : /date|time|month|week/.test(type) ? 8 : 1;
  const style = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const middle = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  const transparent = /^rgba\(.*, 0\)$/.test(style.outlineColor);
  let isCutOff = false;
  for (let node = el.parentElement; node !== null && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const frame = node.getBoundingClientRect();
    isCutOff ||= rect.right <= frame.left || rect.left >= frame.right || rect.bottom <= frame.top || rect.top >= frame.bottom;
  }
  return {
    leftPage: false,
    stop: {
      ...tools.describe(el),
      presses,
      hasCursor: (el as HTMLElement).isContentEditable || el.localName === "textarea"
        || (el.localName === "input" && !["checkbox", "radio", "range", "color", "file", "button", "submit", "reset", "image"].includes(type)),
      inModal: tools.openDialogs().some((dialog) => tools.isModal(dialog) && tools.contains(dialog, el)),
      outlined: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 && !transparent
        && rect.width > 4 && rect.height > 4 && !isCutOff && el.checkVisibility({ opacityProperty: true }) && middle !== null && (tools.contains(el, middle) || middle.contains(el)),
    },
  };
}

/** Runs inside the page: focuses an element by its number. */
export function focusById(id: number): boolean {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  (el as HTMLElement | null)?.focus();
  return el !== null && tools.activeElement() === el;
}

const MAX_PIXEL_CHECKS = 40;
const MAX_FOCUS_SHOTS = 3;

/** Presses a key and waits as a person would, so a script that moves focus right afterwards has its say. */
async function pressKey(page: Page, key: string): Promise<ReturnType<typeof readFocus>> {
  await page.keyboard.press(key);
  await page.waitForTimeout(20);
  return page.evaluate(readFocus);
}

/** Tries the ways out that a keyboard user has. Returns the one that worked, or null for a real trap. */
async function findWayOut(page: Page, loop: FocusStop[]): Promise<string | null> {
  const inside = new Set(loop.map((stop) => stop.id));
  const last = loop.at(-1);
  if (last === undefined) return null;
  for (const [name, first, key] of [["Shift+Tab", null, "Shift+Tab"], ["Escape and then Tab", "Escape", "Tab"]] as const) {
    await page.evaluate(focusById, last.id);
    if (first !== null) await page.keyboard.press(first);
    for (let i = 0; i <= loop.length; i += 1) {
      const { stop } = await pressKey(page, key);
      if (stop === null || !inside.has(stop.id)) return name;
    }
  }
  return null;
}

/** Runs inside the page: focuses the first unvisited stop after the given ones. */
function focusNextAfter({ after, visited }: { after: number[]; visited: number[] }): boolean {
  const tools = window.__a11yforge;
  const stops = tools.tabStops();
  const from = Math.max(...after.map((id) => stops.findIndex((el) => tools.idOf(el) === id)));
  const next = stops.slice(from + 1).find((el) => !visited.includes(tools.idOf(el)));
  if (next === undefined) return false;
  // Step onto the element before it, so the next Tab press lands on it normally.
  (next as HTMLElement).focus();
  return tools.activeElement() === next;
}

export const keyboardProbe: AccessibilityProbe = {
  id: "keyboard-traversal",
  name: "the walk through the page with the Tab key",
  doing: "Pressing Tab through the page to see where keyboard focus goes.",
  pressesControls: false,
  applicable: (surface) => surface.keyboardOrderSize > 0,

  execute: async (ctx: ProbeContext) => {
    const startedAt = new Date().toISOString();
    const { page } = ctx;
    const trace = newTraceRecorder(ctx.pageUrl);
    const results: ProbeResult[] = [];
    const walk: FocusStop[] = [];
    const visitedAt = new Map<number, number>();
    const unseen: { stop: FocusStop; screenshot: string | null }[] = [];
    /** Controls that are out of sight, by the part of the page that hides them. */
    const hidden = new Map<number, { stops: FocusStop[]; frame: ElementFacts | null; screenshot: string | null }>();
    let shotAtScroll: { scrollY: number; name: string } | null = null;
    let focusShots = 0;
    let checkedForVisibility = 0;
    let pixelChecks = 0;
    let beyondChecks = 0;
    const moving: string[] = [];
    let presses = 0;
    let staying = 0;
    let nowhere = 0;
    let reachedEnd = false;

    const visit = async (stop: FocusStop): Promise<void> => {
      visitedAt.set(stop.id, walk.length);
      walk.push(stop);
      trace.record("tab-step", `Focus moved to ${stop.label}.`);
      ctx.say(`Pressed Tab: focus moved to ${stop.label}.`);
      if (stop.hasCursor || stop.presses > 1) return;
      if (stop.outlined) {
        checkedForVisibility += 1;
        return;
      }
      const hiding = await page.evaluate(findHiding, stop.id);
      const place = hiding === null ? undefined : hidden.get(hiding.frame?.id ?? hiding.part);
      if (place === undefined) {
        if (pixelChecks >= MAX_PIXEL_CHECKS) {
          beyondChecks += 1;
          return;
        }
        pixelChecks += 1;
        const shows = await focusShows(page, stop);
        if (shows === "unclear") {
          moving.push(stop.label);
          trace.record("focus-unclear", `The page keeps moving around ${stop.label}, so whether focus can be seen there was not judged.`);
          return;
        }
        if (shows === "yes") {
          checkedForVisibility += 1;
          return;
        }
      }
      checkedForVisibility += 1;
      const problem = hiding === null ? `Nothing on screen showed that ${stop.label} had focus.` : `Focus went to ${stop.label}, which is out of sight.`;
      ctx.say(problem);
      trace.record(hiding === null ? "focus-not-visible" : "focus-out-of-sight", problem);
      if (place !== undefined) {
        place.stops.push(stop);
        return;
      }
      if (hiding !== null) {
        // Show the part that hides the control, because the control itself is on no picture.
        const frame = hiding.frame === null ? null : await page.evaluate((frameId) => {
          const tools = window.__a11yforge;
          const el = tools.byId(frameId);
          el?.scrollIntoView({ block: "center" });
          return el === null ? null : tools.describe(el);
        }, hiding.frame.id);
        const screenshot = focusShots < MAX_FOCUS_SHOTS ? await ctx.captureScreenshot() : null;
        focusShots += 1;
        hidden.set(hiding.frame?.id ?? hiding.part, { stops: [stop], frame, screenshot });
        return;
      }
      const scrollY = stop.box?.scrollY ?? 0;
      if (shotAtScroll?.scrollY !== scrollY && focusShots < MAX_FOCUS_SHOTS) {
        const name = await ctx.captureScreenshot();
        focusShots += 1;
        shotAtScroll = name === null ? null : { scrollY, name };
      }
      unseen.push({ stop, screenshot: shotAtScroll?.scrollY === scrollY ? shotAtScroll.name : null });
    };

    /** Records a trap when no ordinary key leads out of `loop`. */
    const examineLoop = async (loop: FocusStop[]): Promise<void> => {
      const names = listOf(loop.map((stop) => stop.label));
      if (loop.some((stop) => stop.inModal)) {
        trace.record("kept-in-dialog", `Focus stayed inside the open dialog (${names}), as it should.`);
        return;
      }
      const ids = loop.map((stop) => stop.id);
      const outside = await page.evaluate((loopIds) => {
        const tools = window.__a11yforge;
        return tools.tabStops().filter((el) => !loopIds.includes(tools.idOf(el))).length;
      }, ids);
      if (outside === 0) {
        trace.record("whole-page-loop", "Focus went round the whole page and started again.");
        return;
      }
      const wayOut = await findWayOut(page, loop);
      if (wayOut !== null) {
        trace.record("loop-with-exit", `Tab alone did not leave ${names}, but ${wayOut} did.`);
        return;
      }
      ctx.say(`Focus could not leave ${names}.`);
      const screenshot = await ctx.captureScreenshot();
      const steps = newTraceRecorder(ctx.pageUrl);
      steps.record("walked", `Pressed Tab ${plural(presses, "time")}, up to ${loop[0]?.label ?? names}.`);
      steps.record("stuck", loop.length === 1 ? `Pressed Tab again: focus stayed on ${names}.` : `Pressed Tab again and again: focus only moved between ${names}.`);
      steps.record("no-way-out", "Tried Shift+Tab, and Escape followed by Tab: focus still did not leave.");
      trace.record("keyboard-trap", `Focus could not leave ${names}.`);
      results.push(buildProbeResult(ctx, {
        probeId: "keyboard-traversal",
        status: "failed",
        title: "Keyboard focus gets trapped.",
        humanSummary:
          `Once keyboard focus reached ${names}, neither Tab, Shift+Tab nor Escape could move it away. ` +
          `${plural(outside, "other control")} on the page cannot be reached from there without a mouse.`,
        severity: "critical",
        evidence: loop.map((stop) => elementEvidence("keyboard-trap", stop, `Focus could not leave ${stop.label}.`, screenshot)),
        actionTrace: steps.steps,
        screenshots: screenshot === null ? [] : [screenshot],
        standardReferences: ["https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap.html"],
        startedAt,
      }));
    };

    while (presses < ctx.maxTabSteps) {
      ctx.checkCancelled();
      if (ctx.outOfTime()) break;
      const { leftPage, stop } = await pressKey(page, "Tab");
      if (leftPage) {
        presses += 1;
        reachedEnd = true;
        trace.record("reached-end", "Focus moved past the last control and out of the page.");
        break;
      }
      if (stop === null) {
        presses += 1;
        nowhere += 1;
        trace.record("focus-nowhere", "Focus was on no control at all.");
        if (nowhere >= 2) break;
        continue;
      }
      const previous = walk.at(-1);
      if (stop.id === previous?.id) {
        staying += 1;
        if (staying < stop.presses) continue; // Moving between the parts of a date field or an embedded page.
      } else {
        staying = 0;
        presses += 1;
      }
      const seenAt = visitedAt.get(stop.id);
      if (seenAt === undefined) {
        await visit(stop);
        continue;
      }
      const loop = walk.slice(seenAt);
      if (stop.presses === 1) await examineLoop(loop);
      else trace.record("embedded-part-skipped", `Stayed in ${stop.label} for ${plural(staying, "press", "presses")}, so the walk continued after it.`);
      staying = 0;
      const moved = await page.evaluate(focusNextAfter, { after: loop.map((entry) => entry.id), visited: [...visitedAt.keys()] });
      await page.waitForTimeout(20);
      const next = moved ? (await page.evaluate(readFocus)).stop : null;
      if (next === null || visitedAt.has(next.id)) {
        reachedEnd = next === null;
        if (next !== null) trace.record("pulled-back", `Focus was pulled back to ${next.label}, so the rest of the page could not be walked.`);
        break;
      }
      await visit(next);
    }

    if (beyondChecks > 0) ctx.limit("focus-not-judged", `Whether keyboard focus can be seen was not checked on ${plural(beyondChecks, "more control")}, because there are so many of them.`);
    if (moving.length > 0) ctx.limit("focus-not-judged", `Whether keyboard focus can be seen could not be judged on ${plural(moving.length, "control")}, because the page keeps moving there: ${listOf(moving)}. Press Tab and look yourself.`);

    if (unseen.length > 0) {
      const names = listOf(unseen.map(({ stop }) => stop.label));
      const screenshots = [...new Set(unseen.flatMap(({ screenshot }) => (screenshot === null ? [] : [screenshot])))];
      const steps = newTraceRecorder(ctx.pageUrl);
      steps.record("walked", `Pressed Tab ${plural(presses, "time")} and compared the screen with and without focus on each control.`);
      for (const { stop } of unseen.slice(0, 8)) steps.record("focus-not-visible", `With focus on ${stop.label}, the screen looked exactly the same as without it.`);
      results.push(buildProbeResult(ctx, {
        probeId: "keyboard-traversal",
        status: "failed",
        title: "Keyboard focus cannot be seen.",
        humanSummary:
          `When Tab moved to ${names}, nothing on the screen changed. ` +
          `Someone using a keyboard cannot tell where they are${unseen.length > 1 ? ` on ${unseen.length} of the ${checkedForVisibility} controls checked` : ""}.`,
        severity: "serious",
        evidence: unseen.map(({ stop, screenshot }) =>
          elementEvidence("focus-not-visible", stop, `Focus on ${stop.label} changed nothing on screen.`, screenshot)),
        actionTrace: steps.steps,
        screenshots,
        standardReferences: ["https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html"],
        startedAt,
      }));
    }

    if (hidden.size > 0) {
      const places = [...hidden.values()];
      const stops = places.flatMap((place) => place.stops);
      const steps = newTraceRecorder(ctx.pageUrl);
      steps.record("walked", `Pressed Tab ${plural(presses, "time")} and looked for each control on the screen.`);
      for (const stop of stops.slice(0, 8)) steps.record("focus-out-of-sight", `Focus went to ${stop.label}, which was nowhere to be seen.`);
      results.push(buildProbeResult(ctx, {
        probeId: "keyboard-traversal",
        status: "failed",
        title: "Keyboard focus goes to things that are out of sight.",
        humanSummary:
          `Tab moved to ${listOf(stops.map((stop) => stop.label))}, in a part of the page that is not on show. ` +
          `Someone using a keyboard has to press Tab ${plural(stops.length, "time")} there without seeing where they are.`,
        severity: "serious",
        evidence: places.flatMap(({ stops: here, frame, screenshot }) => here.map((stop, index) =>
          elementEvidence("focus-out-of-sight", { ...stop, box: null }, `Focus on ${stop.label} was out of sight.`, screenshot, {
            drawn: index > 0 || frame === null ? null : { box: frame.box, boxLabel: `Hides ${listOf(here.map((other) => other.label))}`, selector: frame.selector },
          }))),
        actionTrace: steps.steps,
        screenshots: places.flatMap(({ screenshot }) => (screenshot === null ? [] : [screenshot])),
        standardReferences: ["https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html"],
        startedAt,
      }));
    }

    const total = Math.max(ctx.surface.keyboardOrderSize, walk.length);
    const reached = reachedEnd
      ? `reached the end of the page after ${plural(walk.length, "control")}`
      : `reached ${walk.length} of about ${plural(total, "control")}`;
    results.push(buildProbeResult(ctx, {
      probeId: "keyboard-traversal",
      status: walk.length === 0 ? "inconclusive" : "passed",
      title: `Pressed Tab through the page and ${reached}.`,
      humanSummary:
        `Pressed Tab ${plural(presses, "time")} and ${reached}. ` +
        (results.length === 0
          ? `Focus could always move on, and it was visible on the ${plural(checkedForVisibility, "control")} where that was checked.`
          : "The problems this found are listed separately."),
      actionTrace: trace.steps,
      startedAt,
    }));
    return results;
  },
};
