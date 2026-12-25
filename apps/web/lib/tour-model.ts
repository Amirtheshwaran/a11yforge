import { headlineOf, nameOfStep, passedAll, placesOf, type ElementHighlight, type ExplorationRun, type Problem, type RepairCheck, type RepairRecord, type Walk, type WalkStep } from "@a11yforge/shared";
import { dateOf } from "./dates.ts";
import { isDrawableHighlight } from "./overlay.ts";
import { isExample, siteNameOf } from "./problems.ts";
import { boxOf, changedFiles, CHECK_NAMES, linesOf, quote, resultOf, roundOf, titleOfTry } from "./repair.ts";

/** An "interaction" shows the way focus went. */
export type TourKind = "overview" | "finding" | "interaction" | "summary";
export interface TourMarker { problemId: string; box: ElementHighlight; number: number }
export interface TourFocusStep { label: string; box: ElementHighlight | null; failed: boolean }
export interface TourSource { path: string; text: string }
export interface TourCheck { label: string; result: RepairCheck["result"]; detail: string | null }
export interface TourChapter {
  id: string;
  kind: TourKind;
  /** What its button says. */
  name: string;
  title: string;
  eyebrow: string;
  body: string;
  facts: string[];
  checks: TourCheck[];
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
  /** What the button to the second stop says. */
  next: string;
  chapters: TourChapter[];
}

function chapter(input: Pick<TourChapter, "id" | "kind" | "name" | "title" | "eyebrow" | "body" | "imageUrl"> & Partial<TourChapter>): TourChapter {
  return { facts: [], checks: [], problem: null, markers: [], focusSteps: [], source: null, outcome: "unresolved", ...input };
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
    id: run.runId, label: siteNameOf(run), next: "Walk through them",
    note: isExample(run) ? "Its mistakes are there on purpose" : `Checked on ${dateOf(run.startedAt)}`,
    chapters: [
      chapter({ id: "overview", kind: "overview", name: "Website", title: headline.title, eyebrow: "", body: headline.text, imageUrl: overviewUrl, markers: markersOn(overview) }),
      ...stops.map((problem, index) => {
        const own = markers.filter(({ problemId }) => problemId === problem.id);
        const shot = own[0]?.box.screenshot ?? captures.find(({ pageUrl }) => pageUrl === problem.findings[0]?.pageUrl)?.screenshot;
        const shown = own.filter(({ box }) => box.screenshot === shot);
        const isPath = IS_PATH.has(problem.kind);
        return chapter({
          id: problem.id, kind: isPath ? "interaction" : "finding", name: String(problem.number), title: problem.title, eyebrow: `Problem ${index + 1} of ${stops.length}`, body: problem.why,
          facts: problem.affected > 1 ? [placesOf(problem)] : [],
          problem, imageUrl: shot === undefined ? null : imageUrl(shot), markers: shown,
          focusSteps: isPath ? shown.map(({ box }, step) => ({ label: box.label, box, failed: step === shown.length - 1 })) : [],
        });
      }),
      ...(stops.length === 0 ? [] : [chapter({
        id: "summary", kind: "summary", name: "All fixes", title: problems.some(({ fix }) => fix !== null) ? "Every fix is below." : "The whole list is below.", eyebrow: "That was the last one",
        body: "Copy the changes one by one, or hand the whole list to a developer or a coding assistant.", imageUrl: overviewUrl, markers: markersOn(overview),
      })]),
    ],
  };
}

/** The way focus went, for a stop that shows it. */
const stepsOf = (walk: Walk, steps: WalkStep[]): TourFocusStep[] => steps.map((step) => ({ label: step.name || nameOfStep(step), box: boxOf(walk, step), failed: !step.inside }));

