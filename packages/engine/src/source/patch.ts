export interface Replacement { start: number; end: number; text: string }

const CONTEXT = 3;

/**
 * The changes to one file, as `git apply` reads them. There is no "diff --git" line: with it,
 * Git takes the names from the top of the repository, and in any other folder it changes nothing
 * and says that all went well.
 */
export function unifiedDiff(file: string, source: string, replacements: Replacement[]): string {
  const sorted = [...replacements].sort((a, b) => a.start - b.start);
  const lines = source.split("\n");
  const starts: number[] = [];
  lines.reduce((offset, line) => { starts.push(offset); return offset + line.length + 1; }, 0);
  const lineAt = (offset: number): number => { const next = starts.findIndex((start) => start > offset); return (next < 0 ? starts.length : next) - 1; };

  // Whole lines that change. Two changes on one line are one of these.
  const blocks: { from: number; to: number; edits: Replacement[] }[] = [];
  for (const edit of sorted) {
    const [from, to] = [lineAt(edit.start), lineAt(Math.max(edit.start, edit.end - 1))];
    const previous = blocks.at(-1);
    if (previous !== undefined && from <= previous.to) { previous.to = Math.max(previous.to, to); previous.edits.push(edit); }
    else blocks.push({ from, to, edits: [edit] });
  }
  const changes = blocks.map(({ from, to, edits }) => {
    const base = starts[from] ?? 0;
    const text = edits.reduceRight((all, edit) => all.slice(0, edit.start - base) + edit.text + all.slice(edit.end - base), lines.slice(from, to + 1).join("\n"));
    let [first, old, now] = [from, lines.slice(from, to + 1), text.split("\n")];
    while (old.length > 0 && now.length > 0 && old[0] === now[0]) { first += 1; old = old.slice(1); now = now.slice(1); }
    while (old.length > 0 && now.length > 0 && old.at(-1) === now.at(-1)) { old = old.slice(0, -1); now = now.slice(0, -1); }
    return { first, old, now };
  });

  const endsWithNewline = lines.at(-1) === "";
  const count = endsWithNewline ? lines.length - 1 : lines.length;
  const show = (sign: string, line: string, isLast: boolean): string => `${sign}${line}\n${isLast && !endsWithNewline ? "\\ No newline at end of file\n" : ""}`;
  let [hunks, shift] = ["", 0];
  for (let i = 0; i < changes.length;) {
    const group = [changes[i]].filter((change) => change !== undefined);
    for (i += 1; i < changes.length; i += 1) {
      const [last, next] = [group.at(-1), changes[i]];
      if (last === undefined || next === undefined || next.first - (last.first + last.old.length) > CONTEXT * 2) break;
      group.push(next);
    }
    const [head, tail] = [group[0], group.at(-1)];
    if (head === undefined || tail === undefined) break;
    const from = Math.max(0, head.first - CONTEXT);
    const to = Math.min(count, tail.first + tail.old.length + CONTEXT);
    let [body, at, oldCount, newCount] = ["", from, 0, 0];
    const keep = (until: number): void => { for (; at < until; at += 1) { body += show(" ", lines[at] ?? "", at === count - 1); oldCount += 1; newCount += 1; } };
    for (const { first, old, now } of group) {
      keep(first);
      const reachesEnd = first + old.length === count;
      old.forEach((line, index) => { body += show("-", line, reachesEnd && index === old.length - 1); });
      now.forEach((line, index) => { body += show("+", line, reachesEnd && index === now.length - 1); });
      at += old.length; oldCount += old.length; newCount += now.length;
    }
    keep(to);
    hunks += `@@ -${from + 1},${oldCount} +${from + 1 + shift},${newCount} @@\n${body}`;
    shift += newCount - oldCount;
  }
  const end = /\s/.test(file) ? "\t" : ""; // Where a name with spaces ends.
  return `--- a/${file}${end}\n+++ b/${file}${end}\n${hunks}`;
}
