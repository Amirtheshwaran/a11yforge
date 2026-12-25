import type { ProbeResult } from "@a11yforge/shared";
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

interface Expandable extends ElementFacts, DisclosureCandidate {
  isLink: boolean;
}

/** Runs inside the page: controls that say they can expand. */
function listExpandables(): Expandable[] {
  const MAX_CANDIDATES = 10;
  const tools = window.__a11yforge;
  return tools.queryAll("[aria-expanded]").filter((el) => tools.isRendered(el) && !el.matches(":disabled")).slice(0, MAX_CANDIDATES).map((el) => {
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

interface State {
  expanded: string | null;
  /** Whether the controlled content is on screen; null when the page does not say what is controlled. */
  shown: boolean | null;
}

/** Runs inside the page: what the control says, and what can be seen. */
function readState(id: number): State {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  const controlled = document.getElementById(el?.getAttribute("aria-controls") ?? "");
  return {
    expanded: el?.getAttribute("aria-expanded") ?? null,
    shown: controlled === null ? null : tools.isRendered(controlled) && controlled.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  };
}

const PROBE_ID = "disclosure-popup";
const changed = (a: State, b: State): boolean => a.expanded !== b.expanded || a.shown !== b.shown;

export const disclosureProbe: AccessibilityProbe = {
  id: PROBE_ID,
  doing: "Opening menus and expandable sections with the keyboard.",
  pressesControls: true,
  applicable: (surface) => surface.disclosureCount > 0,

  execute: async (ctx: ProbeContext) => {
    const startedAt = new Date().toISOString();
    const trace = newTraceRecorder(ctx.pageUrl);
    const { page } = ctx;
    const mouseOnly: Expandable[] = [];
    const silent: { control: Expandable; says: string }[] = [];
    let tested = 0;
    let skipped = 0;

    const stateAfter = async (id: number, before: State): Promise<State> => {
      let now = before;
      for (let waited = 0; waited < 500; waited += 100) {
        await page.waitForTimeout(100);
        now = await page.evaluate(readState, id);
        if (changed(before, now)) break;
      }
      return now;
    };
    const focus = (id: number): Promise<boolean> => page.evaluate((elementId) => {
      const el = window.__a11yforge.byId(elementId) as HTMLElement | null;
      el?.focus();
      return el !== null && window.__a11yforge.activeElement() === el;
    }, id);

    for (const control of await page.evaluate(listExpandables)) {
      ctx.checkCancelled();
      if (ctx.outOfTime()) break;
      const verdict = safetyVerdict(control);
      if (!verdict.safe) {
        skipped += 1;
        trace.record("disclosure-skipped", `Did not press ${control.label} because ${verdict.reason}.`);
        continue;
      }
      const before = await page.evaluate(readState, control.id);
      const focused = await focus(control.id);
      let after = before;
      if (focused) {
        // Opening on focus counts too, and so does any of the usual keys.
        after = await page.evaluate(readState, control.id);
        for (const key of ["Enter", "Space", "ArrowDown"]) {
          if (changed(before, after)) break;
          await page.keyboard.press(key);
          after = await stateAfter(control.id, before);
        }
      }
      if (!changed(before, after) && !control.isLink && control.box !== null) {
        // The keyboard did nothing. See whether a mouse does.
        await page.evaluate((id) => window.__a11yforge.byId(id)?.scrollIntoView({ block: "center", behavior: "instant" }), control.id);
        const box = await page.evaluate((id) => {
          const el = window.__a11yforge.byId(id);
          return el === null ? null : window.__a11yforge.boxOf(el);
        }, control.id);
        if (box !== null) {
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          after = await stateAfter(control.id, before);
          if (changed(before, after)) {
            mouseOnly.push(control);
            trace.record("mouse-only", `${control.label} opened with a mouse click, but not with Enter, Space or the down arrow.`);
          }
        }
      }
      if (!changed(before, after)) {
        skipped += 1;
        trace.record("disclosure-unchanged", `${control.label} did not open with the keyboard or the mouse.`);
        continue;
      }
      tested += 1;
      if (before.shown !== null && after.shown !== before.shown && after.expanded === before.expanded) {
        silent.push({ control, says: after.expanded === "true" ? "expanded" : "collapsed" });
        trace.record("state-not-announced", `${control.label} ${after.shown === true ? "showed" : "hid"} its content but still said "${after.expanded === "true" ? "expanded" : "collapsed"}".`);
      } else {
        trace.record("disclosure-opened", `${control.label} opened and said so.`);
      }
      await page.keyboard.press("Escape");
      if (changed(before, await stateAfter(control.id, after)) && (await focus(control.id))) await page.keyboard.press("Enter");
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

    const left = skipped === 0 ? "" : ` ${plural(skipped, "more was", "more were")} left alone, because pressing ${skipped === 1 ? "it" : "them"} was not clearly safe or did nothing.`;
    return [buildProbeResult(ctx, {
      probeId: PROBE_ID,
      status: tested === 0 ? "not-tested" : "passed",
      title: tested === 0 ? "Menus and expandable sections could not be tested." : `Opened ${plural(tested, "menu or section", "menus and sections")} with the keyboard.`,
      humanSummary: tested === 0
        ? `The page has ${plural(skipped, "control")} that can expand, but none could be opened safely, so ${skipped === 1 ? "it was" : "they were"} left alone.`
        : `${tested === 1 ? "It" : "Each"} opened with the keyboard and told screen readers.${left}`,
      actionTrace: trace.steps,
      startedAt,
    })];
  },
};
