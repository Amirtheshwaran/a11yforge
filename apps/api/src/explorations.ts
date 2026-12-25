import { randomUUID } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import {
  ExampleScanListSchema,
  ExplorationEventSchema,
  ExplorationRunSchema,
  isAllowedExplorationArtifactName,
  type ExampleScanList,
  type ExplorationEvent,
  type ExplorationRun,
} from "@a11yforge/shared";
import {
  runExploration,
  TargetRejectedError,
  validateTargetUrl,
  type RunExplorationOptions,
} from "@a11yforge/engine";
import { isPrivateTargetsAllowed } from "@a11yforge/engine";
import { bundledDir, dataDir, runsDir } from "./folders.js";
import type { ApiLimits } from "./rate-limit.js";

/**
 * Phase 8 — universal exploration API.
 *
 * - `POST /explorations { url, maxPages? }` validates the URL (SSRF-safe),
 *   starts a deterministic browser exploration, and returns immediately
 *   with `{ runId, status: "running" }`.
 * - `GET /explorations/:runId` returns the run (partial while running).
 * - `GET /explorations/:runId/events` streams each step over SSE, with the
 *   name of every picture as soon as it is taken, and ends with the scan.
 * - `GET /explorations/:runId/screenshots/:name` serves allow-listed
 *   artifacts only (png/json, no traversal).
 * - `POST /explorations/:runId/cancel` stops future navigation/probes and
 *   releases the browser.
 * - `GET /examples` lists saved home-page scans from `<data dir>/examples.json`
 *   (written by `deploy/seed-examples.mjs`), keeping only runs whose evidence
 *   is still on disk. Empty on a host that was never seeded.
 *
 * Zero model calls on every route. Recorded repair-demo data never appears
 * here: a live failure is reported honestly, never backfilled.
 */

type ExplorationRunner = (options: RunExplorationOptions) => Promise<ExplorationRun>;

let explorationRunner: ExplorationRunner = (options) => runExploration(options);

/** Test-only override: run the route with a stubbed engine. */
export function setExplorationRunnerForTests(runner: ExplorationRunner | null): void {
  explorationRunner = runner ?? ((options) => runExploration(options));
}

/** The last message of a stream: nothing more will come. */
const STREAM_END = { done: true } as const;
type StreamMessage = ExplorationEvent | typeof STREAM_END;

interface ExplorationRecord {
  runId: string;
  entryUrl: string;
  runsDir: string;
  state: "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  run: ExplorationRun | null;
  error: string | null;
  events: ExplorationEvent[];
  listeners: Set<(message: StreamMessage) => void>;
  controller: AbortController;
  finishedAt: string | null;
}

const records = new Map<string, ExplorationRecord>();

/** Test-only reset of the in-memory exploration registry. */
export function clearExplorationsForTests(): void {
  records.clear();
}

const MAX_CONCURRENT_EXPLORATIONS = 3;
const MAX_FINISHED_IN_MEMORY = 20;

/** Finished scans can be read from disk again, so only the latest stay in memory. */
function forgetOldScans(): void {
  const finished = [...records.values()].filter((record) => record.state !== "RUNNING");
  for (const { runId } of finished.slice(0, -MAX_FINISHED_IN_MEMORY)) records.delete(runId);
}

/** A finished scan can be read again after a restart. A running one is lost with its browser. */
async function readSavedScan(runsDir: string, runId: string): Promise<ExplorationRun | null> {
  try {
    const { success, data } = ExplorationRunSchema.safeParse(JSON.parse(await readFile(join(runsDir, runId, "exploration.json"), "utf8")));
    return success && data.runId === runId && data.state !== "RUNNING" ? data : null;
  } catch {
    return null;
  }
}

/** Looks in memory, then among the saved scans, then among the ones that ship with the app. */
async function findRecord(runId: string): Promise<ExplorationRecord | undefined> {
  const active = records.get(runId);
  if (active !== undefined) return active;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId)) return undefined;
  for (const folder of [runsDir(), bundledDir("scans")]) {
    const run = folder === null ? null : await readSavedScan(folder, runId);
    if (folder === null || run === null) continue;
    const record: ExplorationRecord = {
      runId, entryUrl: run.target.entryUrl, runsDir: folder, state: run.state,
      run, error: run.error, events: [], listeners: new Set(),
      controller: new AbortController(), finishedAt: run.finishedAt,
    };
    records.set(runId, record);
    forgetOldScans();
    return record;
  }
  return undefined;
}

