import type { Page } from "playwright";
import type { ProbeResult } from "@a11yforge/shared";
import { startAtTop } from "../dialogs.js";
import { findCover, findHiding, focusShows, type Cover } from "../focus-visibility.js";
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
 * Four failures are reported, and only when they were seen to happen: focus
 * that no ordinary key can move on (a trap), focus that changes nothing on
 * screen, focus that goes to a slide or menu nobody can see, and focus that
 * something else lies over. What the walk could not reach within its limit is
 * said, not guessed.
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

const MAX_FOCUS_SHOTS = 4;
/** Pages take the focus away now and then, but no walk may go on forever. */
const MAX_RETURNS = 5;
/** Enough to pass whatever sticks to the top of the screen a few times. */
const MAX_STEPS_BACK = 40;

/** Runs inside the page: whether a control is still where it was, so that a picture taken then fits. */
function isStillThere({ id, box }: Pick<ElementFacts, "id" | "box">): boolean {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  const now = el === null ? null : tools.boxOf(el);
  return now !== null && box !== null && now.x === box.x && now.y === box.y && now.scrollY === box.scrollY;
}

/** Runs inside the page: whether anything stays in place while the page scrolls. */
const hasBars = (): boolean => window.__a11yforge.queryAll("body *").some((el) => {
  const { position } = getComputedStyle(el);
  return (position === "fixed" || position === "sticky") && window.__a11yforge.isRendered(el);
});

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

/** Runs inside the page: focuses the first unvisited stop after the given ones. False when focus did not stay there, null when none is left. */
function focusNextAfter({ after, visited }: { after: number[]; visited: number[] }): boolean | null {
  const tools = window.__a11yforge;
  const stops = tools.tabStops();
  const from = Math.max(...after.map((id) => stops.findIndex((el) => tools.idOf(el) === id)));
  const next = stops.slice(from + 1).find((el) => !visited.includes(tools.idOf(el)));
  if (next === undefined) return null;
  // Step onto the element before it, so the next Tab press lands on it normally.
  (next as HTMLElement).focus();
  return tools.activeElement() === next;
}

interface Missed {
  count: number;
  labels: string[];
  /** One that comes right after a visited control, or first of all, and was not tried again yet. */
  next: { id: number; label: string; before: number | null } | null;
}

/** Runs inside the page: the controls that Tab should come to and that were not visited. */
function findMissed({ visited, tried }: { visited: number[]; tried: number[] }): Missed {
  const tools = window.__a11yforge;
  const groupOf = (el: Element | null): string | null => (el instanceof HTMLInputElement && el.type === "radio" && el.name !== "" ? el.name : null);
  const groups = new Set(visited.map((id) => groupOf(tools.byId(id))));
  const stops = tools.tabStops();
  const missed = stops.filter((el) => !visited.includes(tools.idOf(el)) && (groupOf(el) === null || !groups.has(groupOf(el))));
  const beforeOf = (el: Element): number | null => {
    const before = stops[stops.indexOf(el) - 1];
    return before === undefined ? null : tools.idOf(before);
  };
  const next = missed.find((el) => !tried.includes(tools.idOf(el)) && [null, ...visited].includes(beforeOf(el)));
  return {
    count: missed.length, labels: missed.slice(0, 20).map((el) => tools.describe(el).label),
    next: next === undefined ? null : { id: tools.idOf(next), label: tools.describe(next).label, before: beforeOf(next) },
  };
}

