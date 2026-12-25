import type { ExplorationRun, SourcePlace, SourceReport } from "@a11yforge/shared";
import { hostOf, type Problem } from "./problems.ts";

/** What the results page says about the code of the website, once it has been read. */

const count = (number: number, one: string, several: string): string => `${number} ${number === 1 ? one : several}`;

/** Where one problem is in the code. Null when it was not looked for. */
export const inCodeOf = (report: SourceReport | null, { kind }: Pick<Problem, "kind">): SourceReport["problems"][number] | null =>
  report?.problems.find(({ problem }) => problem === kind) ?? null;

export function codeHeadlineOf({ problems }: Pick<SourceReport, "problems">): { title: string; text: string } {
  const [all, found] = [problems.length, problems.filter(({ places }) => places.length > 0).length];
  if (found === 0) {
    return { title: "These problems are not in this code.", text: "Is it the code of the site that was checked? The pages may also come from another project, a package or a content system." };
  }
  const places = problems.flatMap((problem) => problem.places);
  const ready = places.filter(({ changed }) => changed !== null).length;
  const byHand = places.length - ready;
  return {
    title: found < all ? `${found} of ${all} problems are in this code.` : all === 1 ? "The problem is in this code." : all === 2 ? "Both problems are in this code." : `All ${all} problems are in this code.`,
    text: [
      ready > 0 ? `${count(ready, "change is", "changes are")} ready to use.` : "",
      byHand > 0 ? `${count(byHand, "place has", "places have")} to be changed by hand.` : "",
    ].filter((part) => part !== "").join(" "),
  };
}

export type Guess = SourcePlace & { words: NonNullable<SourcePlace["words"]> };

/** Words in the changes that did not come from the page, so a person has to read them. */
export function guessesIn({ problems }: Pick<SourceReport, "problems">): Guess[] {
  const guesses = problems.flatMap(({ places }) => places).filter((place): place is Guess => place.changed !== null && place.words?.guessed === true);
  return [...new Map(guesses.map((guess) => [`${guess.file}:${guess.line} ${guess.words.text}`, guess])).values()];
}

export function placeNoteOf({ changed, note, sure }: Pick<SourcePlace, "changed" | "note" | "sure">, { fix }: { fix: Pick<NonNullable<Problem["fix"]>, "language" | "code"> | null }): string {
  const why = note !== "" || changed !== null ? note
    : fix?.language === "js" && fix.code !== "" ? "The fix is the script above, not a change to this line."
      : "A person has to decide what to change here.";
  return [why, sure ? "" : "This may be another place that looks the same."].filter((part) => part !== "").join(" ");
}

export const patchNameOf = (run: Pick<ExplorationRun, "target">): string => `accessibility-fixes-${hostOf(run.target.entryUrl).replace(/[^a-z0-9.-]+/gi, "-")}.patch`;

/** For code that is not public. Nothing in the address can be read as a command. */
export function commandFor(run: { target: Pick<ExplorationRun["target"], "entryUrl"> }): string {
  const url = run.target.entryUrl.replace(/[$`"\\!]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `pnpm explore -- --url "${url}" --source path/to/the/code`;
}
