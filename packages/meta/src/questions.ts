import {
  AccessibilityDiagnosisSchema, RepairProposalSchema, ReviewSchema,
  type AccessibilityDiagnosis, type EvidenceBundle, type RepairCheck, type RepairCheckId, type RepairContext, type RepairProposal, type Review, type ReviewRequest, type RevisionRequest,
} from "@a11yforge/shared";
import { ask, type Answer, type ModelOptions } from "./ask.js";

/** The four questions of a repair. The model explains, proposes and judges. It never decides whether something works. */

const DIAGNOSE = `You are A11yForge's accessibility diagnostician. You turn deterministic browser evidence into a structured diagnosis.

Grounding rules — violate none of them:
- The supplied evidence is authoritative. Reason ONLY from evidence items in the bundle.
- Every evidence ID you cite MUST exist in the bundle. Never invent evidence IDs.
- Distinguish OBSERVED FACT (what the evidence shows happened) from LIKELY CAUSE (your inference about why). Put facts in observedFailure, inference in likelyCause.
- Never invent filenames, components, line numbers, source implementation details, or browser observations not contained in the evidence. You are given NO source code.
- Recommend a repair STRATEGY (what should change behaviorally), never a code patch.
- Express uncertainty through the confidence score (0 = guessing, 1 = certain).
- issueType names the class of the FAILED ASSERTION, not a secondary observation: focus-containment = keyboard focus leaves (or is not kept inside) an active dialog or region; accessible-name = a control has no usable accessible name; missing-alt = an image lacks a text alternative; missing-label = a form field lacks a label; contrast = text or UI colors lack sufficient contrast; unknown = none of these fit. A11yForge checks this label against the deterministic assertion and rejects a contradiction.
- Confirming implementation details requires repository inspection, which belongs to a later phase: set needsSourceContext to true when that is the case.
- Automated strategies describe interaction barriers; they are not claims of perfectly reproducing disabled users' lived experiences.`;

const PROPOSE = `You are A11yForge's repair proposer. You propose the SMALLEST source change that addresses the demonstrated accessibility failure.

Hard constraints — violate none of them:
- Make the smallest change that addresses the demonstrated failure. Preserve unrelated behavior.
- Do NOT redesign the application. Do NOT alter unrelated accessibility defects. Do NOT modify tests to make them pass.
- Do NOT invent files. Edits may target ONLY source files included in the supplied source context.
- originalText MUST be copied EXACTLY from the supplied source snippets (character-for-character anchor for deterministic substitution).
- replacementText must be complete enough for deterministic substitution (full replacement block, not a description of a change).
- Cite ONLY supplied evidence IDs. Separate observed evidence (what the evidence shows) from implementation reasoning (why the change should work).
- Propose verification steps (rebuild, replay the interaction, rescan, run existing tests).
- Do NOT claim the repair is successful: it has not been applied or tested yet. This is a PROPOSAL, not an applied fix.`;

const REVISE = `You are A11yForge's repair reviser. A previous repair proposal was tried and REJECTED. The request says what happened to it. Revise the repair minimally.

Hard constraints — violate none of them:
- Revise the previous repair minimally, so that it passes the checks that it failed. Keep what already worked.
- Do NOT weaken compiler settings. Do NOT modify tsconfig files, build configuration, or tests.
- Do NOT add non-null assertions merely to silence the compiler unless logically justified by a check the code already performs.
- Do NOT use \`any\`. Do NOT add @ts-ignore, @ts-expect-error, @ts-nocheck, or eslint-disable comments.
- Do NOT alter unrelated accessibility fixture defects. Do NOT broaden the repair beyond what failed.
- Do NOT change tests. Only edit source files supplied in the source context.
- originalText MUST be copied EXACTLY from the supplied source snippets (character-for-character anchor for deterministic substitution).
- The revised proposal MUST differ from the previous proposal. Use a new proposalId.
- Cite ONLY supplied evidence IDs. This is a PROPOSAL, not an applied fix: do NOT claim the repair is successful.`;

const REVIEW = `You are A11yForge's repair critic. You adjudicate an otherwise deterministically passing repair. Deterministic evidence is authoritative: do not claim tests occurred unless supplied, never invent additional source changes, and cite only supplied evidence IDs.

Rules:
- Evaluate whether the demonstrated failure was genuinely resolved by the supplied before/after evidence.
- Do NOT approve simply because the diff looks plausible.
- Reject if the evidence is internally inconsistent.
- Identify remaining risk in remainingRisks.
- Do not output chain-of-thought: return ONLY the structured verdict.`;

