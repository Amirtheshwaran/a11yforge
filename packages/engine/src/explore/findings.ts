import type { ElementHighlight, ExplorationFinding, FindingCategory, Fix, ProbeResult } from "@a11yforge/shared";
import type { MeasuredBox } from "./page-tools.js";

/**
 * Turns probe results into the findings people read. The wording comes from
 * fixed templates chosen by what was measured; no model is involved. Problems
 * that were seen to happen are "confirmed", problems reported by the automated
 * rules stay labelled as such, and anything untested is reported as untested.
 */

/** Success criteria each behavior check covers. Automated rules carry their own. */
const PROBE_WCAG: Record<string, string[]> = {
  "keyboard-trap": ["2.1.2"],
  "focus-not-visible": ["2.4.7"],
  "unreachable-control": ["2.1.1"],
  "mouse-only-control": ["2.1.1"],
  "tabs-not-reachable": ["2.1.1"],
  "dialog-focus-escape": ["2.4.3"],
  "dialog-focus-lost": ["2.4.3"],
  "dialog-missing-name": ["4.1.2"],
  "tab-missing-name": ["4.1.2"],
  "expanded-state-wrong": ["4.1.2"],
};

const WHY_IT_MATTERS: Record<string, string> = {
  "keyboard-trap": "People who cannot use a mouse are stuck at this point. Their only way out is to reload or leave the page.",
  "focus-not-visible": "Keyboard focus is the mouse pointer of people who do not use a mouse. When it cannot be seen, they have to guess what Enter will press.",
  "unreachable-control": "For people who use a keyboard, a switch or voice control, a control that takes no focus does not exist.",
  "mouse-only-control": "People who cannot use a mouse can get to this control, but pressing it does nothing.",
  "tabs-not-reachable": "Content behind a tab that no key can reach is hidden from everyone who does not use a mouse.",
  "dialog-focus-escape": "Keyboard users can press things on a page they cannot see, and screen reader users lose track of what they were doing.",
  "dialog-focus-lost": "Losing your place after every dialog makes a page very slow to use with a keyboard or screen reader.",
  "dialog-missing-name": "Screen reader users are moved into the dialog without hearing what it is about.",
  "tab-missing-name": "Screen reader users cannot tell the tabs apart.",
  "expanded-state-wrong": "Screen reader users are told that nothing opened, so they do not go looking for the new content.",
  "axe-violation": "Automated checks flag patterns known to block real people: missing names, broken relationships and unreadable contrast.",
};
const GENERIC_WHY = "This pattern is known to stop some people from reading or operating the page.";

function impactSeverity(impact: unknown): ExplorationFinding["severity"] {
  return impact === "critical" || impact === "serious" || impact === "moderate" || impact === "minor" ? impact : "info";
}

/** "wcag143" in an axe tag means success criterion 1.4.3. */
export function criteriaOf(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return tags.flatMap((tag) => {
    const parts = typeof tag === "string" ? /^wcag(\d)(\d)(\d{1,2})$/.exec(tag) : null;
    return parts === null ? [] : [`${parts[1]}.${parts[2]}.${parts[3]}`];
  });
}

/** Render an action trace as plain-language reproduction steps. */
export function traceToSteps(pageUrl: string, result: ProbeResult): string[] {
  return [`Opened ${pageUrl} in a real browser.`, ...result.actionTrace.map((step) => step.detail || step.action)].slice(0, 20);
}

function isMeasuredBox(value: unknown): value is MeasuredBox {
  if (typeof value !== "object" || value === null) return false;
  const box = value as Record<string, unknown>;
  return ["x", "y", "width", "height", "viewportWidth", "viewportHeight"].every((key) => typeof box[key] === "number")
    && (box["width"] as number) > 0 && (box["height"] as number) > 0;
}

/** Boxes that can be drawn on a saved screenshot. A box without its screenshot is left out, never moved. */
function highlightsOf(result: ProbeResult, evidence: ProbeResult["evidence"]): ElementHighlight[] {
  return evidence.flatMap(({ data }) => {
    const { box, boxLabel, screenshot, selector } = data;
    if (!isMeasuredBox(box) || typeof boxLabel !== "string" || boxLabel === "") return [];
    const shot = screenshot === undefined ? result.screenshots[0] : screenshot;
    if (typeof shot !== "string" || !result.screenshots.includes(shot)) return [];
    const { x, y, width, height, viewportWidth, viewportHeight } = box;
    return [{ screenshot: shot, x, y, width, height, viewportWidth, viewportHeight, label: boxLabel, selector: typeof selector === "string" ? selector : "" }];
  });
}

