import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { Page } from "playwright";
import type { AxeResults } from "axe-core";
import { wordsForRule, type ProbeResult } from "@a11yforge/shared";
import { normalizeAxeResults } from "../../scanner/normalize.js";
import { calledOf, openingOf, type DialogFacts, type DialogOpener } from "../dialogs.js";
import type { ElementFacts } from "../page-tools.js";
import { buildProbeResult, listOf, newTraceRecorder, plural, type AccessibilityProbe, type ProbeContext } from "./types.js";

/** Runs the local axe-core rules on every visited page, and in every dialog that opens. Findings are reported as the browser measured them. */

let axeSource: Promise<string> | null = null;

/**
 * Loads axe into the page and into embedded pages from the same site. It is
 * evaluated through the browser's own debugging channel, so a site's content
 * security policy cannot block it.
 */
export async function loadAxe(page: Page): Promise<void> {
  axeSource ??= readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const source = await axeSource;
  const { origin } = new URL(page.url());
  await page.evaluate(source);
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const sameSite = frame.url().startsWith(origin) || frame.url() === "about:srcdoc";
    if (sameSite) await frame.evaluate(source).catch(() => undefined);
  }
}

export type AxeWindow = {
  axe: { run: (context: unknown, options: Record<string, unknown>) => Promise<AxeResults> };
};

const SEVERITIES = ["minor", "moderate", "serious", "critical"] as const;

/** Runs inside the page: describes the elements axe reported, null where one is gone. */
function describeSelectors(selectors: string[]): (ElementFacts | null)[] {
  const tools = window.__a11yforge;
  return selectors.map((selector) => {
    const el = tools.find(selector);
    return el === null ? null : tools.describe(el);
  });
}

/** A rule that needs a person: how many elements it is about, and the text of the first ones. */
interface Undecided {
  rule: string;
  help: string;
  count: number;
  texts: string[];
}

/** Why axe leaves out single characters, icons and empty values. Nobody has to look at those. */
const NOT_WORTH_A_LOOK = ["shortTextContent", "nonBmp", "emptyValue"];

function wordsForUndecided({ rule, help, count, texts }: Undecided): string {
  const them = count === 1 ? "it" : "them";
  if (rule === "color-contrast") {
    const where = texts.length === 0 ? "" : `${texts.length < count ? ", for example" : ":"} ${listOf(texts.map((text) => `"${text}"`))}`;
    return `The contrast of ${count === 1 ? "a piece" : `${count} pieces`} of text could not be measured, because there is more than a plain color behind ${them}. Look at ${them} yourself${where}.`;
  }
  const title = wordsForRule(rule, count)?.title;
  if (title === undefined) return `The automated rules could not decide this, so look at it yourself: ${help}.`;
  // A page from another site inside this one. Not being able to look into it is all there is to say.
  if (rule === "frame-tested") return `${title}.`;
  return `Maybe ${title.charAt(0).toLowerCase()}${title.slice(1)}. The automated rules could not decide that, so look at ${them} yourself.`;
}

/** Runs inside the page: where the elements are now. */
function placesOf(selectors: string[]): (ElementFacts["box"])[] {
  const tools = window.__a11yforge;
  return selectors.map((selector) => {
    const el = tools.find(selector);
    return el === null ? null : tools.boxOf(el);
  });
}

type Box = ElementFacts["box"];

const isSamePlace = (a: Box, b: Box): boolean => a !== null && b !== null
  && [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height, a.scrollY - b.scrollY].every((difference) => Math.abs(difference) < 2);

/** Takes a picture, and says where the elements are on it. What moved in the meantime has no place. */
async function photograph(ctx: ProbeContext, selectors: string[]): Promise<{ name: string | null; facts: (ElementFacts | null)[] }> {
  const { page } = ctx;
  const facts = await page.evaluate(describeSelectors, selectors).catch(() => selectors.map(() => null));
  const name = await ctx.captureScreenshot();
  const after = await page.evaluate(placesOf, selectors).catch((): Box[] => []);
  return { name, facts: facts.map((fact, index) => (fact === null || isSamePlace(fact.box, after[index] ?? null) ? fact : { ...fact, box: null })) };
}

/** Runs inside the page: whether an element can be seen after everything around it was scrolled. */
function bringIntoView(id: number): boolean {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  if (el === null) return false;
  tools.bringIntoView(el);
  return tools.boxOf(el) !== null;
}

/** Extra captures for problems further down the page, so one probe cannot use up every screenshot. */
const MAX_SCROLLED_SHOTS = 4;