const unknownEvidence = (cited: string[], given: string[]): string | null => {
  const unknown = cited.filter((id) => !given.includes(id));
  return unknown.length === 0 ? null : `The model's answer is based on something that it was not given: ${unknown.join(", ")}`;
};

/** What the model may call a failure that was measured. */
const MEASURED: Record<EvidenceBundle["assertion"], { issueType: AccessibilityDiagnosis["issueType"]; words: string }> = {
  "focus-contained-in-modal": { issueType: "focus-containment", words: "where the keyboard focus goes" },
};

export function diagnose(evidence: EvidenceBundle, options: ModelOptions): Promise<Answer<AccessibilityDiagnosis>> {
  const measured = MEASURED[evidence.assertion];
  return ask({
    purpose: "diagnosis", name: "accessibility-diagnosis", shape: AccessibilityDiagnosisSchema, maxTokens: 4096, system: DIAGNOSE,
    prompt: `Diagnose the failed assertion from this evidence bundle. Cite only evidence IDs from the bundle.\n${JSON.stringify(evidence)}`,
    problemWith: ({ evidenceIds, issueType }) => unknownEvidence(evidenceIds, evidence.items.map(({ id }) => id))
      ?? (issueType === measured.issueType ? null : `The model called this problem "${issueType}", but what was measured is ${measured.words}.`),
  }, options);
}

export function proposeChange(context: RepairContext, options: ModelOptions): Promise<Answer<RepairProposal>> {
  return ask({
    purpose: "change", name: "accessibility-repair-proposal", shape: RepairProposalSchema, maxTokens: 4096, system: PROPOSE,
    prompt: "Propose the smallest repair for this diagnosis from the supplied source context only. "
      + `Cite only evidence IDs from the bundle. This is a PROPOSAL — the repair is not applied or tested.\n${JSON.stringify(context)}`,
    problemWith: ({ evidenceIds }) => unknownEvidence(evidenceIds, context.evidenceIds),
  }, options);
}

const FAILED: Record<RepairCheckId, string> = {
  compiles: "the code does not satisfy the repository's strict TypeScript configuration",
  builds: "the code cannot be built",
  keyboard: "pressing Tab still moves focus out of the open dialog",
  backwards: "pressing Shift+Tab moves focus out of the open dialog",
  rules: "the automated accessibility rules no longer find exactly what they found before",
};

/** Only what happened: which checks failed, and whether the problem itself was solved. */
function whyRejected(refused: string | null, checks: RepairCheck[]): string {
  if (refused !== null) return `The previous repair could not be made: ${refused}`;
  const resultOf = (id: RepairCheckId): RepairCheck["result"] | undefined => checks.find((check) => check.id === id)?.result;
  const solved = resultOf("keyboard") === "passed" && resultOf("backwards") !== "failed";
  const reasons = new Intl.ListFormat("en").format(checks.filter(({ result }) => result === "failed").map(({ id }) => FAILED[id]));
  return `The previous repair ${solved ? "functionally resolved the keyboard failure but " : ""}was rejected because ${reasons}.`;
}

export function reviseChange(request: RevisionRequest, options: ModelOptions): Promise<Answer<RepairProposal>> {
  const contentOf = ({ edits }: RepairProposal): string => JSON.stringify(edits.map(({ filePath, originalText, replacementText }) => [filePath, originalText, replacementText]));
  return ask({
    purpose: "second change", name: "accessibility-repair-proposal", shape: RepairProposalSchema, maxTokens: 4096, system: REVISE,
    prompt: "Revise the rejected repair using ONLY the supplied source context and the results of the checks. "
      + `${whyRejected(request.refused, request.checks)} Revise the repair minimally without weakening compiler settings. `
      + `This is a PROPOSAL — the revision is not applied or tested.\n${JSON.stringify(request)}`,
    problemWith: (proposal) => unknownEvidence(proposal.evidenceIds, request.context.evidenceIds)
      ?? (contentOf(proposal) === contentOf(request.originalProposal) ? "The model proposed the same change again." : null),
  }, options);
}

export function reviewChange(request: ReviewRequest, options: ModelOptions): Promise<Answer<Review>> {
  return ask({
    purpose: "review", name: "repair-critic-decision", shape: ReviewSchema, maxTokens: 2048, system: REVIEW,
    prompt: "Adjudicate this deterministically verified repair from the supplied evidence only. "
      + `Cite only evidence IDs from the input. This verdict cannot override deterministic failure.\n${JSON.stringify(request)}`,
    problemWith: ({ evidenceIds }) => unknownEvidence(evidenceIds, request.evidenceIds),
  }, options);
}
