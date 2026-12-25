import { z } from "zod";

/** What was measured in the browser, as the model gets it, and what the model makes of it. */

export const EvidenceItemSchema = z.object({
  /** The model has to name these. For example `ev-focus-escape`. */
  id: z.string().min(1),
  kind: z.enum(["modal-open", "focus-observation", "focus-escape", "assertion-result"]),
  summary: z.string().min(1).max(500),
  selector: z.string().min(1).optional(),
  insideModal: z.boolean().optional(),
  role: z.string().nullable().optional(),
  accessibleName: z.string().max(200).optional(),
  html: z.string().max(500).optional(),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const EvidenceBundleSchema = z.object({
  bundleId: z.string().min(1),
  scenarioId: z.string().min(1),
  targetUrl: z.string().min(1),
  assertion: z.literal("focus-contained-in-modal"),
  /** Where focus should have stayed. */
  expectedRegion: z.string().min(1),
  failedStep: z.number().int().nonnegative(),
  failingKey: z.string().nullable(),
  actualFocus: z.string().min(1),
  items: z.array(EvidenceItemSchema).min(1),
});
export type EvidenceBundle = z.infer<typeof EvidenceBundleSchema>;

export const AccessibilityDiagnosisSchema = z.object({
  diagnosisId: z.string().min(1),
  issueType: z.enum(["focus-containment", "accessible-name", "missing-alt", "missing-label", "contrast", "unknown"]),
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(2000),
  severity: z.enum(["minor", "moderate", "serious", "critical"]),
  /** From 0, guessing, to 1, certain. */
  confidence: z.number().min(0).max(1),
  affectedStrategies: z.array(z.string().min(1)).min(1),
  evidenceIds: z.array(z.string().min(1)).min(1),
  /** What the evidence shows. */
  observedFailure: z.string().min(1).max(2000),
  /** What the model thinks is the reason. */
  likelyCause: z.string().min(1).max(2000),
  recommendedRepairStrategy: z.string().min(1).max(2000),
  relevantWcagCriteria: z.array(z.string().min(1)),
  needsSourceContext: z.boolean(),
});
export type AccessibilityDiagnosis = z.infer<typeof AccessibilityDiagnosisSchema>;
