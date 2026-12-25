import type { Page } from "playwright";
import type { ProbeResult } from "@a11yforge/shared";
import type { ElementFacts } from "../page-tools.js";
import { buildProbeResult, elementEvidence, listOf, newTraceRecorder, plural, type AccessibilityProbe } from "./types.js";

/** Checks that every tab in a tab list has a name and can be reached with Tab or the arrow keys. */

export interface TabList {
  tabs: (ElementFacts & { selected: boolean; focusable: boolean })[];
}

/** Runs inside the page. */
export function listTabs(): TabList[] {
  const tools = window.__a11yforge;
  return tools.queryAll('[role="tablist"]').filter((list) => tools.isRendered(list)).map((list) => ({
    tabs: Array.from(list.querySelectorAll('[role="tab"]'))
      .filter((tab) => tools.isRendered(tab) && !tab.matches(":disabled") && tab.getAttribute("aria-disabled") !== "true")
      .map((tab) => ({
        ...tools.describe(tab),
        selected: tab.getAttribute("aria-selected") === "true",
        focusable: (tab as HTMLElement).tabIndex >= 0,
      })),
  }));
}

/** Tabs that neither the Tab key nor the arrow keys get to. */
export async function findUnreachableTabs(page: Page, { tabs }: TabList): Promise<ElementFacts[]> {
  const reached = new Set(tabs.filter((tab) => tab.focusable).map((tab) => tab.id));
  const start = tabs.find((tab) => tab.focusable && tab.selected) ?? tabs.find((tab) => tab.focusable);
  if (start !== undefined && reached.size < tabs.length) {
    for (const key of ["ArrowRight", "ArrowDown"]) {
      await page.evaluate((id) => (window.__a11yforge.byId(id) as HTMLElement | null)?.focus(), start.id);
      for (let i = 0; i < tabs.length; i += 1) {
        await page.keyboard.press(key);
        await page.waitForTimeout(30);
        const on = await page.evaluate(() => {
          const el = window.__a11yforge.activeElement();
          return el === null ? null : window.__a11yforge.idOf(el);
        });
        if (on !== null) reached.add(on);
      }
    }
  }
  return tabs.filter((tab) => !reached.has(tab.id));
}

const PROBE_ID = "tab-interface";
const MAX_LISTS = 4;
const GUIDE = "https://www.w3.org/WAI/ARIA/apg/patterns/tabs/";

export const tabsProbe: AccessibilityProbe = {
  id: PROBE_ID,
  name: "the check of tabs",
  doing: "Switching tabs with the arrow keys.",
  pressesControls: true,
  applicable: (surface) => surface.tabCount > 0,

  execute: async (ctx) => {
    const startedAt = new Date().toISOString();
    const { page } = ctx;
    const trace = newTraceRecorder(ctx.pageUrl);
    const lists = (await page.evaluate(listTabs)).filter((list) => list.tabs.length > 0);
    const unnamed = lists.flatMap((list) => list.tabs.filter((tab) => tab.name === ""));
    const unreachable: ElementFacts[] = [];
    let checked = 0;
    let looked = 0;

    for (const list of lists.slice(0, MAX_LISTS)) {
      ctx.checkCancelled();
      if (ctx.outOfTime()) break;
      looked += 1;
      checked += list.tabs.length;
      unreachable.push(...(await findUnreachableTabs(page, list)));
    }

    const left = lists.length - looked;
    if (left > 0) ctx.limit("not-pressed", `${plural(left, "more row of tabs was", "more rows of tabs were")} not checked.`);

    const results: ProbeResult[] = [];
    if (unnamed.length > 0) {
      const screenshot = await ctx.captureScreenshot();
      results.push(buildProbeResult(ctx, {
        probeId: PROBE_ID, status: "failed", title: "Some tabs have no name.",
        humanSummary: `${plural(unnamed.length, "tab")} on this page announce${unnamed.length === 1 ? "s" : ""} nothing useful to a screen reader, so people cannot tell the sections apart.`,
        severity: "serious",
        evidence: unnamed.map((tab) => elementEvidence("tab-missing-name", tab, "This tab has no name.", screenshot)),
        screenshots: screenshot === null ? [] : [screenshot], standardReferences: [GUIDE], startedAt,
      }));
    }
    if (unreachable.length > 0) {
      const screenshot = await ctx.captureScreenshot();
      const names = listOf(unreachable.map((tab) => tab.label));
      trace.record("tabs-tried", "Focused the selected tab, then pressed the right and down arrow keys once for every tab.");
      trace.record("tabs-stuck", `Focus never reached ${names}, and Tab skips ${unreachable.length === 1 ? "it" : "them"} too.`);
      results.push(buildProbeResult(ctx, {
        probeId: PROBE_ID, status: "failed", title: "Some tabs cannot be opened with a keyboard.",
        humanSummary: `Neither Tab nor the arrow keys reach ${names}. What is behind ${unreachable.length === 1 ? "that tab" : "those tabs"} is available only with a mouse.`,
        severity: "critical",
        evidence: unreachable.map((tab) => elementEvidence("tabs-not-reachable", tab, `No key reaches ${tab.label}.`, screenshot)),
        actionTrace: trace.steps, screenshots: screenshot === null ? [] : [screenshot], standardReferences: [GUIDE], startedAt,
      }));
    }
    if (results.length > 0) return results;
    return [buildProbeResult(ctx, {
      probeId: PROBE_ID, status: checked === 0 ? "not-applicable" : "passed",
      title: checked === 0 ? "No tab list was on screen." : `Reached all ${plural(checked, "tab")} with the keyboard.`,
      humanSummary: checked === 0 ? "The page contains tabs, but none were visible when tested." : "Every tab has a name and can be reached with Tab or the arrow keys.",
      startedAt,
    })];
  },
};
