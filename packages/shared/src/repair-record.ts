import { z } from "zod";

/**
 * What happened in one AI repair, written down while it happens. The page
 * shows this and nothing else: what was not done or not measured is null or
 * "not-run", and is never filled in.
 */

export const WalkStepSchema = z.object({
  /** The key that moved focus here. Null for where it was when the dialog opened. */
  key: z.string().min(1).nullable(),
  selector: z.string().min(1),
  /** "button", "link", "field". Null for the page itself. */
  role: z.string().nullable(),
  /** What a screen reader calls it. */
  name: z.string(),
  /** Whether it is in the dialog. */
  inside: z.boolean(),
  /** Where it is on the picture. */
  box: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).nullable(),
});
export type WalkStep = z.infer<typeof WalkStepSchema>;

/** A key pressed again and again while a dialog is open, until focus leaves the dialog. */
export const WalkSchema = z.object({
  dialog: z.string().min(1),
  steps: z.array(WalkStepSchema).min(1),
  /** The page after the last step. The boxes are measured in its width and height. */
  picture: z.object({ file: z.string().min(1), width: z.number().int().positive(), height: z.number().int().positive() }).nullable(),
});
export type Walk = z.infer<typeof WalkSchema>;

export const REPAIR_CHECKS = ["compiles", "builds", "keyboard", "backwards", "rules"] as const;
export type RepairCheckId = (typeof REPAIR_CHECKS)[number];

export const RepairCheckSchema = z.object({
  id: z.enum(REPAIR_CHECKS),
  result: z.enum(["passed", "failed", "not-run"]),
  /** What was measured, or what the tool said, word for word. */
  detail: z.string().nullable(),
});
export type RepairCheck = z.infer<typeof RepairCheckSchema>;

/** One change by the model, and what became of it. */
export const RepairTrySchema = z.object({
  /** In the model's own words. */
  summary: z.string(),
  risks: z.array(z.string()),
  /** The change to the code. Null when it could not be made. */
  diff: z.string().nullable(),
  /** Why it could not be made. */
  refused: z.string().nullable(),
  checks: z.array(RepairCheckSchema),
  /** The same key presses as before, with the change. */
  walk: WalkSchema.nullable(),
});
export type RepairTry = z.infer<typeof RepairTrySchema>;

export const ModelCallSchema = z.object({
  purpose: z.enum(["diagnosis", "change", "second change", "review"]),
  model: z.string().min(1),
  /** As the provider counted them. Null when it did not say. */
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  /** Part of the output: what the model wrote to itself. */
  reasoningTokens: z.number().int().nonnegative().nullable(),
  ms: z.number().int().nonnegative(),
});
export type ModelCall = z.infer<typeof ModelCallSchema>;

export const RepairRecordSchema = z.object({
  id: z.string().min(1),
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1).nullable(),
  /** REJECTED: no change was good enough. FAILED: something else went wrong, and `error` says what. */
  state: z.enum(["RUNNING", "ACCEPTED", "REJECTED", "FAILED"]),
  /** What is being done right now. */
  now: z.string().nullable(),
  error: z.string().nullable(),
  /** The problem: the key presses in the shop as it is. */
  before: WalkSchema.nullable(),
  /** What the model made of that, in its own words. */
  diagnosis: z.object({ title: z.string(), cause: z.string(), strategy: z.string(), confidence: z.number().min(0).max(1) }).nullable(),
  /** The code that the model was shown. */
  code: z.array(z.object({ file: z.string().min(1), line: z.number().int().positive(), text: z.string() })),
  tries: z.array(RepairTrySchema),
  /** What the model said when it was asked to judge the change that passed. */
  review: z.object({ accepted: z.boolean(), confidence: z.number().min(0).max(1), summary: z.string(), concerns: z.array(z.string()), risks: z.array(z.string()) }).nullable(),
  calls: z.array(ModelCallSchema),
  /** What a reader has to know about this run. */
  notes: z.array(z.string()),
});
export type RepairRecord = z.infer<typeof RepairRecordSchema>;

/** The list of repairs, the latest one first. */
export const RepairListSchema = z.object({ runs: z.array(RepairRecordSchema.pick({ id: true, startedAt: true, state: true })) });
export type RepairSummary = z.infer<typeof RepairListSchema>["runs"][number];

/** For example `the link "Shipping info"`. */
export const nameOfStep = ({ role, name }: Pick<WalkStep, "role" | "name">): string => (role === null ? "the page itself" : name === "" ? `an unnamed ${role}` : `the ${role} "${name}"`);
export const staysInside = (walk: Walk): boolean => walk.steps.every(({ inside }) => inside);
export const passedAll = ({ refused, checks }: Pick<RepairTry, "refused" | "checks">): boolean =>
  refused === null && REPAIR_CHECKS.every((id) => checks.some((check) => check.id === id && check.result === "passed"));
