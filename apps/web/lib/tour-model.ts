import type { ElementHighlight, ExplorationRun, RunViewModel } from "@a11yforge/shared";
import { isDrawableHighlight } from "./overlay.ts";
import { headlineOf, isExample, placesOf, siteNameOf, type Problem } from "./problems.ts";

export type TourKind = "overview" | "finding" | "interaction" | "source" | "repair" | "rejection" | "revision" | "verification" | "summary";
export interface TourMarker { problemId: string; box: ElementHighlight; number: number }
export interface TourFocusStep { label: string; box: ElementHighlight | null; failed: boolean }
export interface TourSource { path: string; text: string }
export interface TourChapter {
  id: string;
  kind: TourKind;
  title: string;
  eyebrow: string;
  body: string;
  facts: string[];
  imageUrl: string | null;
  problem: Problem | null;
  /** What to outline on the picture, and what to look at. */
  markers: TourMarker[];
  focusSteps: TourFocusStep[];
  source: TourSource | null;
  outcome: "unresolved" | "rejected" | "verified";
}
export interface TourModel {
  id: string;
  /** What this is about, and when it was made. In sight at every stop. */
  label: string;
  note: string;
  chapters: TourChapter[];
}
export interface RecordedSpatialReplay {
  sourceRunId: string;
  capturedAt: string;
  patchSha256: string;
  before: { imageUrl: string; steps: { label: string; insideExpectedRegion: boolean; box: ElementHighlight }[] };
  after: { imageUrl: string; steps: { label: string; insideExpectedRegion: boolean; box: ElementHighlight }[] };
}

function chapter(input: Pick<TourChapter, "id" | "kind" | "title" | "eyebrow" | "body" | "imageUrl"> & Partial<TourChapter>): TourChapter {
  return { facts: [], problem: null, markers: [], focusSteps: [], source: null, outcome: "unresolved", ...input };
}

/** The evidence of these is the way focus went, step by step. Other boxes are simply affected elements. */
const IS_PATH = new Set(["dialog-focus-escape", "keyboard-trap"]);

/** A walk through the problems of a real scan. It shows that scan's own pictures only. */
export function liveTourModel(
  run: Pick<ExplorationRun, "runId" | "target" | "startedAt" | "screenshots" | "pageCaptures" | "pagesVisited" | "probeResults" | "limitations">,
  problems: Problem[],
  imageUrl: (name: string) => string,
): TourModel {
  const known = new Set(run.screenshots);
  const captures = (run.pageCaptures ?? []).filter(({ screenshot }) => known.has(screenshot));
  const required = problems.filter(({ goodPractice }) => !goodPractice);
  const stops = required.length > 0 ? required : problems;
  const isShown = (box: ElementHighlight): boolean => known.has(box.screenshot) && isDrawableHighlight(box);
  const markers: TourMarker[] = stops.flatMap(({ id, number, findings }) => findings.flatMap(({ highlights }) => highlights).filter(isShown).map((box) => ({ problemId: id, box, number })));
  const markersOn = (screenshot: string | undefined): TourMarker[] => markers.filter(({ box }) => box.screenshot === screenshot);

  // Of all the pictures of the first page, the one that shows the most problems says the most.
  const firstPage = stops.flatMap(({ findings }) => findings).filter(({ pageUrl }) => captures[0] === undefined || pageUrl === captures[0].pageUrl);
  const problemsOn = (screenshot: string): number => new Set(markersOn(screenshot).map(({ problemId }) => problemId)).size;
  const [marked] = [...new Set(firstPage.flatMap(({ highlights }) => highlights).filter(isShown).map(({ screenshot }) => screenshot))]
    .sort((a, b) => problemsOn(b) - problemsOn(a) || markersOn(b).length - markersOn(a).length);
  const overview = marked ?? captures[0]?.screenshot ?? run.screenshots[0];
  const overviewUrl = overview === undefined ? null : imageUrl(overview);
  const headline = headlineOf(run, problems);
  return {
    id: run.runId, label: siteNameOf(run),
    note: isExample(run) ? "Its mistakes are there on purpose" : `Checked on ${new Date(run.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}`,
    chapters: [
      chapter({ id: "overview", kind: "overview", title: headline.title, eyebrow: "", body: headline.text, imageUrl: overviewUrl, markers: markersOn(overview) }),
      ...stops.map((problem, index) => {
        const own = markers.filter(({ problemId }) => problemId === problem.id);
        const shot = own[0]?.box.screenshot ?? captures.find(({ pageUrl }) => pageUrl === problem.findings[0]?.pageUrl)?.screenshot;
        const shown = own.filter(({ box }) => box.screenshot === shot);
        const isPath = IS_PATH.has(problem.kind);
        return chapter({
          id: problem.id, kind: isPath ? "interaction" : "finding", title: problem.title, eyebrow: `Problem ${index + 1} of ${stops.length}`, body: problem.why,
          facts: problem.affected > 1 ? [placesOf(problem)] : [],
          problem, imageUrl: shot === undefined ? null : imageUrl(shot), markers: shown,
          focusSteps: isPath ? shown.map(({ box }, step) => ({ label: box.label, box, failed: step === shown.length - 1 })) : [],
        });
      }),
      ...(stops.length === 0 ? [] : [chapter({
        id: "summary", kind: "summary", title: problems.some(({ fix }) => fix !== null) ? "Every fix is below." : "The whole list is below.", eyebrow: "That was the last one",
        body: "Copy the changes one by one, or hand the whole list to a developer or a coding assistant.", imageUrl: overviewUrl, markers: markersOn(overview),
      })]),
    ],
  };
}