/** Checks the page, or only an open dialog on it. */
export async function checkRules(ctx: ProbeContext, within: { dialog: DialogFacts; opener: DialogOpener | null } | null = null): Promise<ProbeResult[]> {
  const startedAt = new Date().toISOString();
  const { page } = ctx;
  const trace = newTraceRecorder(ctx.pageUrl);
  const where = within !== null ? `in ${calledOf(within.dialog, "a dialog")}` : ctx.blocked ? "in the part of the page that they could check" : "on this page";
  const inDialog = within === null ? {} : { dialog: { selector: within.dialog.selector }, opener: within.opener, opening: openingOf(within.dialog, within.opener) };
  trace.record("axe-scan-started", "Running automated accessibility checks in the page.");
  await loadAxe(page);
  const { axeResults, undecided } = await page.evaluate(async ({ timeout, skipped, dialogId, unwanted }) => {
    const { find, isFalseAlarm, byId } = window.__a11yforge;
    const results = await (window as unknown as AxeWindow).axe.run(dialogId === null ? document : byId(dialogId) ?? document, { timeout, frameWaitTime: 5000 });
    type Rule = AxeResults["violations"][number];
    const elementOf = ({ target }: Rule["nodes"][number]): Element | null => find(target.flat().map(String).join(" >>> "));
    const real = (rule: Rule): Rule => ({ ...rule, nodes: rule.nodes.filter((node) => {
      const el = elementOf(node);
      return el === null || !isFalseAlarm(rule.id, el);
    }) });
    const open = results.incomplete.map(real).map(({ id, help, nodes }) => {
      const worthALook = nodes.filter(({ any }) => !any.some(({ data }) => skipped.includes((data as { messageKey?: string } | null)?.messageKey ?? "")));
      const texts = worthALook.map((node) => (elementOf(node)?.textContent ?? "").replace(/\s+/g, " ").trim()).filter((text) => text !== "");
      return { rule: id, help, count: worthALook.length, texts: [...new Set(texts)].slice(0, 3).map((text) => (text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text)) };
    });
    return {
      axeResults: { ...results, violations: results.violations.filter(({ id }) => !unwanted.includes(id)).map(real).filter(({ nodes }) => nodes.length > 0) },
      undecided: open.filter(({ count }) => count > 0),
    };
  }, {
    timeout: 30_000, skipped: NOT_WORTH_A_LOOK, dialogId: within?.dialog.id ?? null,
    // The check of dialogs reports a missing name itself when it opened the dialog.
    unwanted: within !== null && within.opener !== null ? ["aria-dialog-name"] : [],
  });
  for (const each of undecided) {
    const words = wordsForUndecided(each);
    ctx.limit(`undecided-${each.rule}`, within === null ? words : `In ${calledOf(within.dialog, "a dialog")}: ${words.charAt(0).toLowerCase()}${words.slice(1)}`);
  }
  trace.record("axe-scan-finished", `${axeResults.violations.length} rules reported a problem.`);
  const scan = normalizeAxeResults({
    axeResults, pageUrl: ctx.pageUrl, scanId: `${ctx.targetId}-axe`, startedAt, completedAt: new Date().toISOString(),
  });

  const selectors = [...new Set(scan.findings.map((finding) => finding.selector))];
  const { name: screenshot, facts } = await photograph(ctx, selectors);
  const screenshots = screenshot === null ? [] : [screenshot];
  if (scan.findings.length === 0) {
    return [buildProbeResult(ctx, {
      probeId: "page-axe-scan",
      status: "passed",
      title: `The automated rules found no problems ${where}.`,
      humanSummary: "No automated rule reported a problem. Rules like these catch common problems only, so this does not mean the page works for everyone.",
      actionTrace: trace.steps,
      screenshots,
      startedAt,
    })];
  }

  const factsOf = new Map(selectors.map((selector, index) => [selector, facts[index] ?? null]));
  const shotOf = new Map<string, string>();
  // What the first picture does not show cannot be pointed at there: scroll to
  // it, take another one, and measure everything on it again.
  const fits = (box: Box): boolean => box !== null && box.y >= 0 && box.x >= 0
    && box.y + box.height <= box.viewportHeight && box.x + box.width <= box.viewportWidth;
  let extra = 0;
  try {
    for (const selector of selectors.slice(0, 50)) {
      ctx.checkCancelled();
      const known = factsOf.get(selector) ?? null;
      if (known === null || fits(known.box) || shotOf.has(selector)) continue;
      if (extra >= MAX_SCROLLED_SHOTS) break;
      if (!await page.evaluate(bringIntoView, known.id)) continue;
      const { name, facts: measured } = await photograph(ctx, selectors);
      if (name === null) break;
      extra += 1;
      screenshots.push(name);
      for (const [index, other] of selectors.entries()) {
        const now = measured[index] ?? null;
        if (now === null || shotOf.has(other) || fits(factsOf.get(other)?.box ?? null) || !fits(now.box)) continue;
        factsOf.set(other, now);
        shotOf.set(other, name);
      }
    }
  } finally {
    await page.evaluate(() => window.__a11yforge.scrollBack());
  }

  const rules = new Set(scan.findings.map((finding) => finding.ruleId));
  const worst = Math.max(...scan.findings.map((finding) => SEVERITIES.indexOf(finding.impact ?? "minor")));
  return [buildProbeResult(ctx, {
    probeId: "page-axe-scan",
    status: "failed",
    title: `Automated checks found ${plural(scan.findings.length, "problem")} ${where}.`,
    humanSummary: `${plural(rules.size, "automated rule")} reported problems on ${plural(scan.findings.length, "element")}. Each is listed with the elements it affects.`,
    severity: SEVERITIES[Math.max(0, worst)] ?? "minor",
    evidence: scan.findings.map((finding) => {
      const element = factsOf.get(finding.selector) ?? null;
      return {
        kind: "axe-violation",
        summary: `${finding.help} — ${finding.selector || "page"}`,
        data: {
          ruleId: finding.ruleId, impact: finding.impact, tags: finding.tags, help: finding.help, helpUrl: finding.helpUrl,
          selector: finding.selector, html: element?.html ?? finding.html, around: element?.around ?? null, failureSummary: finding.failureSummary,
          box: element?.box ?? null, boxLabel: element?.label ?? "",
          screenshot: shotOf.get(finding.selector) ?? screenshot,
          ...inDialog,
        },
      };
    }),
    actionTrace: trace.steps,
    screenshots,
    startedAt,
  })];
}

export const axeProbe: AccessibilityProbe = {
  id: "page-axe-scan",
  name: "the automated rules",
  doing: "Checking the page against the automated accessibility rules.",
  pressesControls: false,
  applicable: () => true,
  execute: (ctx) => checkRules(ctx),
};
