import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { SourceReportSchema, type ExplorationRun, type SourceReport, type SourceState } from "@a11yforge/shared";
import { findInRepository, repositoryAt, RepositoryError } from "@a11yforge/engine";
import { findFinishedScan } from "./explorations.js";
import type { ApiLimits } from "./rate-limit.js";

/**
 * Finds the problems of a finished scan in the code of the website.
 *
 * - `POST /explorations/:runId/source { address }` starts reading a public Git
 *   repository.
 * - `GET /explorations/:runId/source` returns how far that is, and the report,
 *   which is kept with the scan.
 *
 * Nothing in a repository is run, and none of it is kept. Folders on the
 * server cannot be opened from here: only the command line reads folders.
 */

type SourceFinder = (run: ExplorationRun, address: string) => Promise<SourceReport>;

const readIt: SourceFinder = (run, address) => findInRepository(run, address);
let findSource = readIt;

/** Test-only override: answer without reading a repository. */
export function setSourceFinderForTests(finder: SourceFinder | null): void {
  findSource = finder ?? readIt;
}

/** What is being read now, and what went wrong. Everything else is on disk. */
const active = new Map<string, SourceState>();

/** Test-only reset. */
export function clearSourcesForTests(): void {
  active.clear();
}

const MAX_CONCURRENT = 3;
const MAX_FAILURES_IN_MEMORY = 50;

const NOTHING: SourceState = { state: "NONE", repository: "", error: null, report: null };

const fileIn = (directory: string): string => join(directory, "source.json");

async function readSaved(directory: string): Promise<SourceState> {
  try {
    const report = SourceReportSchema.parse(JSON.parse(await readFile(fileIn(directory), "utf8")));
    return { state: "READY", repository: report.repository, error: null, report };
  } catch {
    return NOTHING;
  }
}

export function registerSourceRoutes(app: FastifyInstance, limits: ApiLimits): void {
  app.post<{ Params: { runId: string }; Body: { address?: unknown } }>("/explorations/:runId/source", async (request, reply) => {
    const { runId } = request.params;
    const address = typeof request.body?.address === "string" ? request.body.address : "";
    let repository: string;
    try {
      repository = repositoryAt(address).name;
    } catch (error) {
      return reply.status(400).send({ error: error instanceof RepositoryError ? error.message : "That address cannot be read." });
    }
    const scan = await findFinishedScan(runId);
    if (scan === null) return reply.status(404).send({ error: "That scan is not here any more. Check the site again first." });
    if (scan.bundled) return reply.status(409).send({ error: "The example already shows its own code. Check a website of your own to use another repository." });
    if (active.get(runId)?.state === "READING") return reply.status(409).send({ error: "A repository is being read for this scan already." });
    if ([...active.values()].filter(({ state }) => state === "READING").length >= MAX_CONCURRENT) {
      return reply.status(429).send({ error: "Other repositories are being read right now. Try again in a minute." });
    }
    const clientLimit = limits.sourcesPerClient.hit(request.ip);
    if (!clientLimit.allowed) {
      reply.header("retry-after", String(clientLimit.retryAfterSeconds));
      return reply.status(429).send({ error: "You have opened too many repositories this hour. Try again later." });
    }

    active.set(runId, { ...NOTHING, state: "READING", repository });
    void findSource(scan.run, address)
      .then(async (report) => {
        await writeFile(fileIn(scan.directory), JSON.stringify(report));
        active.delete(runId);
      })
      .catch((error: unknown) => {
        if (!(error instanceof RepositoryError)) app.log.error({ err: error, runId }, "reading a repository failed");
        active.set(runId, { ...NOTHING, state: "FAILED", repository, error: error instanceof RepositoryError ? error.message : "That repository could not be read." });
        const failed = [...active].filter(([, { state }]) => state === "FAILED");
        for (const [oldest] of failed.slice(0, -MAX_FAILURES_IN_MEMORY)) active.delete(oldest);
      });
    return reply.status(202).send({ state: "READING" });
  });

  app.get<{ Params: { runId: string } }>("/explorations/:runId/source", async (request, reply) => {
    const { runId } = request.params;
    const scan = await findFinishedScan(runId);
    if (scan === null) return reply.status(404).send({ error: "Unknown exploration run." });
    return reply.send(active.get(runId) ?? await readSaved(scan.directory));
  });
}
