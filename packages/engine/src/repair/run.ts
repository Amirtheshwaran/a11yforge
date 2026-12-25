import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { diagnose, ModelError, proposeChange, reviewChange, reviseChange, type Answer, type ModelOptions } from "@a11yforge/meta";
import { passedAll, type RepairContext, type RepairProposal, type RepairRecord, type RepairTry } from "@a11yforge/shared";
import { MissingBrowserError } from "../browser.js";
import { evidenceOf } from "./evidence.js";
import { openShop, type PracticeShop } from "./shop.js";

/**
 * One repair of the practice shop. The model explains what was measured and
 * proposes a change, the change is tried, and if it does not pass, the model
 * gets one more chance and is told why. Only a change that passed every check
 * goes to the model for a second opinion, which can turn it down but cannot
 * save one that failed. Every step is written down when it happens.
 */

export interface RepairOptions {
  id: string;
  /** Gets the record and its pictures. */
  folder: string;
  model: ModelOptions;
  onChange?: (record: RepairRecord) => void;
  /** Gets what went wrong in full, for whoever runs the server. The record has it in words for everyone. */
  onProblem?: (problem: unknown) => void;
}

export const RECORD_FILE = "record.json";

/** Never leaves half a file, even when the server stops at this moment. */
async function save(folder: string, record: RepairRecord): Promise<void> {
  const file = join(folder, RECORD_FILE);
  await writeFile(`${file}.new`, JSON.stringify(record, null, 2));
  await rename(`${file}.new`, file);
}

export async function runRepair({ id, folder, model, onChange, onProblem }: RepairOptions): Promise<RepairRecord> {
  const record: RepairRecord = {
    id, startedAt: new Date().toISOString(), finishedAt: null, state: "RUNNING", now: null, error: null,
    before: null, diagnosis: null, code: [], tries: [], review: null, calls: [], notes: [],
  };
  let saved: Promise<void> = mkdir(folder, { recursive: true }).then(() => undefined);
  const update = (change: Partial<RepairRecord>): void => {
    Object.assign(record, change);
    const now = structuredClone(record);
    onChange?.(now);
    saved = saved.then(() => save(folder, now)).catch((problem: unknown) => onProblem?.(problem));
  };

  const answerTo = async <T>(now: string, question: () => Promise<Answer<T>>): Promise<T> => {
    update({ now });
    try {
      const { answer, call } = await question().catch(async (error: unknown) => {
        if (!(error instanceof ModelError) || !error.wasUnreachable) throw error;
        // Nothing arrived, so nothing is paid for twice.
        await wait(1000);
        return question();
      });
      record.calls.push(call);
      return answer;
    } catch (error) {
      if (error instanceof ModelError && error.call !== null) record.calls.push(error.call);
      throw error;
    }
  };

  let shop: PracticeShop | null = null;
  let [state, error]: [RepairRecord["state"], string | null] = ["REJECTED", null];
  try {
    update({ now: "Using the shop with a keyboard, as it is" });
    const { before, code, tryChange } = shop = await openShop(join(folder, "before.png"));
    update({ before: before.walk });
    const evidence = evidenceOf(before, id);

    const diagnosis = await answerTo("Asking the model what is wrong", () => diagnose(evidence, model));
    const files = [...code].map(([file, text]) => ({ file, line: 1, text }));
    update({ diagnosis: { title: diagnosis.title, cause: diagnosis.likelyCause, strategy: diagnosis.recommendedRepairStrategy, confidence: diagnosis.confidence }, code: files });
    const context: RepairContext = {
      diagnosisId: diagnosis.diagnosisId, evidenceIds: evidence.items.map((item) => item.id), observedFailure: diagnosis.observedFailure, repairStrategy: diagnosis.recommendedRepairStrategy,
      snippets: files.map(({ file, text }) => ({ filePath: file, startLine: 1, endLine: text.split("\n").length, content: text })),
    };

    const tryIt = async (now: string, proposal: RepairProposal): Promise<RepairTry> => {
      const at = record.tries.length;
      const show = (result: RepairTry): void => { record.tries[at] = result; update({ now }); };
      const result = await tryChange(proposal, { picture: join(folder, `try-${at + 1}.png`), onProgress: show });
      show(result);
      return result;
    };

    let proposal = await answerTo("Asking the model for a change to the code", () => proposeChange(context, model));
    let result = await tryIt("Trying the change", proposal);
    let previous: { previousProposalSummary: string; previousRejectionReason: string } | null = null;
    if (!passedAll(result)) {
      const { refused, checks } = result;
      const request = { context, originalProposal: proposal, refused, checks };
      previous = { previousProposalSummary: proposal.summary, previousRejectionReason: refused ?? checks.filter((check) => check.result === "failed").map((check) => `${check.id}: ${check.detail ?? ""}`).join("\n") };
      proposal = await answerTo("Asking the model for a better change", () => reviseChange(request, model));
      result = await tryIt("Trying the second change", proposal);
    }

    const { diff, checks, walk } = result;
    if (passedAll(result) && diff !== null && walk !== null) {
      const review = await answerTo("Asking the model for a second opinion", () => reviewChange({
        proposalId: proposal.proposalId, diagnosisId: context.diagnosisId, observedFailure: context.observedFailure, proposalSummary: proposal.summary, proposalRationale: proposal.rationale,
        evidenceIds: context.evidenceIds, diff, before: { passed: false, actualFocus: evidence.actualFocus }, after: { passed: true, actualFocus: walk.steps.at(-1)?.selector ?? walk.dialog }, checks, ...previous,
      }, model));
      const accepted = review.decision === "ACCEPT";
      update({ review: { accepted, confidence: review.confidence, summary: review.summary, concerns: review.verificationConcerns, risks: review.remainingRisks } });
      if (accepted) state = "ACCEPTED";
    }
  } catch (problem) {
    onProblem?.(problem);
    const said = problem instanceof ModelError || problem instanceof MissingBrowserError ? problem.message : "Something went wrong on the server.";
    [state, error] = ["FAILED", record.tries.some(passedAll) ? `The change passed every check, but there is no second opinion on it. ${said}` : said];
  } finally {
    await shop?.close().catch((problem: unknown) => onProblem?.(problem));
  }
  update({ state, error, now: null, finishedAt: new Date().toISOString() });
  await saved;
  return record;
}
