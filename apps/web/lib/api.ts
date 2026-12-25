import {
  ExampleScanListSchema,
  ExplorationEventSchema,
  ExplorationRunSchema,
  RepairListSchema,
  RepairRecordSchema,
  SourceStateSchema,
  type ApiHealth,
  type ExampleScan,
  type ExampleScanList,
  type ExplorationEvent,
  type ExplorationRun,
  type RepairRecord,
  type RepairSummary,
  type SourceState,
} from "@a11yforge/shared";
import { STATIC_DEMO } from "./site";

export type { ApiHealth, ExampleScan, ExampleScanList, ExplorationEvent, ExplorationRun };

export function apiBase(): string {
  const fromEnv = process.env["NEXT_PUBLIC_API_URL"];
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv.replace(/\/$/, "");
  return "http://127.0.0.1:3001";
}

/** The server answered, but not with what was asked for. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
  }
}

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(`${apiBase()}${path}${STATIC_DEMO ? ".json" : ""}`, { cache: "no-store" });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { error?: string };
      if (typeof body.error === "string" && body.error !== "") detail = body.error;
    } catch {
      /* keep status text */
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as unknown;
}

/** Deployment health: safe booleans only (never keys, paths, or env values). */
export async function fetchHealth(): Promise<ApiHealth | null> {
  if (STATIC_DEMO) return null;
  try {
    const body = (await getJson("/health")) as ApiHealth;
    if (
      typeof body !== "object" ||
      body === null ||
      (body as ApiHealth).status !== "ok" ||
      typeof (body as ApiHealth).modelConfigured !== "boolean"
    ) {
      return null;
    }
    return body as ApiHealth;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// AI repairs of the practice shop
// ---------------------------------------------------------------------------

/** The latest one first. */
export async function fetchRepairs(): Promise<RepairSummary[]> {
  return RepairListSchema.parse(await getJson("/runs")).runs;
}

/** "demo" is the recorded one. */
export async function fetchRepair(id: string): Promise<RepairRecord> {
  return RepairRecordSchema.parse(await getJson(`/runs/${encodeURIComponent(id)}`));
}

export const repairPictureSrc = (id: string, file: string): string => `${apiBase()}/runs/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(file)}`;

/** Starts a repair, or finds the one that is being made right now. */
export async function startRepair(passcode: string): Promise<string> {
  const res = await fetch(`${apiBase()}/runs`, { method: "POST", ...(passcode === "" ? {} : { headers: { "x-a11yforge-passcode": passcode } }) });
  const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
  if ((res.status === 202 || res.status === 409) && typeof body.runId === "string") return body.runId;
  throw new ApiError(res.status, body.error ?? "The server did not start a repair.");
}

// ---------------------------------------------------------------------------
// Checks of a website
// ---------------------------------------------------------------------------

export async function startExploration(url: string): Promise<string> {
  const res = await fetch(`${apiBase()}/explorations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
  if (res.status === 202 && typeof body.runId === "string") return body.runId;
  throw new Error(
    typeof body.error === "string" && body.error !== ""
      ? body.error
      : `Could not start the test (${res.status}).`,
  );
}

/** A scan without results: it is still running, or it never got that far. */
export interface UnfinishedScan {
  state: ExplorationRun["state"];
  entryUrl: string;
  error: string | null;
}

export async function fetchExploration(runId: string): Promise<ExplorationRun | UnfinishedScan> {
  const body = await getJson(`/explorations/${encodeURIComponent(runId)}`);
  return typeof body === "object" && body !== null && "target" in body ? ExplorationRunSchema.parse(body) : body as UnfinishedScan;
}

/** Follows a scan step by step until it ends. Returns how to stop following. */
export function subscribeExplorationEvents(runId: string, onEvent: (event: ExplorationEvent) => void, onEnd: () => void): () => void {
  const source = new EventSource(`${apiBase()}/explorations/${encodeURIComponent(runId)}/events`);
  source.onmessage = (message) => {
    try {
      const raw = JSON.parse(message.data as string) as unknown;
      if (typeof raw === "object" && raw !== null && "done" in raw) {
        source.close(); // It would reconnect and start again otherwise.
        onEnd();
      } else {
        onEvent(ExplorationEventSchema.parse(raw));
      }
    } catch { /* One unreadable step does not matter: the scan is also asked for its state. */ }
  };
  return () => source.close();
}

export async function cancelExploration(runId: string): Promise<void> {
  const res = await fetch(`${apiBase()}/explorations/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`Could not cancel (${res.status}).`);
}

/** Saved example scans for the home page gallery; empty when none are seeded or the API is down. */
export async function fetchExamples(): Promise<ExampleScanList> {
  if (STATIC_DEMO) return { generatedAt: null, examples: [] };
  try {
    return ExampleScanListSchema.parse(await getJson("/examples"));
  } catch {
    return { generatedAt: null, examples: [] };
  }
}

/** Absolute API URL for an exploration screenshot artifact. */
export function explorationShotSrc(runId: string, name: string): string {
  return `${apiBase()}/explorations/${encodeURIComponent(runId)}/screenshots/${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// The code of a website that was scanned
// ---------------------------------------------------------------------------

export async function fetchSource(runId: string): Promise<SourceState> {
  return SourceStateSchema.parse(await getJson(`/explorations/${encodeURIComponent(runId)}/source`));
}

/** Starts looking for the problems of a scan in a public Git repository. */
export async function readSource(runId: string, address: string): Promise<void> {
  const res = await fetch(`${apiBase()}/explorations/${encodeURIComponent(runId)}/source`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  if (res.status === 202) return;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(typeof body.error === "string" && body.error !== "" ? body.error : `The repository could not be read (${res.status}).`);
}