/** For the routes that work with the result of a scan. */
export async function findFinishedScan(runId: string): Promise<{ run: ExplorationRun; directory: string; bundled: boolean } | null> {
  const record = await findRecord(runId);
  if (record === undefined || record.state === "RUNNING" || record.run === null) return null;
  return { run: record.run, directory: join(record.runsDir, record.runId), bundled: record.runsDir === bundledDir("scans") };
}

/** The seeded example gallery, limited to runs whose saved evidence still exists. */
async function readExamples(): Promise<ExampleScanList> {
  let list: ExampleScanList;
  try {
    const parsed = ExampleScanListSchema.safeParse(JSON.parse(await readFile(join(dataDir(), "examples.json"), "utf8")));
    if (!parsed.success) return { generatedAt: null, examples: [] };
    list = parsed.data;
  } catch { return { generatedAt: null, examples: [] }; }
  const folder = runsDir();
  const present = await Promise.all(list.examples.map((example) =>
    access(join(folder, example.runId, "exploration.json")).then(() => true, () => false)));
  return { generatedAt: list.generatedAt, examples: list.examples.filter((_example, index) => present[index]) };
}

function runningCount(): number {
  let count = 0;
  for (const record of records.values()) {
    if (record.state === "RUNNING") count += 1;
  }
  return count;
}

function sanitizeMessage(message: string): string {
  // Strip control characters without a control-character regex (lint-safe).
  const cleaned = Array.from(message)
    .map((char) => {
      const code = char.codePointAt(0) ?? 32;
      return code < 32 || code === 127 ? " " : char;
    })
    .join("");
  return cleaned.slice(0, 500).trim();
}

function appendEvent(record: ExplorationRecord, incoming: Pick<ExplorationEvent, "stage" | "status" | "message"> & Partial<ExplorationEvent>): void {
  const sequence = record.events.length;
  const candidate = {
    ...incoming,
    eventId: `${record.runId}-${sequence}`,
    runId: record.runId,
    sequence,
    timestamp: new Date().toISOString(),
    message: sanitizeMessage(incoming.message),
  };
  const parsed = ExplorationEventSchema.safeParse(candidate);
  if (!parsed.success) return;
  record.events.push(parsed.data);
  for (const listener of record.listeners) {
    listener(parsed.data);
  }
}

function publicRun(record: ExplorationRecord): ExplorationRun | Pick<ExplorationRecord, "runId" | "state" | "entryUrl" | "error"> {
  if (record.run !== null) return record.run;
  const { runId, state, entryUrl, error } = record;
  return { runId, state, entryUrl, error };
}