/** Historical repair adapter. Missing legacy geometry remains missing, never re-created. */
export function recordedTourModel(
  run: RunViewModel,
  imageUrl: (path: string) => string,
  diffs: Readonly<Record<number, string>>,
  replay: RecordedSpatialReplay | null = null,
): TourModel {
  const before = run.artifacts.beforeModalUrl ?? run.artifacts.modalOpenUrl ?? run.artifacts.focusEscapedUrl;
  const failure = run.artifacts.focusEscapedUrl ?? run.artifacts.modalOpenUrl ?? before;
  const after = run.artifacts.afterUrl;
  const shot = (url: string | null): string | null => url === null ? null : imageUrl(url);
  const first = run.attempts[0];
  const last = run.attempts[run.attempts.length - 1];
  const sourceFor = (attempt: number): TourSource => ({ path: run.sourceTrace.topFile, text: diffs[attempt] ?? "Recorded patch unavailable. Open the repair evidence below." });
  const verified = run.finalStatus === "ACCEPTED" && run.verification.typecheckPassed && run.verification.buildPassed
    && run.verification.primaryReplayPassed && run.verification.reverseReplayPassed && run.verification.axeBaselinePreserved;
  const focusSteps = run.focusTrace.map((step, index) => ({ label: step.accessibleName || step.role || `Focus stop ${index + 1}`, box: null, failed: !step.insideModal }));
  const chapters: TourChapter[] = [
    chapter({ id: "overview", kind: "overview", title: "A real repair, from failure to proof.",
      eyebrow: "Our own test shop", body: "One website. One real failure. Follow the evidence from the first broken interaction to the verified repair.", imageUrl: shot(before) }),
    chapter({ id: "problem", kind: "finding", title: "The surface is only the beginning.", eyebrow: "The problem", body: "The dialog stays open, but keyboard focus can escape to the page behind it. The browser reproduced the failure before a repair was attempted.",
      facts: [run.finding.passedBefore ? "Original assertion passed" : "Original assertion failed", `Diagnosed from that evidence by Meta model ${run.model}`], imageUrl: shot(failure) }),
    chapter({ id: "interaction", kind: "interaction", title: "Keyboard users can lose track of where they are.", eyebrow: "The failure",
      body: "Follow the recorded Tab sequence. Focus leaves the active dialog and reaches the page behind it.",
      facts: ["Recorded focus order below. This older run did not retain spatial coordinates."], imageUrl: shot(failure), focusSteps }),
    chapter({ id: "source", kind: "source", title: "We found the code.", eyebrow: "The code", body: "The browser evidence was traced to the source file that contains the interaction.",
      facts: [run.sourceTrace.topFile, `Recorded source lines ${run.sourceTrace.startLine}–${run.sourceTrace.endLine}`], imageUrl: shot(failure), source: sourceFor(first?.attempt ?? 1) }),
  ];
  if (first !== undefined) {
    chapters.push(chapter({ id: "repair", kind: "repair", title: "A first fix was created.", eyebrow: "The first attempt", body: "A Meta model proposed a bounded change to keep keyboard focus inside the active dialog. It still had to pass the deterministic checks.",
      facts: [`Attempt ${first.attempt}`, `Proposed by ${run.model}`, ...(first.behaviorFixed ? ["Browser replay: focus now stayed in the dialog"] : [])], source: sourceFor(first.attempt), imageUrl: shot(failure) }));
    if (!first.typecheckPassed || !first.buildPassed || !first.scenarioPassed) chapters.push(chapter({ id: "rejection", kind: "rejection", title: "That fix wasn’t good enough.",
      eyebrow: "Rejected by the checks", body: !first.typecheckPassed ? first.behaviorFixed ? "The browser behavior improved, but strict TypeScript failed. A11yForge rejected its own AI repair, and the model could not overrule the compiler." : "The compiler rejected the first patch. A failed deterministic check stopped the repair from being accepted." : !first.buildPassed ? "The build failed. The repair could not be accepted, even if the change looked promising." : "The original interaction still failed its check. The repair was rejected.", facts: [first.state, ...(first.diagnosticMessages.length > 0 ? first.diagnosticMessages : first.diagnosticCodes)],
      source: sourceFor(first.attempt), imageUrl: shot(failure), outcome: "rejected" }));
  }
  if (last !== undefined && last !== first) chapters.push(chapter({ id: "revision", kind: "revision", title: "The failed check became feedback.", eyebrow: "The second attempt",
    body: last.outcomeNote, facts: [`Attempt ${last.attempt}`, last.state, `One bounded revision by ${run.model}, given the compiler output`], imageUrl: shot(failure), source: sourceFor(last.attempt) }));
  chapters.push(chapter({ id: "verification", kind: "verification", title: verified ? "Fixed. Checked. Proven." : "The evidence decides.", eyebrow: "The proof",
    body: verified ? "The original interaction was replayed after the repair. The compiler, build, reverse replay, and accessibility regression checks all passed." : "The required checks did not all pass. Review the recorded verification evidence before accepting a repair.", facts: [
      `Typecheck ${run.verification.typecheckPassed ? "passed" : "failed"}`, `Build ${run.verification.buildPassed ? "passed" : "failed"}`,
      `Original replay ${run.verification.primaryReplayPassed ? "passed" : "failed"}`, `Reverse replay ${run.verification.reverseReplayPassed ? "passed" : "failed"}`,
      ...(run.critic === null ? [] : [`Meta critic, shown the gate results: ${run.critic.decision}. It cannot override a failed gate.`]),
    ], imageUrl: shot(after ?? failure), outcome: verified ? "verified" : "unresolved" }));
  // Supplemental measured replay is explicit demo evidence, never assigned to a live run.
  if (replay?.sourceRunId === run.runId && replay.before.steps.some((step) => !step.insideExpectedRegion)) {
    const failedBox = replay.before.steps.find((step) => !step.insideExpectedRegion)?.box ?? null;
    const dialogBox = replay.before.steps.filter((step) => step.insideExpectedRegion).at(-1)?.box ?? null;
    const outline = (box: ElementHighlight | null): TourMarker[] => (box === null ? [] : [{ problemId: "", box, number: 0 }]);
    for (const item of chapters) {
      if (item.kind !== "overview" && item.kind !== "verification") item.imageUrl = replay.before.imageUrl;
      if (item.kind === "finding") item.markers = outline(dialogBox);
      if (item.kind === "interaction") {
        item.markers = outline(failedBox);
        item.focusSteps = replay.before.steps.map((step) => ({ label: step.label, box: step.box, failed: !step.insideExpectedRegion }));
        item.facts = ["Measured geometry replay of the controlled fixture. Original repair artifacts are preserved below."];
      }
      if (item.kind === "verification" && verified && replay.after.steps.every((step) => step.insideExpectedRegion)) {
        item.imageUrl = replay.after.imageUrl;
        item.focusSteps = replay.after.steps.map((step) => ({ label: step.label, box: step.box, failed: false }));
      }
    }
  }
  return { id: run.runId, label: "Recorded AI repair", note: run.targetLabel, chapters };
}

/** Continuous, reversible chapter travel with a short hold at either end. */
export function tourSegment(progress: number, count: number, output = { from: 0, to: 0, mix: 0 }): { from: number; to: number; mix: number } {
  const bounded = Math.max(0, Math.min(Math.max(0, count - 1), Number.isFinite(progress) ? progress : 0));
  const from = Math.floor(bounded);
  const t = Math.max(0, Math.min(1, ((bounded - from) - 0.16) / 0.68));
  output.from = from; output.to = Math.min(count - 1, from + 1); output.mix = t * t * (3 - 2 * t);
  return output;
}