/** Runs inside the page: whether an open dialog keeps everything else out of reach. */
const isInDialog = (): boolean => window.__a11yforge.openDialogs().some((dialog) => window.__a11yforge.isModal(dialog));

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
    /** Controls that something else lies over. Those with `isWayBack` only when Shift+Tab moved to them. */
    const covered: { stop: FocusStop; cover: Cover; screenshot: string | null; isWayBack: boolean }[] = [];
    let lastShot: { of: FocusStop; name: string } | null = null;
    let focusShots = 0;
    let checkedForVisibility = 0;
    let notLookedAt = 0;
    let walkingSince = Date.now();
    let msOfLooks = 0;
    let longestLook = 500;
    const moving: string[] = [];
    const elsewhere: string[] = [];
    let presses = 0;
    let staying = 0;
    let nowhere = 0;
    let reachedEnd = false;
    let endedIn: "dialog" | null = null;
    let endedBecause = "there are too many for one check";

    /** Looks for signs of focus on the screen, unless the rest of the walk needs the time. Coming to the end of the page matters more. */
    const lookAt = async (stop: FocusStop): Promise<Awaited<ReturnType<typeof focusShows>> | null> => {
      const stepsLeft = Math.max(0, Math.min(ctx.maxTabSteps, ctx.surface.keyboardOrderSize) - walk.length) + MAX_STEPS_BACK;
      const msPerStep = walk.length < 5 ? 50 : (Date.now() - walkingSince - msOfLooks) / walk.length;
      if (ctx.timeLeft() < stepsLeft * msPerStep * 1.2 + longestLook) return null;
      const since = Date.now();
      const seen = await focusShows(page, stop);
      msOfLooks += Date.now() - since;
      longestLook = Math.max(longestLook, Date.now() - since);
      return seen;
    };

    /** A picture with this control on it. Controls in the same view share one. */
    const shoot = async (stop: FocusStop): Promise<string | null> => {
      if (lastShot !== null && (await page.evaluate(isStillThere, lastShot.of))) return lastShot.name;
      if (focusShots >= MAX_FOCUS_SHOTS) return null;
      focusShots += 1;
      const name = await ctx.captureScreenshot();
      lastShot = name === null ? null : { of: stop, name };
      return name;
    };

    /** Whether something lies over this control, so that nobody can see it. */
    const isCovered = async (stop: FocusStop, isWayBack: boolean): Promise<boolean> => {
      const cover = await page.evaluate(findCover, stop.id);
      if (cover === null) return false;
      if (!stop.hasCursor) {
        // Focus may still show at the edge, or the cover may be on its way out.
        const { answer, box } = await focusShows(page, stop, true);
        if (answer === "yes" || (await page.evaluate(findCover, stop.id)) === null) return false;
        stop.box = box;
      }
      const problem = `Focus went to ${stop.label}, but ${cover.called} lay over it.`;
      ctx.say(problem);
      trace.record("focus-covered", problem);
      covered.push({ stop, cover, screenshot: await shoot(stop), isWayBack });
      return true;
    };

    const visit = async (stop: FocusStop): Promise<void> => {
      visitedAt.set(stop.id, walk.length);
      walk.push(stop);
      trace.record("tab-step", `Focus moved to ${stop.label}.`);
      ctx.say(`Pressed Tab: focus moved to ${stop.label}.`);
      if (stop.presses > 1) return;
      if (stop.outlined || (await isCovered(stop, false))) {
        if (!stop.hasCursor) checkedForVisibility += 1;
        return;
      }
      if (stop.hasCursor) return;
      const hiding = await page.evaluate(findHiding, stop.id);
      const place = hiding === null ? undefined : hidden.get(hiding.frame?.id ?? hiding.part);
      if (place === undefined) {
        const seen = await lookAt(stop);
        if (seen === null) {
          notLookedAt += 1;
          return;
        }
        const { answer: shows, box } = seen;
        stop.box = box;
        if (shows === "unclear") {
          moving.push(stop.label);
          trace.record("focus-unclear", `The page keeps moving around ${stop.label}, so whether focus can be seen there was not judged.`);
          return;
        }
        if (shows === "elsewhere") {
          elsewhere.push(stop.label);
          trace.record("focus-unclear", `With focus on ${stop.label}, only something else on the page looked different.`);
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
      unseen.push({ stop, screenshot: await shoot(stop) });
    };

    /** On the way down, controls come up from below. Only on the way back do they end up behind a bar at the top. */
    const walkBack = async (last: FocusStop): Promise<void> => {
      ctx.say("Going back with Shift+Tab, to see whether anything gets in the way.");
      await page.evaluate(focusById, last.id);
      const passed = new Set([last.id]);
      let current = last;
      let stayed = 0;
      while (passed.size <= MAX_STEPS_BACK && !ctx.outOfTime()) {
        ctx.checkCancelled();
        const { stop } = await pressKey(page, "Shift+Tab");
        if (stop?.id === current.id && (stayed += 1) < stop.presses) continue;
        if (stop === null || passed.has(stop.id)) break;
        passed.add(stop.id);
        [current, stayed] = [stop, 0];
        if (!stop.outlined && stop.presses === 1 && !covered.some((known) => known.stop.id === stop.id)) await isCovered(stop, true);
      }
      trace.record("way-back", `Went back past ${plural(passed.size - 1, "control")} with Shift+Tab.`);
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

    const tried: number[] = [];
    /** How much of the walk was behind us when it last went back. Those controls are known, so meeting them again is no trap. */
    let known = 0;
    /** Goes back to where controls were passed over, in case a script had just moved the focus away. False when there is nothing left to try. */
    const goBack = async (): Promise<boolean> => {
      const { next } = await page.evaluate(findMissed, { visited: [...visitedAt.keys()], tried });
      if (next === null || tried.length >= MAX_RETURNS) return false;
      tried.push(next.id);
      if (next.before === null) await startAtTop(page);
      else await page.evaluate(focusById, next.before);
      known = walk.length;
      trace.record("went-back", `Focus had passed over ${next.label}, so the walk went on from the control before it.`);
      return true;
    };

    // The page may have put focus somewhere itself. What is above that counts too.
    if (!ctx.blocked) await startAtTop(page);
    walkingSince = Date.now();
    while (presses < ctx.maxTabSteps) {
      ctx.checkCancelled();
      if (ctx.outOfTime()) break;
      const { leftPage, stop } = await pressKey(page, "Tab");
      if (leftPage) {
        presses += 1;
        if (await page.evaluate(isInDialog)) endedIn = "dialog";
        else if (await goBack()) continue;
        else {
          reachedEnd = true;
          trace.record("reached-end", "Focus moved past the last control and out of the page.");
        }
        break;
      }
      if (stop === null) {
        presses += 1;
        nowhere += 1;
        trace.record("focus-nowhere", "Focus was on no control at all.");
        if (nowhere >= 2) {
          endedBecause = "focus disappeared after that";
          break;
        }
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
      if (seenAt < known) {
        if (await goBack()) continue;
        reachedEnd = true;
        break;
      }
      const loop = walk.slice(seenAt);
      if (stop.presses === 1) await examineLoop(loop);
      else trace.record("embedded-part-skipped", `Stayed in ${stop.label} for ${plural(staying, "press", "presses")}, so the walk continued after it.`);
      staying = 0;
      if (loop.some((entry) => entry.inModal)) {
        endedIn = "dialog"; // Only a script could reach what is behind it.
        break;
      }
      const moved = await page.evaluate(focusNextAfter, { after: loop.map((entry) => entry.id), visited: [...visitedAt.keys()] });
      if (moved === null) {
        reachedEnd = true;
        break;
      }
      await page.waitForTimeout(20);
      const { stop: next } = await page.evaluate(readFocus);
      if (next === null || visitedAt.has(next.id)) {
        endedBecause = next === null ? "focus disappeared after that" : `focus went back to ${next.label}`;
        trace.record("ended-early", `The walk ended here, because ${endedBecause}.`);
        break;
      }
      await visit(next);
    }

    const lastStop = walk.at(-1);
    if (lastStop !== undefined && endedIn === null && !ctx.blocked && !ctx.outOfTime() && (await page.evaluate(hasBars))) await walkBack(lastStop);

    const missed = await page.evaluate(findMissed, { visited: [...visitedAt.keys()], tried });
    const total = walk.length + missed.count;
    if (endedIn === "dialog") ctx.limit("walk-ended-early", "The walk with the Tab key ended in an open dialog, so what is behind it was not tried with the keyboard.");
    else if (missed.count === 0) reachedEnd = true;
    else if (reachedEnd) ctx.limit("walk-ended-early", `The walk with the Tab key did not come to ${plural(missed.count, "control")}: ${listOf(missed.labels)}. Try ${missed.count === 1 ? "it" : "them"} yourself.`);
    else if (!ctx.outOfTime()) ctx.limit("walk-ended-early", `The walk with the Tab key ended after ${walk.length} of about ${plural(total, "control")}, because ${endedBecause}. Try the others yourself.`);
    if (notLookedAt > 0) ctx.limit("focus-not-judged", `Whether keyboard focus can be seen was not checked on ${plural(notLookedAt, checkedForVisibility > 0 ? "more control" : "control")}, because there was not enough time.`);
    if (moving.length > 0) ctx.limit("focus-not-judged", `Whether keyboard focus can be seen could not be judged on ${plural(moving.length, "control")}, because the page keeps moving there: ${listOf(moving)}. Press Tab and look yourself.`);
    if (elsewhere.length > 0) ctx.limit("focus-not-judged", `Whether keyboard focus can be seen could not be judged on ${plural(elsewhere.length, "control")}, because only something else on the page changes with it: ${listOf(elsewhere)}. Press Tab and look yourself.`);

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

    if (covered.length > 0) {
      const names = listOf(covered.map(({ stop }) => stop.label));
      const inTheWay = listOf(covered.map(({ cover }) => cover.called));
      const key = covered.every(({ isWayBack }) => isWayBack) ? "Shift+Tab" : "Tab";
      const steps = newTraceRecorder(ctx.pageUrl);
      steps.record("walked", `Pressed Tab ${plural(presses, "time")}${covered.some(({ isWayBack }) => isWayBack) ? ", then went back with Shift+Tab," : ""} and looked for each control on the screen.`);
      for (const { stop, cover } of covered.slice(0, 8)) steps.record("focus-covered", `Focus went to ${stop.label}, but ${cover.called} lay over it.`);
      results.push(buildProbeResult(ctx, {
        probeId: "keyboard-traversal",
        status: "failed",
        title: "Keyboard focus goes behind something else.",
        humanSummary:
          `${key} moved to ${names}, but ${inTheWay} lay over ${covered.length === 1 ? "it" : "them"}. ` +
          "Someone using a keyboard cannot see where they are there.",
        severity: "serious",
        evidence: covered.map(({ stop, cover, screenshot, isWayBack }) =>
          elementEvidence("focus-covered", stop, `${cover.called[0]?.toUpperCase()}${cover.called.slice(1)} lay over ${stop.label}.`, screenshot, { cover, isWayBack })),
        actionTrace: steps.steps,
        screenshots: [...new Set(covered.flatMap(({ screenshot }) => (screenshot === null ? [] : [screenshot])))],
        standardReferences: ["https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html"],
        startedAt,
      }));
    }

    const reached = reachedEnd
      ? `reached the end of the page after ${plural(walk.length, "control")}`
      : `reached ${walk.length} of about ${plural(total, "control")}`;
    results.push(buildProbeResult(ctx, {
      probeId: "keyboard-traversal",
      status: reachedEnd && walk.length > 0 ? "passed" : "inconclusive",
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
