import {
  ExampleScanListSchema,
  ExplorationEventSchema,
  ExplorationRunSchema,
  LiveRunEventSchema,
  LiveRunStatusSchema,
  RunViewModelSchema,
  type ApiHealth,
  type ExampleScan,
  type ExampleScanList,
  type ExplorationEvent,
  type ExplorationRun,
  type LiveRunEvent,
  type LiveRunStatus,
  type RunSummary,
  type RunViewModel,
} from "@a11yforge/shared";
import { STATIC_DEMO } from "./site";

export type { ApiHealth, ExampleScan, ExampleScanList, ExplorationEvent, ExplorationRun, LiveRunEvent, LiveRunStatus, RunSummary, RunViewModel };

export function apiBase(): string {
  const fromEnv = process.env["NEXT_PUBLIC_API_URL"];
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv.replace(/\/$/, "");
  return "http://127.0.0.1:3001";
}

/** The server answered, but not with what was asked for. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(`${status} ${detail}`);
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

export async function fetchRuns(): Promise<RunSummary[]> {
  const body = (await getJson("/runs")) as { runs: RunSummary[] };
  if (!Array.isArray(body.runs)) throw new Error("malformed /runs response");
  return body.runs;
}

export async function fetchRun(runId: string): Promise<RunViewModel> {
  if (runId === "demo") {
    return RunViewModelSchema.parse(await getJson("/runs/demo"));
  }
  return RunViewModelSchema.parse(
    await getJson(`/runs/${encodeURIComponent(runId)}`),
  );
}

export async function fetchArtifactText(url: string): Promise<string> {
  const res = await fetch(`${apiBase()}${url}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`artifact unavailable (${res.status})`);
  return res.text();
}

/** Absolute API URL for an opaque artifact path (img tags need this). */
export function artifactSrc(url: string): string {
  return `${apiBase()}${url}`;
}

/**
 * Download a run artifact (e.g. a repair patch) via the real artifact
 * endpoint. Uses a blob + object URL so the file downloads with a real
 * filename even cross-origin (the `download` attribute alone is ignored
 * across origins). Throws on non-2xx so callers can render the failure.
 */
export async function downloadArtifact(url: string, filename: string): Promise<void> {
  const res = await fetch(`${apiBase()}${url}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`artifact unavailable (${res.status})`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // Revoke on the next tick so the download has started.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

export interface StartRunResult {
  runId: string;
  alreadyRunning: boolean;
}

/**
 * Start one autonomous repair run. 409 means a run is already active.
 * `passcode` is sent only when the server requires one (see `/health`).
 */
export async function startRun(passcode?: string): Promise<StartRunResult> {
  const res = await fetch(`${apiBase()}/runs`, {
    method: "POST",
    ...(passcode !== undefined && passcode !== ""
      ? { headers: { "x-a11yforge-passcode": passcode } }
      : {}),
  });
  const body = (await res.json().catch(() => ({}))) as {
    runId?: string;
    error?: string;
  };
  if (res.status === 202 && typeof body.runId === "string") {
    return { runId: body.runId, alreadyRunning: false };
  }
  if (res.status === 409 && typeof body.runId === "string") {
    return { runId: body.runId, alreadyRunning: true };
  }
  throw new Error(
    typeof body.error === "string" && body.error !== ""
      ? `${res.status} ${body.error}`
      : `Could not start run (${res.status}).`,
  );
}

export async function fetchRunStatus(runId: string): Promise<LiveRunStatus> {
  return LiveRunStatusSchema.parse(await getJson(`/runs/${encodeURIComponent(runId)}/status`));
}

/** Subscribe to a run's Server-Sent Event stream. Returns an unsubscribe fn. */
export function subscribeRunEvents(
  runId: string,
  onEvent: (event: LiveRunEvent) => void,
  onError: () => void,
): () => void {
  const source = new EventSource(`${apiBase()}/runs/${encodeURIComponent(runId)}/events`);
  source.onmessage = (message) => {
    try {
      onEvent(LiveRunEventSchema.parse(JSON.parse(message.data as string) as unknown));
    } catch {
      /* ignore one malformed frame; the status poll still converges */
    }
  };
  source.onerror = () => {
    onError();
  };
  return () => {
    source.close();
  };
}

/** Short display form of a run id for selectors. */
export function shortRunId(runId: string): string {
  return runId.length > 24 ? runId.slice(0, 24) + "…" : runId;
}

// ---------------------------------------------------------------------------
// Universal exploration client (Phase 8 product experience)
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
// Source connection client (Phase 9 product experience)
// ---------------------------------------------------------------------------

export interface SourceConnectionState {
  sourceId: string;
  state: "CONNECTING" | "CONNECTED" | "FAILED";
  error: string | null;
  runId: string | null;
  findingId: string | null;
  target: {
    sourceId: string;
    kind: string;
    revision: string;
    connectedAt: string;
  } | null;
  inventory: {
    fileCount: number;
    directoryCount: number;
    totalBytes: number;
    manifestFiles: string[];
    lockfiles: string[];
    scripts: { name: string; command: string; source: string }[];
    likelySourceDirs: string[];
  } | null;
  profile: {
    adapter: string;
    installCommand: { command: string; source: string } | null;
    buildCommand: { command: string; source: string } | null;
    startCommand: { command: string; source: string } | null;
    testCommands: { command: string; source: string }[];
    packageManager: string;
    workingDirectory: string;
    confidence: string;
    explanation: string;
  } | null;
}

export interface SourceTraceView {
  traceId: string;
  sourceId: string;
  findingId: string;
  status: "FOUND" | "AMBIGUOUS" | "NOT_FOUND";
  reason: string;
  searchTerms: string[];
  candidates: {
    filePath: string;
    score: number;
    matchedTerms: string[];
    matchCount: number;
    matchReasons: string[];
    snippets: {
      filePath: string;
      startLine: number;
      endLine: number;
      content: string;
      matchedTerms: string[];
    }[];
  }[];
}

/** Connect a public Git repository. 403 means a local path was supplied. */
export async function connectSourceRepo(args: {
  gitUrl: string;
  runId?: string;
  findingId?: string;
}): Promise<string> {
  const res = await fetch(`${apiBase()}/sources/connect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = (await res.json().catch(() => ({}))) as {
    sourceId?: string;
    error?: string;
  };
  if (res.status === 202 && typeof body.sourceId === "string") return body.sourceId;
  throw new Error(
    typeof body.error === "string" && body.error !== ""
      ? body.error
      : `Could not connect source (${res.status}).`,
  );
}

export async function fetchSourceConnection(
  sourceId: string,
): Promise<SourceConnectionState> {
  return (await getJson(`/sources/${encodeURIComponent(sourceId)}`)) as SourceConnectionState;
}

export async function fetchSourceTrace(sourceId: string): Promise<SourceTraceView | null> {
  try {
    return (await getJson(
      `/sources/${encodeURIComponent(sourceId)}/trace`,
    )) as SourceTraceView;
  } catch {
    return null;
  }
}
