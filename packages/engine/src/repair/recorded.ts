import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ModelCall, RepairCheck, RepairRecord, RepairTry, Walk, WalkStep } from "@a11yforge/shared";
import { builtIn, compareRules, COMPILES } from "./shop.js";
import { resultOf } from "./walk.js";

/**
 * The recorded run of 26 October 2026, made with a paid model. Its files are
 * kept as they were written then, and are turned into a record only when it is
 * shown, so nothing in between can become outdated or be edited.
 */

const Walked = z.object({
  startedAt: z.string(),
  observations: z.array(z.object({ key: z.string().nullable(), selector: z.string(), role: z.string().nullable(), accessibleName: z.string(), insideModal: z.boolean() })).min(1),
  assertions: z.array(z.object({ expectedRegion: z.string() })).min(1),
});
const Scanned = z.object({ startedAt: z.string(), findings: z.array(z.object({ ruleId: z.string() })) });
const Diagnosed = z.object({ title: z.string(), likelyCause: z.string(), recommendedRepairStrategy: z.string(), confidence: z.number() });
const Traced = z.object({ selectedContext: z.array(z.object({ filePath: z.string(), startLine: z.number(), content: z.string() })) });
const Proposed = z.object({ summary: z.string(), risks: z.array(z.string()) });
const Checked = z.object({ buildPassed: z.literal(true), buildDurationMs: z.number() });
const Refused = z.object({ failedStage: z.literal("typecheck"), stderrTail: z.string() });
const Ended = z.object({ state: z.literal("ACCEPTED"), transitions: z.array(z.object({ at: z.string() })).min(1) });
const Reviewed = z.object({ decision: z.enum(["ACCEPT", "REJECT"]), confidence: z.number(), summary: z.string(), verificationConcerns: z.array(z.string()), remainingRisks: z.array(z.string()) });
const Counted = z.object({ operations: z.array(z.object({ operation: z.string(), model: z.string(), inputTokens: z.number(), outputTokens: z.number(), reasoningTokens: z.number(), latencyMs: z.number() })) });

const PURPOSES: Record<string, ModelCall["purpose"]> = {
  "accessibility-diagnosis": "diagnosis", "accessibility-repair-proposal": "change", "accessibility-repair-revision": "second change", "repair-critic-review": "review",
};

const PICTURE = { width: 1280, height: 720 };
/** The run did not write down where things are, so this was measured on its pictures. A test compares the two. */
const ON_THE_PICTURES: Record<string, WalkStep["box"]> = {
  "#checkout-modal-close": { x: 480, y: 302, width: 320, height: 38 },
  "#checkout-modal-email": { x: 480, y: 396, width: 320, height: 40 },
  "#checkout-modal-continue": { x: 480, y: 464, width: 320, height: 38 },
  "#background-control": { x: 360, y: 666, width: 100, height: 22 },
};

const NOTES = [
  "The code that the model was shown had comments in it that named the problem. They have been removed since, so a repair today has to find it without them.",
  "The second opinion lists Shift+Tab as a risk because the model was not told about that check. The check had passed.",
  "The run did not save where things are on its pictures. The outlines were measured on the pictures later.",
];

function walkOf({ observations, assertions }: z.infer<typeof Walked>, picture: string | null): Walk {
  return {
    dialog: assertions[0]?.expectedRegion ?? "",
    steps: observations.map(({ key, selector, role, accessibleName, insideModal }) => ({
      key, selector, role: role === "textbox" ? "field" : role, name: accessibleName, inside: insideModal, box: picture === null ? null : ON_THE_PICTURES[selector] ?? null,
    })),
    picture: picture === null ? null : { file: picture, ...PICTURE },
  };
}

const countRules = ({ findings }: z.infer<typeof Scanned>): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const { ruleId } of findings) counts[ruleId] = (counts[ruleId] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
};

/** `folder` is the one of the run itself. */
export async function recordedRepair(folder: string): Promise<RepairRecord> {
  const text = (name: string): Promise<string> => readFile(join(folder, name), "utf8");
  const read = async <T>(name: string, shape: z.ZodType<T>): Promise<T> => shape.parse(JSON.parse(await text(name)));

  const [walked, scanned, diagnosis, { selectedContext }, refused, ended, review, { operations }] = await Promise.all([
    read("scenario.json", Walked), read("scan.json", Scanned), read("diagnosis.json", Diagnosed), read("source-trace.json", Traced),
    read("repair-feedback.json", Refused), read("repair-revision-lifecycle.json", Ended), read("critic-decision.json", Reviewed), read("model-usage-summary.json", Counted),
  ]);
  const before = countRules(scanned);

  const tryFrom = async (names: { proposal: string; diff: string; checks: string; walk: string; backwards: string | null; scan: string; picture: string | null }, compiles: Omit<RepairCheck, "id">): Promise<RepairTry> => {
    const [{ summary, risks }, diff, { buildDurationMs }, forwards, rules] = await Promise.all([read(names.proposal, Proposed), text(names.diff), read(names.checks, Checked), read(names.walk, Walked), read(names.scan, Scanned)]);
    const walk = walkOf(forwards, names.picture);
    return {
      summary, risks, diff, refused: null, walk,
      checks: [
        { id: "compiles", ...compiles },
        { id: "builds", result: "passed", detail: builtIn(buildDurationMs) },
        { id: "keyboard", ...resultOf(walk) },
        names.backwards === null ? { id: "backwards", result: "not-run", detail: null } : { id: "backwards", ...resultOf(walkOf(await read(names.backwards, Walked), null)) },
        { id: "rules", ...compareRules(before, countRules(rules)) },
      ],
    };
  };
  const tries = await Promise.all([
    tryFrom(
      { proposal: "repair-proposal.json", diff: "repair-diff.patch", checks: "repair-verification.json", walk: "repaired-scenario.json", backwards: null, scan: "repaired-scan.json", picture: null },
      { result: "failed", detail: refused.stderrTail.replace(/^tsc exited \d+: /, "") },
    ),
    tryFrom(
      { proposal: "repair-revision-proposal.json", diff: "repair-revision-diff.patch", checks: "repair-revision-verification.json", walk: "revised-scenario.json", backwards: "revised-reverse-scenario.json", scan: "revised-scan.json", picture: "focus-contained-after-revision.png" },
      { result: "passed", detail: COMPILES },
    ),
  ]);

  return {
    id: folder.split(/[\\/]/).filter((part) => part !== "").at(-1) ?? "", startedAt: scanned.startedAt, finishedAt: ended.transitions.at(-1)?.at ?? null, state: ended.state, now: null, error: null,
    before: walkOf(walked, "focus-escaped.png"),
    diagnosis: { title: diagnosis.title, cause: diagnosis.likelyCause, strategy: diagnosis.recommendedRepairStrategy, confidence: diagnosis.confidence },
    code: selectedContext.map(({ filePath, startLine, content }) => ({ file: filePath, line: startLine, text: content })),
    tries,
    review: { accepted: review.decision === "ACCEPT", confidence: review.confidence, summary: review.summary, concerns: review.verificationConcerns, risks: review.remainingRisks },
    calls: operations.map(({ operation, model, inputTokens, outputTokens, reasoningTokens, latencyMs }) => {
      const purpose = PURPOSES[operation];
      if (purpose === undefined) throw new Error(`Nobody knows what the call "${operation}" was for.`);
      return { purpose, model, inputTokens, outputTokens, reasoningTokens, ms: latencyMs };
    }),
    notes: NOTES,
  };
}