function projectAxeRule(result: ProbeResult, ruleId: string, index: number): ExplorationFinding {
  const nodes = result.evidence.filter((entry) => entry.kind === "axe-violation" && entry.data["ruleId"] === ruleId);
  const first = nodes[0]?.data ?? {};
  const help = typeof first["help"] === "string" ? first["help"] : ruleId;
  const helpUrl = typeof first["helpUrl"] === "string" ? first["helpUrl"] : "";
  const selectors = nodes.map((entry) => (entry.data["selector"] as string) || "the page");
  return {
    findingId: `${result.probeId}-${ruleId}-${index}`,
    category: "automated-finding",
    title: help,
    whatHappened:
      `An automated accessibility check (${ruleId}) failed on ${nodes.length} ${nodes.length === 1 ? "element" : "elements"}` +
      `${selectors[0] === "the page" ? "" : `, including ${selectors.slice(0, 3).join(", ")}`}.`,
    whyItMatters: WHY_IT_MATTERS["axe-violation"] ?? GENERIC_WHY,
    howReproduced: [
      `Opened ${result.pageUrl} in a real browser.`,
      `Ran the automated "${ruleId}" check inside the page.`,
      ...selectors.slice(0, 5).map((selector) => `Flagged: ${selector}.`),
    ],
    pageUrl: result.pageUrl,
    severity: impactSeverity(first["impact"]),
    probeId: result.probeId,
    screenshots: result.screenshots,
    standardReferences: helpUrl === "" ? result.standardReferences : [helpUrl],
    highlights: highlightsOf(result, nodes),
    problem: ruleId,
    affected: nodes.length,
    wcag: criteriaOf(first["tags"]),
    fix: null,
  };
}

function projectSingle(result: ProbeResult, category: FindingCategory, index: number): ExplorationFinding {
  const kind = result.evidence[0]?.kind ?? "";
  return {
    findingId: `${result.probeId}-${index}`,
    category,
    title: result.title,
    whatHappened: result.humanSummary,
    whyItMatters: WHY_IT_MATTERS[kind] ?? GENERIC_WHY,
    howReproduced: traceToSteps(result.pageUrl, result),
    pageUrl: result.pageUrl,
    severity: result.severity,
    probeId: result.probeId,
    screenshots: result.screenshots,
    standardReferences: result.standardReferences,
    highlights: highlightsOf(result, result.evidence),
    problem: kind,
    affected: affectedBy(result),
    wcag: PROBE_WCAG[kind] ?? [],
    fix: null,
  };
}

/** Kinds whose evidence is the way focus went, not a list of affected elements. */
const IS_PATH = new Set(["dialog-focus-escape", "keyboard-trap"]);

/** How many elements have this problem. */
export function affectedBy(result: ProbeResult): number {
  return IS_PATH.has(result.evidence[0]?.kind ?? "") ? 1 : result.evidence.length;
}

const CATEGORY: Partial<Record<ProbeResult["status"], FindingCategory>> = {
  failed: "confirmed-failure",
  observed: "observation",
  "not-tested": "not-tested",
  inconclusive: "not-tested",
};

/** Fixes that were tried and worked, for each check result by kind of problem. */
export type FixesByResult = Map<ProbeResult, ReadonlyMap<string, Fix>>;

/** Project probe results into human-readable findings. Pure and total. */
export function projectFindings(results: ProbeResult[], fixes: FixesByResult = new Map()): ExplorationFinding[] {
  const findings: ExplorationFinding[] = [];
  for (const result of results) {
    const category = CATEGORY[result.status];
    if (category === undefined) continue;
    if (result.status === "failed" && result.probeId === "page-axe-scan") {
      const rules = new Set(result.evidence.filter((entry) => entry.kind === "axe-violation").map((entry) => entry.data["ruleId"] as string));
      for (const rule of rules) findings.push({ ...projectAxeRule(result, rule, findings.length), fix: fixes.get(result)?.get(rule) ?? null });
    } else {
      const finding = projectSingle(result, category, findings.length);
      findings.push({ ...finding, fix: fixes.get(result)?.get(finding.problem) ?? null });
    }
  }
  return findings;
}
