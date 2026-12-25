import type { Page } from "playwright";
import type { ProbeResult } from "@a11yforge/shared";
import type { ElementFacts } from "../page-tools.js";
import { focusById } from "./keyboard-probe.js";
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
 * Opens menus and expandable sections (anything with `aria-expanded`) in a
 * practice tab, and checks two things that cannot be read from the markup: that
 * a keyboard opens them, and that screen readers are told when they open.
 */

export interface DisclosureCandidate {
  tag: string;
  inForm: boolean;
  explicitButtonType: boolean;
  isSubmitter: boolean;
  controlledExists: boolean;
  hasPopup: string | null;
}

/** Whether pressing a control can be shown to be safe from its markup alone. */
export function safetyVerdict(candidate: DisclosureCandidate): { safe: boolean; reason: string } {
  if (candidate.isSubmitter) return { safe: false, reason: "it can submit a form" };
  if (candidate.inForm && candidate.tag === "button" && !candidate.explicitButtonType) {
    return { safe: false, reason: "it is an untyped button inside a form" };
  }
  if (!candidate.controlledExists && candidate.hasPopup === null) {
    return { safe: false, reason: "nothing says what it opens" };
  }
  return { safe: true, reason: "" };
}

export interface Expandable extends ElementFacts, DisclosureCandidate {
  isLink: boolean;
}

/** Runs inside the page: controls that say they can expand. */
export function listExpandables(): Expandable[] {
  const tools = window.__a11yforge;
  return tools.queryAll("[aria-expanded]").filter((el) => tools.isRendered(el) && !el.matches(":disabled")).map((el) => {
    const type = el.getAttribute("type");
    const inForm = el.closest("form") !== null;
    const controls = el.getAttribute("aria-controls") ?? "";
    return {
      ...tools.describe(el),
      tag: el.localName,
      inForm,
      explicitButtonType: type !== null,
      isSubmitter: (el.localName === "button" && inForm && (type === null || type === "submit"))
        || (el.localName === "input" && ["submit", "image"].includes(type ?? "")),
      controlledExists: controls !== "" && document.getElementById(controls) !== null,
      hasPopup: el.getAttribute("aria-haspopup"),
      isLink: el.localName === "a" && el.hasAttribute("href"),
    };
  });
}

export interface ExpandState {
  expanded: string | null;
  /** Whether the controlled content is on screen; null when the page does not say what is controlled. */
  shown: boolean | null;
}

/** Runs inside the page: what the control says, and what can be seen. */
export function readExpandState(id: number): ExpandState {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  const controlled = document.getElementById(el?.getAttribute("aria-controls") ?? "");
  if (controlled === null) return { expanded: el?.getAttribute("aria-expanded") ?? null, shown: null };
  // A section folded to no height still holds content that is there, but cut off.
  const folded = controlled.getBoundingClientRect().height < 1 && getComputedStyle(controlled).overflowY !== "visible";
  return {
    expanded: el?.getAttribute("aria-expanded") ?? null,
    shown: !folded && tools.isRendered(controlled) && controlled.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  };
}

const PROBE_ID = "disclosure-popup";
const MAX_CONTROLS = 10;
const changed = (a: ExpandState, b: ExpandState): boolean => a.expanded !== b.expanded || a.shown !== b.shown;

async function stateAfter(page: Page, id: number, before: ExpandState): Promise<ExpandState> {
  let now = before;
  for (let waited = 0; waited < 500; waited += 100) {
    await page.waitForTimeout(100);
    now = await page.evaluate(readExpandState, id);
    if (changed(before, now)) break;
  }
  return now;
}

/** Presses a control with the usual keys, and with the mouse when those do nothing. */
export async function pressExpandable(page: Page, control: Expandable): Promise<{ before: ExpandState; after: ExpandState; with: "keyboard" | "mouse" | null }> {
  const before = await page.evaluate(readExpandState, control.id);
  if (await page.evaluate(focusById, control.id)) {
    // Opening on focus counts too, and so does any of the usual keys.
    let after = await page.evaluate(readExpandState, control.id);
    for (const key of ["Enter", "Space", "ArrowDown"]) {
      if (changed(before, after)) break;
      await page.keyboard.press(key);
      after = await stateAfter(page, control.id, before);
    }
    if (changed(before, after)) return { before, after, with: "keyboard" };
  }
  if (control.isLink || control.box === null) return { before, after: before, with: null };
  // The keyboard did nothing. See whether a mouse does.
  await page.evaluate((id) => window.__a11yforge.byId(id)?.scrollIntoView({ block: "center", behavior: "instant" }), control.id);
  const box = await page.evaluate((id) => {
    const el = window.__a11yforge.byId(id);
    return el === null ? null : window.__a11yforge.boxOf(el);
  }, control.id);
  if (box === null) return { before, after: before, with: null };
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const after = await stateAfter(page, control.id, before);
  return { before, after, with: changed(before, after) ? "mouse" : null };
}

