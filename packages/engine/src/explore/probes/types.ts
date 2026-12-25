import type { Page } from "playwright";
import {
  ProbeResultSchema,
  type ActionStep,
  type PageSurface,
  type ProbeResult,
  type ProbeStatus,
} from "@a11yforge/shared";
import type { DialogFacts } from "../dialogs.js";
import type { ElementFacts } from "../page-tools.js";

/**
 * A probe checks one kind of behavior on the live page. It never guesses:
 * whether something exists, where focus goes and what changes on screen all
 * come from the real browser. No model is called anywhere in this layer.
 */

export interface ProbeContext {
  targetId: string;
  /** The tested page, or for probes that press things a practice tab on the same address. */
  page: Page;
  pageUrl: string;
  surface: PageSurface;
  maxTabSteps: number;
  /** Tells the visitor what just happened, with a saved picture when there is a new one. */
  say: (message: string, screenshot?: string | null) => void;
  /** Saves a screenshot of `page` and returns its file name, or null once the budget is used up. */
  captureScreenshot: () => Promise<string | null>;
  /** Writes down what could not be checked, for "What this cannot tell you". */
  limit: (code: string, message: string) => void;
  /** Replaces the practice tab with a fresh one, after a check changed too much. A first visit finds the site as someone who was never there. */
  freshPage: (firstVisit?: boolean) => Promise<Page>;
  /** The dialog that covered the page when it opened, and was closed. */
  arrival: DialogFacts | null;
  /** That dialog could not be closed, so much of the page is out of reach. */
  blocked: boolean;
  /** The dialog that is open on the page itself while its rules are checked. */
  openOnPage: string | null;
  /** Whether a dialog also opened in the tab where nothing is ever pressed. */
  opensByItself: (dialog: DialogFacts) => Promise<boolean>;
  /** Throws when the run was cancelled, so probes stop promptly. */
  checkCancelled: () => void;
  /** Milliseconds that the checks of this page still have. */
  timeLeft: () => number;
  outOfTime: () => boolean;
}

export interface AccessibilityProbe {
  id: string;
  /** What it is called when it could not finish, as in "This may be incomplete: the check of dialogs." */
  name: string;
  /** What the visitor is told while it runs. */
  doing: string;
  /** True when it presses controls, and so runs in a practice tab. */
  pressesControls: boolean;
  applicable: (surface: PageSurface) => boolean;
  execute: (ctx: ProbeContext) => Promise<ProbeResult[]>;
}

export function newTraceRecorder(pageUrl: string): {
  steps: ActionStep[];
  record: (action: string, detail?: string) => void;
} {
  const steps: ActionStep[] = [];
  return {
    steps,
    record: (action: string, detail = "") => {
      steps.push({ seq: steps.length, action, detail, pageUrl, timestamp: new Date().toISOString() });
    },
  };
}

export function buildProbeResult(
  ctx: Pick<ProbeContext, "targetId" | "pageUrl">,
  input: {
    probeId: string;
    status: ProbeStatus;
    title: string;
    humanSummary: string;
    severity?: ProbeResult["severity"];
    evidence?: ProbeResult["evidence"];
    actionTrace?: ActionStep[];
    screenshots?: string[];
    standardReferences?: string[];
    startedAt: string;
  },
): ProbeResult {
  return ProbeResultSchema.parse({
    severity: "info",
    evidence: [],
    actionTrace: [],
    screenshots: [],
    standardReferences: [],
    ...input,
    targetId: ctx.targetId,
    pageUrl: ctx.pageUrl,
    completedAt: new Date().toISOString(),
  });
}

/** Evidence about one element, with the screenshot its box was measured against. */
export function elementEvidence(
  kind: string,
  element: ElementFacts,
  summary: string,
  screenshot: string | null,
  extra: Record<string, unknown> = {},
): ProbeResult["evidence"][number] {
  const { selector, role, name, label, html, around, box } = element;
  return { kind, summary, data: { selector, role, name, boxLabel: label, html, around, box, screenshot, ...extra } };
}

/** "a", "a and b", "a, b and 3 more". Things that are called the same are named once. */
export function listOf(items: string[], shown = 3): string {
  const head = [...new Set(items)].slice(0, shown);
  const rest = items.filter((item) => !head.includes(item)).length;
  if (rest > 0) return `${head.join(", ")} and ${rest} more`;
  return head.length <= 1 ? head.join("") : `${head.slice(0, -1).join(", ")} and ${head.at(-1)}`;
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
