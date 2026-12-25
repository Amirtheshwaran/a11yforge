import { z } from "zod";

/**
 * Phase 8 — universal exploration schemas.
 *
 * These shapes describe target-independent browser exploration: a reachable
 * web application is submitted by URL, discovered through real browser
 * semantics, probed with generic accessibility probes, and projected into
 * human-readable findings. No fixture, framework, or application knowledge
 * lives here — only accessibility standards and browser semantics.
 */

// ---------------------------------------------------------------------------
// WebTarget
// ---------------------------------------------------------------------------

export const ExplorationPolicySchema = z.object({
  /** Maximum number of same-origin pages to visit (bounded crawler). */
  maxPages: z.number().int().min(1).max(25).default(3),
  /** Total wall-clock budget for the whole exploration. */
  maxDurationMs: z.number().int().min(5_000).max(600_000).default(120_000),
  /** Maximum Tab steps per page in the keyboard traversal probe. */
  maxTabStepsPerPage: z.number().int().min(1).max(200).default(80),
  /** Maximum screenshots retained for the run. */
  maxScreenshots: z.number().int().min(0).max(60).default(30),
  /** Maximum per-navigation timeout. */
  navigationTimeoutMs: z.number().int().min(1_000).max(120_000).default(20_000),
});

export type ExplorationPolicy = z.infer<typeof ExplorationPolicySchema>;

export const WebTargetSchema = z.object({
  targetId: z.string().min(1),
  /** URL exactly as submitted by the user. */
  entryUrl: z.string().min(1),
  /** Normalized canonical form (lowercased host, resolved dot segments). */
  normalizedUrl: z.string().url(),
  origin: z.string().min(1),
  createdAt: z.string().min(1),
  policy: ExplorationPolicySchema,
});

export type WebTarget = z.infer<typeof WebTargetSchema>;

// ---------------------------------------------------------------------------
// Page surface (what a page offers to test)
// ---------------------------------------------------------------------------

export const PageSurfaceSchema = z.object({
  pageUrl: z.string().min(1),
  finalUrl: z.string().min(1),
  title: z.string().default(""),
  headings: z
    .array(z.object({ level: z.number().int(), name: z.string() }))
    .default([]),
  linkCount: z.number().int().min(0),
  buttonCount: z.number().int().min(0),
  dialogCount: z.number().int().min(0),
  tabCount: z.number().int().min(0),
  disclosureCount: z.number().int().min(0),
  keyboardOrderSize: z.number().int().min(0),
});

export type PageSurface = z.infer<typeof PageSurfaceSchema>;

// ---------------------------------------------------------------------------
// Probe results
// ---------------------------------------------------------------------------

export const ProbeStatusSchema = z.enum([
  "passed",
  "failed",
  "observed",
  "not-applicable",
  "not-tested",
  "inconclusive",
]);

export type ProbeStatus = z.infer<typeof ProbeStatusSchema>;

export const ActionStepSchema = z.object({
  seq: z.number().int().min(0),
  action: z.string().min(1),
  detail: z.string().default(""),
  pageUrl: z.string().min(1),
  timestamp: z.string().min(1),
});

export type ActionStep = z.infer<typeof ActionStepSchema>;

export const ProbeEvidenceSchema = z.object({
  kind: z.string().min(1),
  summary: z.string().min(1),
  data: z.record(z.string(), z.unknown()).default({}),
});

export type ProbeEvidence = z.infer<typeof ProbeEvidenceSchema>;

export const ProbeResultSchema = z.object({
  probeId: z.string().min(1),
  targetId: z.string().min(1),
  pageUrl: z.string().min(1),
  status: ProbeStatusSchema,
  /** Short human title, e.g. "Keyboard focus can leave this dialog". */
  title: z.string().min(1),
  /** One or two plain sentences describing what was found. */
  humanSummary: z.string().min(1),
  severity: z.enum(["critical", "serious", "moderate", "minor", "info"]).default("info"),
  evidence: z.array(ProbeEvidenceSchema).default([]),
  actionTrace: z.array(ActionStepSchema).default([]),
  screenshots: z.array(z.string()).default([]),
  standardReferences: z.array(z.string()).default([]),
  startedAt: z.string().min(1),
  completedAt: z.string().min(1),
});

export type ProbeResult = z.infer<typeof ProbeResultSchema>;

// ---------------------------------------------------------------------------
// Findings (human-facing projection of probe results)
// ---------------------------------------------------------------------------

export const FindingCategorySchema = z.enum([
  "confirmed-failure",
  "automated-finding",
  "observation",
  "not-tested",
]);

export type FindingCategory = z.infer<typeof FindingCategorySchema>;

/**
 * Real measured geometry for one affected element, captured by Playwright
 * during the run. Coordinates are viewport-relative CSS pixels measured at
 * the same scroll position as `screenshot`; the frontend scales them by
 * display/native size. Never guessed — absent when unmeasurable.
 */