export const disclosureProbe: AccessibilityProbe = {
  id: PROBE_ID,
  name: "the check of menus and expandable sections",
  doing: "Opening menus and expandable sections with the keyboard.",
  pressesControls: true,
  applicable: (surface) => surface.disclosureCount > 0,

  execute: async (ctx: ProbeContext) => {
    const startedAt = new Date().toISOString();
    const trace = newTraceRecorder(ctx.pageUrl);
    const { page } = ctx;
    const mouseOnly: Expandable[] = [];
    const silent: { control: Expandable; says: string }[] = [];
    const unclear: string[] = [];
    const inert: string[] = [];
    let tested = 0;
    let looked = 0;

    const controls = await page.evaluate(listExpandables);
    for (const control of controls.slice(0, MAX_CONTROLS)) {
      ctx.checkCancelled();
      if (ctx.outOfTime()) break;
      looked += 1;
      const verdict = safetyVerdict(control);
      if (!verdict.safe) {
        unclear.push(control.label);
        trace.record("disclosure-skipped", `Did not press ${control.label} because ${verdict.reason}.`);
        continue;
      }
      const { before, after, with: worked } = await pressExpandable(page, control);
      if (worked === null) {
        inert.push(control.label);
        trace.record("disclosure-unchanged", `${control.label} did not open with the keyboard or the mouse.`);
        continue;
      }
      if (worked === "mouse") {
        mouseOnly.push(control);
        trace.record("mouse-only", `${control.label} opened with a mouse click, but not with Enter, Space or the down arrow.`);
      }
      tested += 1;
      if (before.shown !== null && after.shown !== before.shown && after.expanded === before.expanded) {
        silent.push({ control, says: after.expanded === "true" ? "expanded" : "collapsed" });
        trace.record("state-not-announced", `${control.label} ${after.shown === true ? "showed" : "hid"} its content but still said "${after.expanded === "true" ? "expanded" : "collapsed"}".`);
      } else {
        trace.record("disclosure-opened", `${control.label} opened and said so.`);
      }
      await page.keyboard.press("Escape");
      if (changed(before, await stateAfter(page, control.id, after)) && (await page.evaluate(focusById, control.id))) await page.keyboard.press("Enter");
    }

    const left = controls.length - looked;
    if (left > 0) ctx.limit("not-pressed", `${plural(left, "more menu or section was", "more menus or sections were")} not opened.`);
    if (unclear.length > 0) {
      const [its, it, are] = unclear.length === 1 ? ["its", "it", "it is"] : ["their", "them", "they are"];
      ctx.limit("not-pressed", `${plural(unclear.length, "menu or section was", "menus or sections were")} left closed, because ${its} code does not say whether ${are} safe to press: ${listOf(unclear)}. Try ${it} yourself with the keyboard.`);
    }
    if (inert.length > 0) {
      const [were, it] = inert.length === 1 ? ["it was", "it"] : ["they were", "them"];
      ctx.limit("not-pressed", `${plural(inert.length, "menu or section", "menus or sections")} did not react when ${were} pressed, so nothing is known about ${it}: ${listOf(inert)}.`);
    }

    const results: ProbeResult[] = [];
    if (mouseOnly.length > 0) {
      const names = listOf(mouseOnly.map((control) => control.label));
      const screenshot = await ctx.captureScreenshot();
      const steps = newTraceRecorder(ctx.pageUrl);
      steps.record("keyboard", `Focused ${names} and pressed Enter, Space and the down arrow: nothing opened.`);
      steps.record("mouse", "Clicked the same control with a mouse: it opened.");
      results.push(buildProbeResult(ctx, {
        probeId: PROBE_ID, status: "failed", title: "A control works only with a mouse.",
        humanSummary: `${names} opens when clicked, but pressing Enter, Space or the down arrow does nothing. People who cannot use a mouse cannot get to what is inside.`,
        severity: "critical",
        evidence: mouseOnly.map((control) => elementEvidence("mouse-only-control", control, `${control.label} opens only with a mouse.`, screenshot)),
        actionTrace: steps.steps, screenshots: screenshot === null ? [] : [screenshot],
        standardReferences: ["https://www.w3.org/WAI/WCAG22/Understanding/keyboard.html"], startedAt,
      }));
    }
    if (silent.length > 0) {
      const names = listOf(silent.map(({ control }) => control.label));
      const screenshot = await ctx.captureScreenshot();
      const steps = newTraceRecorder(ctx.pageUrl);
      for (const { control, says } of silent.slice(0, 5)) steps.record("toggled", `Pressed ${control.label}: its content changed on screen, but the control still said "${says}".`);
      results.push(buildProbeResult(ctx, {
        probeId: PROBE_ID, status: "failed", title: "A control opens without telling screen readers.",
        humanSummary: `${names} shows or hides content, but keeps announcing "${silent[0]?.says ?? "collapsed"}". People using a screen reader are told that nothing happened.`,
        severity: "serious",
        evidence: silent.map(({ control }) => elementEvidence("expanded-state-wrong", control, `${control.label} does not update aria-expanded.`, screenshot)),
        actionTrace: steps.steps, screenshots: screenshot === null ? [] : [screenshot],
        standardReferences: ["https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html"], startedAt,
      }));
    }
    if (results.length > 0) return results;

    const skipped = unclear.length + inert.length;
    return [buildProbeResult(ctx, {
      probeId: PROBE_ID,
      status: tested === 0 ? "not-tested" : "passed",
      title: tested === 0 ? "Menus and expandable sections could not be tested." : `Opened ${plural(tested, "menu or section", "menus and sections")} with the keyboard.`,
      humanSummary: tested === 0
        ? `The page has ${plural(skipped, "control")} that can expand, but none could be opened safely, so ${skipped === 1 ? "it was" : "they were"} left alone.`
        : `${tested === 1 ? "It" : "Each"} opened with the keyboard and told screen readers.`,
      actionTrace: trace.steps,
      startedAt,
    })];
  },
};
