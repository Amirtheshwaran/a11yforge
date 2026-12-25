export interface CodePart {
  text: string;
  /** "cut" stands for unchanged code that was left out to keep the line short. */
  kind: "same" | "changed" | "cut";
}

const EDGE = /[\s<>;{}]/;
const LONGEST_SAME = 130;

function shorten(text: string): CodePart[] {
  if (text === "") return [];
  if (text.length <= LONGEST_SAME) return [{ text, kind: "same" }];
  return [{ text: text.slice(0, 60), kind: "same" }, { text: " … ", kind: "cut" }, { text: text.slice(-40), kind: "same" }];
}

/** What is different between two versions of one tag or rule, in whole words. */
export function diffOf(before: string, after: string): { before: CodePart[]; after: CodePart[] } {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;

  const middle = (code: string): string => code.slice(start, code.length - end);
  const isOpen = (character: string | undefined): boolean => character !== undefined && !EDGE.test(character);
  while (isOpen(before[start - 1]) && (isOpen(middle(before)[0]) || isOpen(middle(after)[0]))) start -= 1;
  while (end > 0 && isOpen(before.at(-end)) && (isOpen(middle(before).at(-1)) || isOpen(middle(after).at(-1)))) end -= 1;

  const partsOf = (code: string): CodePart[] => {
    const text = middle(code);
    return [...shorten(code.slice(0, start)), ...(text === "" ? [] : [{ text, kind: "changed" as const }]), ...shorten(code.slice(code.length - end))];
  };
  return { before: partsOf(before), after: partsOf(after) };
}