export const ElementHighlightSchema = z.object({
  /** Screenshot artifact name this box aligns to. */
  screenshot: z.string().min(1),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  viewportWidth: z.number(),
  viewportHeight: z.number(),
  /** Human element label, e.g. `"Search" button` or `image`. */
  label: z.string().min(1),
  /** Element selector, for Developer details only. */
  selector: z.string().default(""),
});

export type ElementHighlight = z.infer<typeof ElementHighlightSchema>;

/** What the browser tells a screen reader about an element. Both are empty when it says nothing at all. */
export const AnnouncementSchema = z.object({ role: z.string(), name: z.string() });

export type Announcement = z.infer<typeof AnnouncementSchema>;

/** What is around an element on the page. It helps to find the element in the source code. */
export const SurroundingsSchema = z.object({
  /** The words in it. Null when they are many. */
  text: z.string().nullable(),
  /** The last words before it, and the first after it. */
  before: z.string(),
  after: z.string(),
  /** The opening tags of what it is in, nearest first. */
  inside: z.array(z.string()),
});

export type Surroundings = z.infer<typeof SurroundingsSchema>;

/** One change to the page, shown as it is now and as it should be. */
export const FixEditSchema = z.object({
  /** The element or style rule that changes. */
  selector: z.string(),
  before: z.string(),
  after: z.string(),
  /** Null for a change to the styles. */
  around: SurroundingsSchema.nullable().default(null),
  /** Words this change adds and where they came from. A guess needs a person to check it. */
  words: z.object({ text: z.string(), from: z.string(), guessed: z.boolean() }).nullable().default(null),
  /** What screen readers were told about the element before and after the change, when that differs. */
  heard: z.object({ before: AnnouncementSchema, after: AnnouncementSchema }).nullable().default(null),
});

export type FixEdit = z.infer<typeof FixEditSchema>;

/**
 * A change that was made to the live page in the browser, after which the check
 * that found the problem ran again. Nothing is changed on the real website.
 */
export const FixSchema = z.object({
  /** proven: every affected element now passes. partial: some do. */
  status: z.enum(["proven", "partial"]),
  /** What to change, in one plain sentence. */
  summary: z.string().min(1),
  edits: z.array(FixEditSchema).default([]),
  /** Styles or script to add, exactly as tested. Empty when the edits are all there is. */
  code: z.string().default(""),
  language: z.enum(["css", "js"]).default("css"),
  /** The page's own style rule that causes the problem, when there is one. */
  cause: z.string().default(""),
  fixed: z.number().int().min(1),
  total: z.number().int().min(1),
  /** What was run again after the change, and what happened. */
  proof: z.array(z.string()).min(1),
  /** Close-up captures, for changes people can see. */
  images: z.object({ before: z.string(), after: z.string() }).nullable().default(null),
});

export type Fix = z.infer<typeof FixSchema>;

export const ExplorationFindingSchema = z.object({
  findingId: z.string().min(1),
  category: FindingCategorySchema,
  title: z.string().min(1),
  /** "What happened" in plain language. */
  whatHappened: z.string().min(1),
  /** "Why this matters" in plain language. */
  whyItMatters: z.string().min(1),
  /** Deterministic reproduction steps in plain language. */
  howReproduced: z.array(z.string()).default([]),
  pageUrl: z.string().min(1),
  severity: z.enum(["critical", "serious", "moderate", "minor", "info"]).default("info"),
  probeId: z.string().min(1),
  screenshots: z.array(z.string()).default([]),
  standardReferences: z.array(z.string()).default([]),
  /** Measured element geometry; empty when nothing was measurable. */
  highlights: z.array(ElementHighlightSchema).default([]),
  /** What kind of problem this is: an axe rule id or a probe evidence kind. */
  problem: z.string().default(""),
  /** How many elements have it. */
  affected: z.number().int().min(0).default(0),
  /** WCAG success criteria it fails, for example "1.4.3". Empty for good-practice advice. */
  wcag: z.array(z.string()).default([]),
  /** What to do about it, in one plain sentence. */
  advice: z.string().default(""),
  /** A tested fix, or null when a person has to decide what to do. */
  fix: FixSchema.nullable().default(null),
});

export type ExplorationFinding = z.infer<typeof ExplorationFindingSchema>;

// ---------------------------------------------------------------------------
// Exploration run + events
// ---------------------------------------------------------------------------

export const ExplorationStageSchema = z.enum([
  "opening",
  "exploring",
  "scanning",
  "interacting",
  "fixing",
  "reviewing",
  "done",
]);

export type ExplorationStage = z.infer<typeof ExplorationStageSchema>;

