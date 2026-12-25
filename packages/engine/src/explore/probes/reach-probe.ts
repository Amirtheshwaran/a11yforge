import type { ElementFacts } from "../page-tools.js";
import { buildProbeResult, elementEvidence, listOf, newTraceRecorder, plural, type AccessibilityProbe } from "./types.js";

/**
 * Finds controls that Tab can never reach.
 *
 * Two shapes are certain enough to report: an element that says it is a control
 * but takes no focus, and an element with its own click handler in the markup.
 * Widgets that move focus with the arrow keys set tabindex="-1" on purpose and
 * are left alone.
 */

/** Runs inside the page. */
function listUnreachable(): ElementFacts[] {
  const tools = window.__a11yforge;
  const roles = ["button", "link", "checkbox", "switch", "slider", "combobox", "textbox", "searchbox", "spinbutton"];
  const interactive = "a[href], button, input, select, textarea, summary, label, [tabindex], [contenteditable]";
  return tools.queryAll(`[onclick], ${roles.map((role) => `[role="${role}"]`).join(", ")}`).filter((el) => {
    if (el.matches(interactive) || ["html", "body", "main"].includes(el.localName) || !tools.isRendered(el)) return false;
    if (el.getAttribute("aria-disabled") === "true" || el.closest('[aria-hidden="true"], [inert]') !== null) return false;
    // A clickable area around a real control only repeats that control.
    if (el.closest(interactive) !== null || el.querySelector(interactive) !== null) return false;
    return tools.nameOf(el) !== "";
  }).map((el) => tools.describe(el));
}

const PROBE_ID = "keyboard-reach";

export const reachProbe: AccessibilityProbe = {
  id: PROBE_ID,
  name: "the search for controls that Tab never reaches",
  doing: "Looking for controls that Tab never reaches.",
  pressesControls: false,
  applicable: () => true,

  execute: async (ctx) => {
    const startedAt = new Date().toISOString();
    const controls = await ctx.page.evaluate(listUnreachable);
    if (controls.length === 0) {
      return [buildProbeResult(ctx, {
        probeId: PROBE_ID, status: ctx.blocked ? "inconclusive" : "passed", title: "No control was found that Tab skips.",
        humanSummary: "Everything on the page that is marked as a control can take keyboard focus. Click handlers added by scripts cannot be seen from the page, so they are not covered.",
        startedAt,
      })];
    }
    const screenshot = await ctx.captureScreenshot();
    const names = listOf(controls.map((control) => control.label));
    const trace = newTraceRecorder(ctx.pageUrl);
    trace.record("reach-checked", "Looked for elements that act as controls but cannot take keyboard focus.");
    for (const control of controls.slice(0, 8)) trace.record("unreachable", `${control.label} (${control.html}) cannot take focus.`);
    return [buildProbeResult(ctx, {
      probeId: PROBE_ID,
      status: "failed",
      title: "Some controls cannot be reached with a keyboard.",
      humanSummary: `Tab skips ${names}. ${plural(controls.length, "control")} on this page can only be used with a mouse.`,
      severity: "critical",
      evidence: controls.map((control) => elementEvidence("unreachable-control", control, `Tab never reaches ${control.label}.`, screenshot)),
      actionTrace: trace.steps,
      screenshots: screenshot === null ? [] : [screenshot],
      standardReferences: ["https://www.w3.org/WAI/WCAG22/Understanding/keyboard.html"],
      startedAt,
    })];
  },
};
