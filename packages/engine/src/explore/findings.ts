import { wordsForBehavior, wordsForRule, type ElementHighlight, type ExplorationFinding, type FindingCategory, type Fix, type ProbeResult } from "@a11yforge/shared";
import type { MeasuredBox } from "./page-tools.js";

/**
 * Turns probe results into the findings people read. The wording comes from
 * fixed templates chosen by what was measured; no model is involved. Problems
 * that were seen to happen are "confirmed", problems reported by the automated
 * rules stay labelled as such, and anything untested is reported as untested.
 */

/** Success criteria each behavior check covers. Automated rules carry their own. */
export const PROBE_WCAG: Record<string, string[]> = {
  "keyboard-trap": ["2.1.2"],
  "focus-not-visible": ["2.4.7"],
  "focus-out-of-sight": ["2.4.7"],
  "focus-covered": ["2.4.11"],
  "unreachable-control": ["2.1.1"],
  "mouse-only-control": ["2.1.1"],
  "tabs-not-reachable": ["2.1.1"],
  "dialog-focus-escape": ["2.4.3"],
  "dialog-focus-lost": ["2.4.3"],
  "dialog-missing-name": ["4.1.2"],
  "tab-missing-name": ["4.1.2"],
  "expanded-state-wrong": ["4.1.2"],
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
    const { screenshot } = data;
    // "drawn" stands in for an element that is on no picture, such as a link in a hidden slide.
    const { box, boxLabel, selector } = (data["drawn"] ?? data) as Record<string, unknown>;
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
  const words = wordsForRule(ruleId, nodes.length) ?? { title: help, why: GENERIC_WHY, advice: "" };
  return {
    findingId: `${result.probeId}-${ruleId}-${index}`,
    category: "automated-finding",
    title: words.title,
    whatHappened:
      `An automated accessibility check (${ruleId}) failed on ${nodes.length} ${nodes.length === 1 ? "element" : "elements"}` +
      `${selectors[0] === "the page" ? "" : `, including ${selectors.slice(0, 3).join(", ")}`}.`,
    whyItMatters: words.why,
    howReproduced: [
      `Opened ${result.pageUrl} in a real browser.`,
      ...(typeof first["opening"] === "string" ? [first["opening"]] : []),
      `Ran the automated "${ruleId}" check ${first["opening"] === undefined ? "inside the page" : "in the dialog"}.`,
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
    advice: words.advice,
    fix: null,
  };
}

function projectSingle(result: ProbeResult, category: FindingCategory, index: number): ExplorationFinding {
  const kind = result.evidence[0]?.kind ?? "";
  const words = wordsForBehavior(kind) ?? { why: GENERIC_WHY, advice: "" };
  return {
    findingId: `${result.probeId}-${index}`,
    category,
    title: result.title.replace(/\.$/, ""),
    whatHappened: result.humanSummary,
    whyItMatters: words.why,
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
    advice: words.advice,
    fix: null,
  };
}

/** Kinds whose evidence is the way focus went, not a list of affected elements. */
const IS_PATH = new Set(["dialog-focus-escape", "keyboard-trap"]);

/** How many elements have this problem. */
export function affectedBy(result: ProbeResult): number {
  return IS_PATH.has(result.evidence[0]?.kind ?? "") ? 1 : result.evidence.length;
}

/** The same for a result of the automated rules, for each rule. */
export function affectedByRule(result: ProbeResult): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { kind, data } of result.evidence) if (kind === "axe-violation") counts.set(String(data["ruleId"]), (counts.get(String(data["ruleId"])) ?? 0) + 1);
  return counts;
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
      for (const rule of affectedByRule(result).keys()) findings.push({ ...projectAxeRule(result, rule, findings.length), fix: fixes.get(result)?.get(rule) ?? null });
    } else {
      const finding = projectSingle(result, category, findings.length);
      findings.push({ ...finding, fix: fixes.get(result)?.get(finding.problem) ?? null });
    }
  }
  return findings;
}
