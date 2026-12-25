import type { Change, ExplorationRun, FixEdit, Problem } from "@a11yforge/shared";

/** The scan that ships with the app: a shop of our own, so its address says nothing to a visitor. */
const EXAMPLE = "example";
export const isExample = (run: Pick<ExplorationRun, "runId">): boolean => run.runId === EXAMPLE;

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const siteNameOf = (run: Pick<ExplorationRun, "runId" | "target">): string => (isExample(run) ? "Example: our practice shop" : hostOf(run.target.entryUrl));

/** What to say when fewer places are in the pictures than there are. They may be in a closed menu, or too small. */
export function unseenNote(affected: number, shown: number): string | null {
  const left = affected - shown;
  return shown === 0 || left <= 0 ? null : `${left} more ${left === 1 ? "place" : "places"} could not be shown in a picture.`;
}

export interface Showcase {
  problem: Problem;
  changes: Change[];
  /** What a screen reader says before and after, or else pictures of both. */
  heard: FixEdit["heard"];
  pictures: { before: string; after: string } | null;
}

/** For the home page: a problem whose fix anybody can hear, and one whose fix anybody can see. */
export function showcasesOf(problems: Problem[]): Showcase[] {
  const solved = problems.flatMap(({ fix, ...problem }) => (problem.status === "fixed" && fix !== null && fix.changes.length > 0 && fix.changes.length < 3 && fix.changes.every(({ words }) => words?.guessed !== true)
    ? [{ problem: { ...problem, fix }, changes: fix.changes }] : []));
  const heard = solved.flatMap((each) => each.changes.flatMap((change) => (change.heard === null ? [] : [{ ...each, heard: change.heard, pictures: null }])));
  const seen = solved.flatMap((each) => each.problem.findings.flatMap(({ fix }) => (fix?.images == null ? [] : [{ ...each, heard: null, pictures: fix.images }])));
  return [...heard.slice(0, 1), ...seen.slice(0, 1)];
}