export function registerExplorationRoutes(app: FastifyInstance, limits: ApiLimits): void {
  app.get("/examples", async (_request, reply) => reply.send(await readExamples()));

  app.post<{ Body: { url?: unknown; maxPages?: unknown } }>("/explorations", async (request, reply) => {
    const { url, maxPages } = request.body ?? {};
    if (typeof url !== "string" || url.trim() === "") {
      return reply.status(400).send({ error: "Enter a website address to check." });
    }
    let pages = 3;
    if (maxPages !== undefined) {
      if (!Number.isInteger(maxPages) || (maxPages as number) < 1 || (maxPages as number) > 25) {
        return reply.status(400).send({ error: "maxPages must be a whole number from 1 to 25." });
      }
      pages = maxPages as number;
    }
    if (runningCount() >= MAX_CONCURRENT_EXPLORATIONS) {
      return reply.status(429).send({ error: "Too many checks are running right now. Try again in a minute." });
    }
    const clientLimit = limits.scansPerClient.hit(request.ip);
    if (!clientLimit.allowed) {
      reply.header("retry-after", String(clientLimit.retryAfterSeconds));
      return reply.status(429).send({
        error: "You have started as many checks as this server allows in an hour. Try again later.",
      });
    }
    const allowPrivate = isPrivateTargetsAllowed();
    try {
      await validateTargetUrl(url, { allowPrivate });
    } catch (error) {
      const message =
        error instanceof TargetRejectedError ? error.message : "That address cannot be checked.";
      return reply.status(400).send({ error: message });
    }

    const runId = `exp-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const record: ExplorationRecord = {
      runId,
      entryUrl: url,
      runsDir: runsDir(),
      state: "RUNNING",
      run: null,
      error: null,
      events: [],
      listeners: new Set(),
      controller: new AbortController(),
      finishedAt: null,
    };
    records.set(runId, record);

    void explorationRunner({
      runId,
      entryUrl: url,
      policy: { maxPages: pages },
      runsDir: record.runsDir,
      allowPrivate,
      signal: record.controller.signal,
      onProblem: (err) => app.log.error({ err, runId }, "a scan had a problem"),
      emit: (event) => {
        appendEvent(record, event);
      },
    })
      .then((run) => {
        record.run = run;
        record.state = run.state === "RUNNING" ? "COMPLETED" : run.state;
        record.finishedAt = run.finishedAt;
      })
      .catch((error: unknown) => {
        app.log.error({ err: error, runId }, "the scanner crashed");
        record.state = "FAILED";
        record.error = "The scanner stopped unexpectedly. Please try again.";
        record.finishedAt = new Date().toISOString();
        appendEvent(record, { stage: "done", status: "failed", message: record.error });
      })
      .finally(() => {
        for (const listener of record.listeners) listener(STREAM_END);
        forgetOldScans();
      });

    return reply.status(202).send({ runId, status: "running" });
  });

  app.get<{ Params: { runId: string } }>("/explorations/:runId", async (request, reply) => {
    const record = await findRecord(request.params.runId);
    if (record === undefined) {
      return reply.status(404).send({ error: "There is no such check." });
    }
    return reply.send(publicRun(record));
  });

  app.get<{ Params: { runId: string } }>("/explorations/:runId/events", async (request, reply) => {
    const record = await findRecord(request.params.runId);
    if (record === undefined) {
      return reply.status(404).send({ error: "There is no such check." });
    }
    // Hijacked raw stream: reply headers are never flushed otherwise,
    // so write the full head here (including CORS for the browser client).
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "access-control-allow-origin": "*",
    });
    const send = (message: StreamMessage): void => {
      reply.raw.write(`data: ${JSON.stringify(message)}\n\n`);
      if (message === STREAM_END) reply.raw.end();
    };
    for (const event of record.events) send(event);
    if (record.state !== "RUNNING") return send(STREAM_END);
    record.listeners.add(send);
    request.raw.on("close", () => {
      record.listeners.delete(send);
    });
  });

  app.get<{ Params: { runId: string; name: string } }>(
    "/explorations/:runId/screenshots/:name",
    async (request, reply) => {
      const record = await findRecord(request.params.runId);
      if (record === undefined) {
        return reply.status(404).send({ error: "There is no such check." });
      }
      const { name } = request.params;
      if (!isAllowedExplorationArtifactName(name)) {
        return reply.status(404).send({ error: "There is no such picture." });
      }
      const filePath = join(record.runsDir, record.runId, name);
      let body: Buffer;
      try {
        body = await readFile(filePath);
      } catch {
        return reply.status(404).send({ error: "There is no such picture." });
      }
      const contentType = name.endsWith(".png") ? "image/png" : "application/json";
      return reply.header("content-type", contentType).send(body);
    },
  );

  app.post<{ Params: { runId: string } }>("/explorations/:runId/cancel", async (request, reply) => {
    const record = await findRecord(request.params.runId);
    if (record === undefined) {
      return reply.status(404).send({ error: "There is no such check." });
    }
    if (record.state === "RUNNING" && !record.controller.signal.aborted) {
      record.controller.abort();
      if (record.run === null) {
        // The engine converts aborts into a CANCELLED run; this immediate
        // marker keeps polling honest until the browser is released.
        record.state = "CANCELLED";
      }
      appendEvent(record, { stage: "done", status: "skipped", message: "The check was cancelled." });
    }
    return reply.send({ runId: record.runId, status: record.state.toLowerCase() });
  });
}