/** A walk through one AI repair, from what was broken to what came of it. */
export function repairTourModel(record: RepairRecord, imageUrl: (file: string) => string): TourModel {
  const { id, startedAt, before, diagnosis, tries, review, calls } = record;
  const pictureOf = (walk: Walk | null): string | null => (walk?.picture == null ? null : imageUrl(walk.picture.file));
  const broken = pictureOf(before);
  const end = before?.steps.at(-1);
  const presses = (before?.steps.length ?? 1) - 1;
  const result = resultOf(record);
  const accepted = record.state === "ACCEPTED";
  const last = tries.at(-1)?.walk ?? null;
  return {
    id, label: "AI repair of our practice shop", note: `Recorded on ${dateOf(startedAt)}`, next: "Follow it step by step",
    chapters: [
      chapter({
        id: "shop", kind: "overview", name: "The shop", title: "An AI writes the fix. Checks decide.", eyebrow: "", imageUrl: broken,
        body: "We broke this small shop on purpose and asked an AI model to repair it. The model explains and suggests. Whether a change works is up to a compiler and a real browser. This is the record of one repair.",
      }),
      ...(before === null || end === undefined ? [] : [chapter({
        id: "problem", kind: "interaction", name: "Problem", eyebrow: "What is broken", imageUrl: broken,
        title: "The Tab key leaves the open dialog.",
        body: `While the checkout dialog is open, everything behind it should be out of reach. But after ${presses} ${presses === 1 ? "press" : "presses"} of Tab, focus was on ${nameOfStep(end)} behind it. People who cannot see the screen get lost there without knowing it.`,
        markers: [boxOf(before, end)].flatMap((box) => (box === null ? [] : [{ problemId: "", box, number: 0 }])), focusSteps: stepsOf(before, before.steps),
      })]),
      ...(diagnosis === null ? [] : [chapter({
        id: "diagnosis", kind: "finding", name: "Diagnosis", eyebrow: "What the model makes of it", imageUrl: broken, title: quote(diagnosis.title), body: quote(diagnosis.cause),
        facts: [`${calls[0]?.model ?? "The model"}, in its own words. It was told which keys were pressed and what the browser saw, but it had not seen the code yet.`],
      })]),
      ...tries.map((own, index) => {
        const [changed] = own.diff === null ? [] : changedFiles(own.diff);
        return chapter({
          id: `change-${index + 1}`, kind: "finding", name: `Change ${index + 1}`, eyebrow: index === 0 ? "What the model suggests" : "What it suggests after that", title: titleOfTry(record, index), body: quote(own.summary),
          facts: own.refused === null ? [] : [own.refused], source: changed === undefined ? null : { path: changed.file, text: linesOf(changed) }, imageUrl: pictureOf(own.walk) ?? broken, outcome: passedAll(own) ? "verified" : "rejected",
          checks: own.checks.map(({ id: check, result: came, detail }) => ({ label: CHECK_NAMES[check], result: came, detail: came === "failed" ? detail?.split("\n")[0] ?? null : null })),
        });
      }),
      chapter({
        id: "result", kind: accepted ? "interaction" : "summary", name: "Result", eyebrow: "What came of it", title: result.title, body: result.text, outcome: accepted ? "verified" : "rejected",
        imageUrl: (accepted ? pictureOf(last) : null) ?? broken, focusSteps: accepted && last !== null ? stepsOf(last, roundOf(last)) : [],
        facts: accepted && review !== null ? ["Asked for a second opinion, the model agreed."] : [],
      }),
    ],
  };
}

/** Continuous, reversible chapter travel with a short hold at either end. */
export function tourSegment(progress: number, count: number, output = { from: 0, to: 0, mix: 0 }): { from: number; to: number; mix: number } {
  const bounded = Math.max(0, Math.min(Math.max(0, count - 1), Number.isFinite(progress) ? progress : 0));
  const from = Math.floor(bounded);
  const t = Math.max(0, Math.min(1, ((bounded - from) - 0.16) / 0.68));
  output.from = from; output.to = Math.min(count - 1, from + 1); output.mix = t * t * (3 - 2 * t);
  return output;
}
