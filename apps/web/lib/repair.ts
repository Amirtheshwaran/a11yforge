import { passedAll, type ElementHighlight, type ModelCall, type RepairCheckId, type RepairRecord, type Walk, type WalkStep } from "@a11yforge/shared";

/** What the page about an AI repair says, made from the record of the repair and from nothing else. */

export const CHECK_NAMES: Record<RepairCheckId, string> = {
  compiles: "The compiler accepts the code",
  builds: "The shop can be built",
  keyboard: "Tab stays in the dialog",
  backwards: "Shift+Tab stays in the dialog",
  rules: "The automated rules find nothing new",
};

export const QUESTIONS: Record<ModelCall["purpose"], string> = {
  diagnosis: "What is wrong here?",
  change: "How would you change the code?",
  "second change": "That did not pass. How else?",
  review: "Does this change solve it?",
};

export const quote = (text: string): string => `“${text}”`;

/** Where a step is on the picture of its walk. Null when nobody measured it. */
export function boxOf({ picture }: Walk, step: WalkStep): ElementHighlight | null {
  if (picture === null || step.box === null) return null;
  return { ...step.box, viewportWidth: picture.width, viewportHeight: picture.height, screenshot: picture.file, label: step.name, selector: step.selector };
}

/** A walk that stays in the dialog visits the same places again and again. This is once around. */
export function roundOf({ steps }: Walk): WalkStep[] {
  const back = steps.findIndex(({ selector }, index) => index > 0 && selector === steps[0]?.selector);
  return back === -1 ? steps : steps.slice(0, back + 1);
}

/** Whether the checks of a change are still at work, and nothing speaks against it so far. */
export function isBeingChecked({ state, tries }: RepairRecord, index: number): boolean {
  const own = tries[index];
  return state === "RUNNING" && own !== undefined && own.refused === null && !passedAll(own) && !own.checks.some(({ result }) => result === "failed");
}

export function titleOfTry(record: RepairRecord, index: number): string {
  const { refused, checks } = record.tries[index] ?? { refused: null, checks: [] };
  const became = refused !== null ? "could not be made"
    : passedAll({ refused, checks }) ? "passed every check"
      : checks.some(({ result }) => result === "failed") ? "did not pass"
        : isBeingChecked(record, index) ? "is being checked" : "was not checked to the end";
  return `The ${index === 0 ? "first" : "second"} change ${became}.`;
}

const UNCHANGED = "The shop stays as it was.";

/** How a repair ended. */
export function resultOf({ state, error, tries, review }: RepairRecord): { title: string; text: string } {
  const last = tries.at(-1);
  if (state === "FAILED") return { title: "The repair broke off.", text: error ?? UNCHANGED };
  if (state === "ACCEPTED" && last !== undefined) {
    const measured = last.checks.filter(({ id }) => id === "keyboard" || id === "backwards").flatMap(({ detail }) => detail ?? []);
    return { title: "Now Tab stays in the dialog.", text: measured.join(" ") };
  }
  if (review !== null) return { title: "The model turned the change down.", text: `It had passed every check. Asked for a second opinion, the model said: ${quote(review.summary)} ${UNCHANGED}` };
  return { title: tries.length === 1 ? "The change was not good enough." : "Neither change was good enough.", text: `A change that fails one check is not used, however good it sounds. ${UNCHANGED}` };
}

export interface ChangedFile {
  file: string;
  /** Lines that belong together. "cut" stands for unchanged lines that were left out. */
  runs: { kind: "same" | "added" | "removed" | "cut"; text: string }[];
}

const KINDS = { " ": "same", "+": "added", "-": "removed" } as const;

/** A change as a list of files, without what only a tool needs and without the space that every line starts with. */
export function changedFiles(diff: string): ChangedFile[] {
  const files: { file: string; lines: { kind: ChangedFile["runs"][number]["kind"]; text: string }[] }[] = [];
  let [oldLeft, newLeft] = [0, 0];
  for (const line of diff.split("\n")) {
    const lines = files.at(-1)?.lines;
    const kind = KINDS[line[0] as keyof typeof KINDS] as (typeof KINDS)[keyof typeof KINDS] | undefined;
    if (lines !== undefined && kind !== undefined && (oldLeft > 0 || newLeft > 0)) {
      lines.push({ kind, text: line.slice(1) });
      if (kind !== "added") oldLeft -= 1;
      if (kind !== "removed") newLeft -= 1;
      continue;
    }
    if (line.startsWith("+++ ")) files.push({ file: line.slice(4).replace(/^b\//, ""), lines: [] });
    const part = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (part === null) continue;
    [oldLeft, newLeft] = [Number(part[1] ?? 1), Number(part[2] ?? 1)];
    if (lines !== undefined && lines.length > 0) lines.push({ kind: "cut", text: "" });
  }
  return files.map(({ file, lines }) => {
    const least = Math.min(...lines.filter(({ text }) => text.trim() !== "").map(({ text }) => text.length - text.trimStart().length));
    const runs: ChangedFile["runs"] = [];
    for (const { kind, text } of lines) {
      const own = text.slice(Number.isFinite(least) ? least : 0);
      const last = runs.at(-1);
      if (last !== undefined && last.kind === kind) last.text += `\n${own}`;
      else runs.push({ kind, text: own });
    }
    return { file, runs };
  });
}

const SIGNS = { same: " ", added: "+", removed: "-", cut: "…" } as const;

/** The same lines as plain text, for the picture of the code. */
export const linesOf = ({ runs }: ChangedFile): string => runs.map(({ kind, text }) => text.split("\n").map((line) => `${SIGNS[kind]} ${line}`.trimEnd()).join("\n")).join("\n");
