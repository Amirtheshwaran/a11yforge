/** "25 December 2026", in the time zone of whoever reads it. */
export const dateOf = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { dateStyle: "long" });

/** "25 December 2026 at 12:00" */
export const timeOf = (iso: string): string => new Date(iso).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });

/** "on 25 December 2026", or from the first of these days to the last. */
export function daysOf(isos: string[]): string {
  const sorted = [...isos].sort();
  const [first, last] = [dateOf(sorted[0] ?? ""), dateOf(sorted.at(-1) ?? "")];
  return first === last ? `on ${first}` : `between ${first} and ${last}`;
}