export const ExplorationEventSchema = z.object({
  eventId: z.string().min(1),
  runId: z.string().min(1),
  sequence: z.number().int().min(0),
  timestamp: z.string().min(1),
  stage: ExplorationStageSchema,
  status: z.enum(["running", "passed", "failed", "skipped"]).default("running"),
  message: z.string().min(1),
  /** Which page this is about, counting from 1. 0 until the first page is opened. */
  page: z.number().int().min(0).default(0),
  /** One small action inside a check, such as a key press. */
  step: z.boolean().default(false),
  /** A picture that was just taken. It can be opened right away. */
  screenshot: z.string().nullable().default(null),
});

export type ExplorationEvent = z.infer<typeof ExplorationEventSchema>;

export const ExplorationLimitationSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  pageUrl: z.string().default(""),
});

export type ExplorationLimitation = z.infer<typeof ExplorationLimitationSchema>;

export const ExplorationRunSchema = z.object({
  runId: z.string().min(1),
  target: WebTargetSchema,
  state: z.enum(["RUNNING", "COMPLETED", "FAILED", "CANCELLED"]),
  stages: z.array(
    z.object({
      stage: ExplorationStageSchema,
      state: z.enum(["pending", "running", "passed", "failed", "skipped"]),
    }),
  ),
  pagesVisited: z.array(z.string()).default([]),
  surfaces: z.array(PageSurfaceSchema).default([]),
  probeResults: z.array(ProbeResultSchema).default([]),
  findings: z.array(ExplorationFindingSchema).default([]),
  limitations: z.array(ExplorationLimitationSchema).default([]),
  screenshots: z.array(z.string()).default([]),
  startedAt: z.string().min(1),
  finishedAt: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  /** Page-level captures survive scanner failures and retain their actual URL. */
  pageCaptures: z.array(z.object({
    pageUrl: z.string().url(),
    screenshot: z.string().min(1),
    title: z.string(),
  })).optional(),
  /** Elements that fail the automated rules on each page, before and after all of its fixes together. */
  pageFixes: z.array(z.object({
    pageUrl: z.string(),
    before: z.number().int().min(0),
    after: z.number().int().min(0),
  })).default([]),
});

export type ExplorationRun = z.infer<typeof ExplorationRunSchema>;

export const ExplorationSummarySchema = z.object({
  runId: z.string().min(1),
  entryUrl: z.string().min(1),
  state: z.enum(["RUNNING", "COMPLETED", "FAILED", "CANCELLED"]),
  confirmedFailures: z.number().int().min(0),
  automatedFindings: z.number().int().min(0),
  observations: z.number().int().min(0),
  notTested: z.number().int().min(0),
  pagesVisited: z.number().int().min(0),
  startedAt: z.string().min(1),
  finishedAt: z.string().nullable().default(null),
});

export type ExplorationSummary = z.infer<typeof ExplorationSummarySchema>;

/**
 * One saved home-page scan listed in the example gallery (`GET /examples`).
 * Written by `deploy/seed-examples.mjs` from real finished runs; the counts
 * match the run's results page.
 */
export const ExampleScanSchema = z.object({
  runId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  name: z.string().min(1).max(80),
  url: z.string().url(),
  scannedAt: z.string().min(1),
  /** Confirmed failures plus automated findings. */
  problems: z.number().int().min(0),
  /** Critical problems, shown as "need attention first". */
  attentionFirst: z.number().int().min(0),
});

export type ExampleScan = z.infer<typeof ExampleScanSchema>;

export const ExampleScanListSchema = z.object({
  generatedAt: z.string().nullable().default(null),
  examples: z.array(ExampleScanSchema).default([]),
});

export type ExampleScanList = z.infer<typeof ExampleScanListSchema>;

/** Project a finished run into its human-readable summary counts. */
export function summarizeExploration(run: ExplorationRun): ExplorationSummary {
  let confirmedFailures = 0;
  let automatedFindings = 0;
  let observations = 0;
  let notTested = 0;
  for (const finding of run.findings) {
    if (finding.category === "confirmed-failure") confirmedFailures += 1;
    else if (finding.category === "automated-finding") automatedFindings += 1;
    else if (finding.category === "observation") observations += 1;
    else notTested += 1;
  }
  return {
    runId: run.runId,
    entryUrl: run.target.entryUrl,
    state: run.state,
    confirmedFailures,
    automatedFindings,
    observations,
    notTested,
    pagesVisited: run.pagesVisited.length,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}

/** Allow-listed exploration artifact names (screenshots + json only). */
const EXPLORATION_ARTIFACT_PATTERN = /^(screenshot-[0-9]+\.png|fix-[0-9]+-(before|after)\.png|exploration\.json)$/;

export function isAllowedExplorationArtifactName(name: string): boolean {
  if (name === "" || name.length > 128) return false;
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return false;
  return EXPLORATION_ARTIFACT_PATTERN.test(name);
}
