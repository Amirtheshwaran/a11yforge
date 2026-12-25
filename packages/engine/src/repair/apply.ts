import type { RepairEdit } from "@a11yforge/shared";
import { unifiedDiff, type Replacement } from "../source/patch.js";

/** Makes the changes that a model proposed: all of them or none, and only where it is clear what is meant. */

/** Why a change was not made, in words for everyone and for the model. */
export class RefusedChange extends Error {}

/** With these, the compiler stops looking, and its check would say nothing. */
const SILENCES_THE_COMPILER = /\bas\s+any\b|:\s*any\b|<\s*any\s*>|@ts-(?:ignore|expect-error|nocheck)|eslint-disable/;

/** `files` is the code that the model was shown. */
export function applyEdits(files: ReadonlyMap<string, string>, edits: RepairEdit[]): { files: Map<string, string>; diff: string } {
  const replacements = new Map<string, Replacement[]>();
  for (const { filePath, originalText, replacementText } of edits) {
    const source = files.get(filePath);
    if (source === undefined) throw new RefusedChange(`It changes ${filePath}, which the model was not shown.`);
    const start = originalText.trim() === "" ? -1 : source.indexOf(originalText);
    if (start < 0) throw new RefusedChange(`The text to replace is not in ${filePath}.`);
    if (source.includes(originalText, start + 1)) throw new RefusedChange(`The text to replace is in ${filePath} more than once, so it is not clear which place is meant.`);
    if (replacementText === originalText) throw new RefusedChange(`It changes nothing in ${filePath}.`);
    const silenced = SILENCES_THE_COMPILER.exec(replacementText)?.[0];
    if (silenced !== undefined && !SILENCES_THE_COMPILER.test(originalText)) throw new RefusedChange(`It switches off the compiler's check with "${silenced.trim()}".`);
    const end = start + originalText.length;
    const others = replacements.get(filePath) ?? [];
    if (others.some((other) => start < other.end && other.start < end)) throw new RefusedChange(`Two of its changes are for the same place in ${filePath}.`);
    replacements.set(filePath, [...others, { start, end, text: replacementText }]);
  }
  const changed = new Map<string, string>();
  let diff = "";
  for (const [file, parts] of replacements) {
    const source = files.get(file) ?? "";
    diff += unifiedDiff(file, source, parts);
    changed.set(file, [...parts].sort((a, b) => b.start - a.start).reduce((text, { start, end, text: now }) => text.slice(0, start) + now + text.slice(end), source));
  }
  return { files: changed, diff };
}
