import type { ExplorationEvent } from "@a11yforge/shared";

/** Turns the scanner's events into what the waiting screen shows. */

export type RowState = "waiting" | "running" | "done" | "failed" | "skipped";

export interface LiveRow {
  id: string;
  label: string;
  state: RowState;
  /** The newest thing this check reported. */
  message: string;
}

export interface LiveView {
  /** The page being checked, counting from 1. */
  page: number;
  /** The newest picture from the browser, and what had just happened. */
  picture: string | null;
  caption: string;
  rows: LiveRow[];
  /** The newest message that is worth reading out. */
  status: string;
}

const ROWS: { id: string; label: string; stages: ExplorationEvent["stage"][] }[] = [
  { id: "open", label: "Open the page", stages: ["opening", "exploring"] },
  { id: "rules", label: "Run the automated rules", stages: ["scanning"] },
  { id: "keyboard", label: "Use it with a keyboard", stages: ["interacting"] },
  { id: "fixes", label: "Try fixes and check again", stages: ["fixing"] },
];

/** A stream that reconnects sends everything again. */
export function addEvent(events: ExplorationEvent[], event: ExplorationEvent): ExplorationEvent[] {
  return events.some(({ eventId }) => eventId === event.eventId) ? events : [...events, event];
}

export function liveView(events: ExplorationEvent[]): LiveView {
  const page = Math.max(1, ...events.map((event) => event.page));
  const here = events.filter((event) => Math.max(1, event.page) === page);
  const finished = here.some(({ stage }) => stage === "reviewing" || stage === "done");
  const started = ROWS.map(({ stages }) => here.some(({ stage }) => stages.includes(stage)));
  const rows = ROWS.map(({ id, label, stages }, index): LiveRow => {
    const own = here.filter(({ stage }) => stages.includes(stage));
    const failed = own.find(({ status }) => status === "failed");
    // Opening ends when the first check begins; every other row says so itself.
    const ended = id === "open" ? started.slice(1).some(Boolean) || own.some(({ stage, status }) => stage === "exploring" && status === "passed") : own.some(({ status }) => status === "passed");
    const state = failed !== undefined ? "failed" : ended ? "done" : finished ? "skipped" : started[index] === true ? "running" : "waiting";
    return { id, label, state, message: failed?.message ?? (state === "running" ? own.at(-1)?.message ?? "" : "") };
  });
  const shot = events.filter(({ screenshot }) => screenshot !== null).at(-1);
  // What went wrong would be replaced before anyone can hear it, so it is said together with what comes next.
  const [before, latest] = [undefined, undefined, ...events.filter(({ step }) => !step)].slice(-2);
  const status = [before?.status === "failed" ? before.message : "", latest?.message ?? ""].join(" ").trim();
  return { page, picture: shot?.screenshot ?? null, caption: shot?.message ?? "", rows, status };
}
