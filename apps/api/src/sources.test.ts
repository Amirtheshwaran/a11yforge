import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExplorationRunSchema, SourceStateSchema, type SourceReport, type SourceState } from "@a11yforge/shared";
import { RepositoryError } from "@a11yforge/engine";
import { clearExplorationsForTests } from "./explorations.js";
import { buildServer } from "./index.js";
import { clearSourcesForTests, setSourceFinderForTests } from "./sources.js";

/** No test here reaches the network: reading a repository is tested in the engine. */

const REPORT: SourceReport = {
  repository: "owner/shop", revision: "abc", files: 1, complete: true, patch: "",
  problems: [{ problem: "button-name", missing: 0, places: [{ file: "a.html", line: 1, url: null, code: "<button>", changed: null, note: "", sure: true, words: null }] }],
};
const ADDRESS = "https://github.com/owner/shop";
const PAGE = "https://shop.test/";
const NOW = new Date().toISOString();

const savedScan = (runId: string): string => JSON.stringify(ExplorationRunSchema.parse({
  runId, target: { targetId: runId, entryUrl: PAGE, normalizedUrl: PAGE, origin: PAGE, createdAt: NOW, policy: {} },
  state: "COMPLETED", stages: [], startedAt: NOW, finishedAt: NOW,
}));

describe("source routes", () => {
  let app: ReturnType<typeof buildServer>;
  let runsDir = "";
  const connect = async (address: unknown, runId = "exp-1"): Promise<{ status: number; error: string }> => {
    const response = await app.inject({ method: "POST", url: `/explorations/${encodeURIComponent(runId)}/source`, payload: { address } });
    return { status: response.statusCode, error: response.json<{ error?: string }>().error ?? "" };
  };
  const ask = async (runId = "exp-1"): Promise<SourceState> => SourceStateSchema.parse((await app.inject({ method: "GET", url: `/explorations/${runId}/source` })).json());
  const finished = async (runId?: string): Promise<SourceState> => {
    for (;;) {
      const now = await ask(runId);
      if (now.state !== "READING") return now;
      await new Promise((done) => setTimeout(done, 5));
    }
  };
  const start = (): void => { app = buildServer({ logger: false }); };

  beforeEach(async () => {
    runsDir = await mkdtemp(join(tmpdir(), "a11yforge-sources-"));
    process.env["A11YFORGE_RUNS_DIR"] = runsDir;
    for (const runId of ["exp-1", "exp-2", "exp-3", "exp-4"]) {
      await mkdir(join(runsDir, runId));
      await writeFile(join(runsDir, runId, "exploration.json"), savedScan(runId));
    }
    start();
  });
  afterEach(async () => {
    await app.close();
    delete process.env["A11YFORGE_RUNS_DIR"];
    clearExplorationsForTests();
    clearSourcesForTests();
    setSourceFinderForTests(null);
    await rm(runsDir, { recursive: true, force: true });
  });

  it("finds the problems of a scan in a repository, and keeps the result with the scan", async () => {
    const asked: unknown[] = [];
    setSourceFinderForTests(async (run, address) => {
      asked.push([run.runId, address]);
      return REPORT;
    });
    assert.deepEqual(await ask(), { state: "NONE", repository: "", error: null, report: null });
    assert.equal((await connect(ADDRESS)).status, 202);
    const ready = { state: "READY", repository: "owner/shop", error: null, report: REPORT };
    assert.deepEqual(await finished(), ready);
    assert.deepEqual(asked, [["exp-1", ADDRESS]]);
    assert.equal((await ask("exp-2")).state, "NONE", "another scan is not affected");

    await app.close();
    clearSourcesForTests();
    start();
    assert.deepEqual(await ask(), ready, "still there after a restart");
  });

  it("has the code of the example that ships with the app, and does not let visitors change it", async () => {
    setSourceFinderForTests(async () => REPORT);
    const { state, report } = await ask("example");
    assert.equal(state, "READY");
    assert.ok((report?.problems.length ?? 0) > 0);
    assert.equal((await connect(ADDRESS, "example")).status, 409);
  });

  it("says at once when that is not the address of a repository", async () => {
    for (const address of [undefined, "", "not-a-repository", "/etc", "file:///etc", "https://me:secret@github.com/owner/shop"]) {
      const { status, error } = await connect(address);
      assert.equal(status, 400);
      assert.match(error, /repository|address/);
      assert.doesNotMatch(error, /secret/);
    }
    await assert.rejects(access(join(runsDir, "exp-1", "source.json")));
  });

  it("needs a finished scan", async () => {
    for (const runId of ["exp-9", "../exp-1"]) assert.equal((await connect(ADDRESS, runId)).status, 404);
    assert.equal((await app.inject({ method: "GET", url: "/explorations/exp-9/source" })).statusCode, 404);
  });

  it("shows errors that are meant for people, and hides the rest", async () => {
    setSourceFinderForTests(async () => { throw new RepositoryError("That repository is too big to read here."); });
    await connect(ADDRESS);
    assert.deepEqual(await finished(), { state: "FAILED", repository: "owner/shop", error: "That repository is too big to read here.", report: null });
    setSourceFinderForTests(async () => { throw new Error("ENOENT /srv/private"); });
    await connect(ADDRESS);
    assert.equal((await finished()).error, "That repository could not be read.");
  });

  it("reads one repository for a scan at a time, and three together", async () => {
    let finish = (): void => undefined;
    const waiting = new Promise<void>((done) => { finish = done; });
    setSourceFinderForTests(async () => waiting.then(() => REPORT));
    assert.equal((await connect(ADDRESS, "exp-1")).status, 202);
    assert.equal((await connect(ADDRESS, "exp-1")).status, 409);
    assert.equal((await connect(ADDRESS, "exp-2")).status, 202);
    assert.equal((await connect(ADDRESS, "exp-3")).status, 202);
    assert.equal((await connect(ADDRESS, "exp-4")).status, 429);
    finish();
    await finished("exp-3");
    assert.equal((await connect(ADDRESS, "exp-4")).status, 202);
    await finished("exp-4");
  });
});
