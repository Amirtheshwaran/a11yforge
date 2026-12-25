import { z } from "zod";
import { RepairCheckSchema } from "./repair-record.js";

/** What the model is asked during a repair, and what it may answer. It only proposes: the checks decide. */

/** A change is kept small, so that it can be read. */
export const MAX_REPAIR_FILES = 2;
export const MAX_REPAIR_EDITS = 4;

export const RepairEditSchema = z.object({
  /** From the top of the project. */
  filePath: z.string().min(1).max(500),
  /** Copied from the code exactly. It has to be there once, so a wrong line number cannot do harm. */
  originalText: z.string().min(1).max(4000),
  replacementText: z.string().min(1).max(8000),
  reason: z.string().min(1).max(1000),
});
export type RepairEdit = z.infer<typeof RepairEditSchema>;

export const RepairProposalSchema = z.object({
  proposalId: z.string().min(1),
  diagnosisId: z.string().min(1),
  summary: z.string().min(1).max(2000),
  rationale: z.string().min(1).max(2000),
  /** Each has to be one that the model was given. */
  evidenceIds: z.array(z.string().min(1)).min(1),
  targetFiles: z.array(z.string().min(1)).min(1).max(MAX_REPAIR_FILES),
  edits: z.array(RepairEditSchema).min(1).max(MAX_REPAIR_EDITS),
  risks: z.array(z.string().min(1)),
  verificationPlan: z.array(z.string().min(1)).min(1),
});
export type RepairProposal = z.infer<typeof RepairProposalSchema>;

/** Everything the model gets to know about the code. */
export const RepairContextSchema = z.object({
  diagnosisId: z.string().min(1),
  evidenceIds: z.array(z.string().min(1)).min(1),
  observedFailure: z.string().min(1),
  repairStrategy: z.string().min(1),
  snippets: z.array(z.object({ filePath: z.string().min(1), startLine: z.number().int().positive(), endLine: z.number().int().positive(), content: z.string().min(1) })).min(1),
});
export type RepairContext = z.infer<typeof RepairContextSchema>;

/** For the second and last change, after the first one did not pass. */
export const RevisionRequestSchema = z.object({
  context: RepairContextSchema,
  originalProposal: RepairProposalSchema,
  /** Why it could not be made at all. */
  refused: z.string().nullable(),
  checks: z.array(RepairCheckSchema),
});
export type RevisionRequest = z.infer<typeof RevisionRequestSchema>;

const FocusSchema = z.object({ passed: z.boolean(), actualFocus: z.string().min(1) });

/** For the second opinion, which is asked for only when a change passed every check. */
export const ReviewRequestSchema = z.object({
  proposalId: z.string().min(1),
  diagnosisId: z.string().min(1),
  observedFailure: z.string().min(1),
  proposalSummary: z.string().min(1),
  proposalRationale: z.string().min(1),
  evidenceIds: z.array(z.string().min(1)).min(1),
  diff: z.string().min(1),
  before: FocusSchema,
  after: FocusSchema,
  checks: z.array(RepairCheckSchema),
  previousProposalSummary: z.string().min(1).optional(),
  previousRejectionReason: z.string().min(1).optional(),
});
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

export const ReviewSchema = z.object({
  decision: z.enum(["ACCEPT", "REJECT"]),
  confidence: z.number().min(0).max(1),
  summary: z.string().min(1).max(1000),
  evidenceIds: z.array(z.string().min(1)).min(1),
  verificationConcerns: z.array(z.string()),
  remainingRisks: z.array(z.string()),
});
export type Review = z.infer<typeof ReviewSchema>;
