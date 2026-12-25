import { basename, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { SurroundingsSchema, type ExplorationRun, type SourceReport } from "@a11yforge/shared";
import { readSourceFiles, type SourceFiles } from "./files.js";
import type { Located, WantedProblem } from "./locate.js";
import { readRepository, RepositoryError, type ReadRepositoryOptions } from "./repository.js";

/** Finds the problems of a finished scan in the code of the website, and writes the tested changes as a patch. */

const TIMEOUT_MS = 30_000;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function wantedFrom(run: Pick<ExplorationRun, "findings" | "probeResults">): WantedProblem[] {
  return run.findings.filter(({ problem }) => problem !== "").map(({ problem, pageUrl, probeId, fix }) => ({
    problem, pageUrl, edits: fix?.edits ?? [],
    elements: run.probeResults.filter((result) => result.probeId === probeId && result.pageUrl === pageUrl)
      .flatMap(({ evidence }) => evidence.filter(({ kind, data }) => (data["ruleId"] ?? kind) === problem))
      .flatMap(({ data }) => {
        const { html, around } = isObject(data["dialog"]) ? data["dialog"] : data;
        return typeof html === "string" && html !== "" ? [{ html, around: SurroundingsSchema.safeParse(around).data ?? null }] : [];
      }),
  }));
}

/** Compares in a thread of its own, and stops it when it takes too long. */
export async function compare(files: SourceFiles["files"], wanted: WantedProblem[], timeoutMs = TIMEOUT_MS): Promise<Located> {
  const worker = new Worker(new URL("./locate-worker.js", import.meta.url), { workerData: { files, wanted }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Located>((done, fail) => {
      timer = setTimeout(() => fail(new RepositoryError("Comparing the scan with that code took too long.")), timeoutMs);
      worker.once("message", done);
      worker.once("error", (error) => fail((error as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY" ? new RepositoryError("There is too much code there to compare with the scan.") : error));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

interface Source extends SourceFiles {
  name: string;
  revision: string | null;
  lineUrl: (file: string, line: number) => string | null;
}

export async function reportOn(run: ExplorationRun, { name, revision, files, complete, lineUrl }: Source): Promise<SourceReport> {
  const { problems, patch } = await compare(files, wantedFrom(run));
  return {
    repository: name, revision, files: files.size, complete,
    problems: problems.map(({ places, ...problem }) => ({ ...problem, places: places.map((place) => ({ ...place, url: lineUrl(place.file, place.line) })) })),
    patch: patch === "" ? "" : `${introductionTo(run, problems)}\n${patch}`,
  };
}

/** What someone who only gets the patch has to know. Git skips it. */
function introductionTo(run: ExplorationRun, problems: Located["problems"]): string {
  const guesses = problems.flatMap(({ places }) => places).flatMap(({ file, line, changed, words }) =>
    (changed !== null && words?.guessed === true ? [`* ${file}, line ${line}: ${words.text === "" ? "no description" : `"${words.text}"`}, because of ${words.from}`] : []));
  return [
    `Accessibility fixes for ${run.target.entryUrl}, from the A11yForge scan of ${run.startedAt.slice(0, 10)}.`,
    "Each change was tried on the live page in a real browser, and passed the check that had failed.",
    "This code was not built or run with them, so review them like any other change.",
    "To make the changes, run this in the folder of the project: git apply <this file>",
    ...(guesses.length === 0 ? [] : ["", "Check these words first. They are guesses:", ...new Set(guesses)]),
    "",
  ].join("\n");
}

export async function findInFolder(run: ExplorationRun, folder: string): Promise<SourceReport> {
  return reportOn(run, { ...(await readSourceFiles(folder)), name: basename(resolve(folder)), revision: null, lineUrl: () => null });
}

export async function findInRepository(run: ExplorationRun, address: string, options?: ReadRepositoryOptions): Promise<SourceReport> {
  const { repository, revision, ...files } = await readRepository(address, options);
  return reportOn(run, { ...files, name: repository.name, revision, lineUrl: (file, line) => repository.lineUrl(revision, file, line) });
}
