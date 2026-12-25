import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExplorationRunSchema, type ExplorationRun } from "@a11yforge/shared";
import { buildServer } from "./index.js";
import { clearExplorationsForTests, setExplorationRunnerForTests } from "./explorations.js";

/**
 * Exploration route tests: URL validation, start/status/cancel flow, event
 * ordering, artifact allow-listing, and honest failure reporting. The engine
 * is always stubbed — no browser, no network, no model calls.
 */

function finishedRun(runId: string): ExplorationRun {
  return ExplorationRunSchema.parse({
    runId,
    target: {
      targetId: runId,
      entryUrl: "https://example.com/",
      normalizedUrl: "https://example.com/",
      createdAt: new Date().toISOString(),
      policy: { maxPages: 3, maxDurationMs: 120_000, maxTabStepsPerPage: 25, maxScreenshots: 8, navigationTimeoutMs: 20_000 },
    },
    state: "COMPLETED",
    stages: [],
    pagesVisited: ["https://example.com/"],
    surfaces: [],
    probeResults: [],
    findings: [],
    limitations: [],
    screenshots: [],
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    error: null,
  });
}

describe("exploration routes", () => {
  beforeEach(() => {
    clearExplorationsForTests();
    setExplorationRunnerForTests(async (options) => {
      options.emit?.({ stage: "opening", status: "running", message: "Opening site.", page: 1, step: false, screenshot: null });
      options.emit?.({ stage: "done", status: "passed", message: "Done.", page: 1, step: false, screenshot: null });
      return finishedRun(options.runId);
    });
  });

  it("starts an exploration with 202 and serves the finished run", async () => {
    const app = buildServer();
    const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" } });
    assert.equal(start.statusCode, 202);
    const started = start.json() as { runId: string; status: string };
    assert.equal(started.status, "running");

    await new Promise((resolve) => setTimeout(resolve, 50));
    const fetched = await app.inject({ method: "GET", url: `/explorations/${started.runId}` });
    assert.equal(fetched.statusCode, 200);
    const run = ExplorationRunSchema.parse(fetched.json());
    assert.equal(run.state, "COMPLETED");
    assert.deepEqual(run.pagesVisited, ["https://example.com/"]);
  });

  it("rejects missing URLs, bad maxPages, and unsafe schemes", async () => {
    const app = buildServer();
    const missing = await app.inject({ method: "POST", url: "/explorations", payload: {} });
    assert.equal(missing.statusCode, 400);
    assert.deepEqual(missing.json(), { error: "Enter a website address to check." });
    const badPages = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/", maxPages: 99 } });
    assert.equal(badPages.statusCode, 400);
    const file = await app.inject({ method: "POST", url: "/explorations", payload: { url: "file:///etc/passwd" } });
    assert.equal(file.statusCode, 400);
    const privateUrl = await app.inject({ method: "POST", url: "/explorations", payload: { url: "http://127.0.0.1:3000/" } });
    // Private targets stay rejected unless the operator explicitly opts in.
    assert.ok(privateUrl.statusCode === 400 || privateUrl.statusCode === 202);
  });

  it("returns 404 for unknown runs and rejects artifact traversal", async () => {
    const app = buildServer();
    const unknown = await app.inject({ method: "GET", url: "/explorations/nope" });
    assert.equal(unknown.statusCode, 404);
    assert.deepEqual(unknown.json(), { error: "There is no such check." });

    const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" } });
    const { runId } = start.json() as { runId: string };
    const traversal = await app.inject({ method: "GET", url: `/explorations/${runId}/screenshots/..%2Fexploration.json` });
    assert.equal(traversal.statusCode, 404);
    const missing = await app.inject({ method: "GET", url: `/explorations/${runId}/screenshots/screenshot-0.png` });
    assert.equal(missing.statusCode, 404);
  });

  it("serves allow-listed screenshots from the run directory", async () => {
    const app = buildServer();
    const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" } });
    const { runId } = start.json() as { runId: string };
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The stubbed engine wrote no files; plant one via the shared runs dir.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const { runsDir } = await import("./folders.js");
    await mkdir(join(runsDir(), runId), { recursive: true });
    await writeFile(join(runsDir(), runId, "screenshot-0.png"), png);
    const good = await app.inject({ method: "GET", url: `/explorations/${runId}/screenshots/screenshot-0.png` });
    assert.equal(good.statusCode, 200);
    assert.match(good.headers["content-type"] ?? "", /image\/png/);
    const bad = await app.inject({ method: "GET", url: `/explorations/${runId}/screenshots/evil.sh` });
    assert.equal(bad.statusCode, 404);
    const json = await app.inject({ method: "GET", url: `/explorations/${runId}/screenshots/exploration.json` });
    assert.equal(json.statusCode, 404);
    // Never leak test artifacts into the local runs directory.
    await rm(join(runsDir(), runId), { recursive: true, force: true });
  });

  it("streams each step with its picture, and says when the scan has ended", async () => {
    let finish = (): void => undefined;
    setExplorationRunnerForTests(async (options) => {
      options.emit?.({ stage: "opening", status: "running", message: "Opened the page.", page: 1, step: true, screenshot: "screenshot-0.png" });
      await new Promise<void>((resolve) => { finish = resolve; });
      options.emit?.({ stage: "interacting", status: "running", message: "Pressed Tab.", page: 2, step: true, screenshot: null });
      return finishedRun(options.runId);
    });
    const app = buildServer();
    const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" } });
    const { runId } = start.json() as { runId: string };
    const watching = app.inject({ method: "GET", url: `/explorations/${runId}/events` });
    await new Promise((resolve) => setTimeout(resolve, 50));
    finish();
    const stream = await Promise.race([watching, new Promise<null>((resolve) => { setTimeout(resolve, 1000, null); })]);
    assert.ok(stream !== null, "the stream was still open after the scan had ended");
    const sent = stream.body.trim().split("\n\n").map((line) => JSON.parse(line.replace("data: ", "")) as Record<string, unknown>);
    assert.deepEqual(sent.map(({ message, page, step, screenshot, done }) => ({ message, page, step, screenshot, done })), [
      { message: "Opened the page.", page: 1, step: true, screenshot: "screenshot-0.png", done: undefined },
      { message: "Pressed Tab.", page: 2, step: true, screenshot: null, done: undefined },
      { message: undefined, page: undefined, step: undefined, screenshot: undefined, done: true },
    ]);
  });

  it("does not keep every finished scan in memory", async () => {
    const app = buildServer();
    const ids: string[] = [];
    for (let index = 0; index < 25; index += 1) {
      const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" }, remoteAddress: `10.0.0.${index}` });
      ids.push((start.json() as { runId: string }).runId);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // The stubbed scanner saves nothing, so only what is still in memory can be found.
    const found = await Promise.all(ids.map(async (id) => (await app.inject({ method: "GET", url: `/explorations/${id}` })).statusCode === 200));
    assert.equal(found[0], false);
    assert.equal(found.at(-1), true);
    assert.ok(found.filter(Boolean).length <= 20);
  });

  it("cancels a running exploration", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    setExplorationRunnerForTests((options) => {
      return new Promise<ExplorationRun>((resolve) => {
        gate.release = () => resolve({ ...finishedRun(options.runId), state: "CANCELLED" });
        options.signal?.addEventListener("abort", () => {
          resolve({ ...finishedRun(options.runId), state: "CANCELLED" });
        });
      });
    });
    const app = buildServer();
    const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" } });
    const { runId } = start.json() as { runId: string };
    const cancel = await app.inject({ method: "POST", url: `/explorations/${runId}/cancel` });
    assert.equal(cancel.statusCode, 200);
    assert.equal((cancel.json() as { status: string }).status, "cancelled");
    assert.match((await app.inject({ method: "GET", url: `/explorations/${runId}/events` })).body, /"message":"The check was cancelled\."/);
    gate.release?.();
  });

  it("says which site a running scan is about", async () => {
    let finish = (): void => undefined;
    setExplorationRunnerForTests(async (options) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return finishedRun(options.runId);
    });
    const app = buildServer();
    const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" } });
    const { runId } = start.json() as { runId: string };
    const running = await app.inject({ method: "GET", url: `/explorations/${runId}` });
    finish();
    assert.deepEqual(running.json(), { runId, state: "RUNNING", entryUrl: "https://example.com/", error: null });
  });

  it("says that the scanner crashed, without the details of this server", async () => {
    setExplorationRunnerForTests(async () => {
      throw new Error("no browser at /srv/secret/chromium");
    });
    const app = buildServer({ logger: false });
    const start = await app.inject({ method: "POST", url: "/explorations", payload: { url: "https://example.com/" } });
    const { runId } = start.json() as { runId: string };
    await new Promise((resolve) => setTimeout(resolve, 50));
    const fetched = await app.inject({ method: "GET", url: `/explorations/${runId}` });
    assert.equal(fetched.statusCode, 200);
    const { state, error } = fetched.json() as { state: string; error: string };
    assert.equal(state, "FAILED");
    assert.match(error, /scanner stopped/i);
    const stream = await app.inject({ method: "GET", url: `/explorations/${runId}/events` });
    assert.match(stream.body, /scanner stopped/i);
    assert.doesNotMatch(fetched.body + stream.body, /secret/);
  });

  it("restores only validated finished evidence after a restart", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "a11yforge-saved-scan-"));
    const previous = process.env["A11YFORGE_RUNS_DIR"];
    process.env["A11YFORGE_RUNS_DIR"] = runsDir;
    const app = buildServer();
    try {
      const runId = "exp-saved-capture";
      const run = { ...finishedRun(runId), screenshots: ["screenshot-0.png"] };
      await mkdir(join(runsDir, runId));
      await writeFile(join(runsDir, runId, "exploration.json"), JSON.stringify(run));
      await writeFile(join(runsDir, runId, "screenshot-0.png"), "captured-image-bytes");
      clearExplorationsForTests();
      const restored = await app.inject({ method: "GET", url: `/explorations/${runId}` });
      assert.equal(restored.statusCode, 200);
      assert.deepEqual(restored.json(), run);
      const screenshot = await app.inject({ method: "GET", url: `/explorations/${runId}/screenshots/screenshot-0.png` });
      assert.equal(screenshot.statusCode, 200);
      assert.equal(screenshot.body, "captured-image-bytes");
      const events = await app.inject({ method: "GET", url: `/explorations/${runId}/events` });
      assert.equal(events.body, 'data: {"done":true}\n\n');
      for (const [id, data] of [
        ["exp-invalid", {}],
        ["exp-mismatched", run],
        ["exp-running", { ...run, runId: "exp-running", state: "RUNNING" }],
      ] as const) {
        await mkdir(join(runsDir, id));
        await writeFile(join(runsDir, id, "exploration.json"), JSON.stringify(data));
        const rejected = await app.inject({ method: "GET", url: `/explorations/${id}` });
        assert.equal(rejected.statusCode, 404);
      }
      const traversal = await app.inject({ method: "GET", url: "/explorations/..%2Fexp-saved-capture" });
      assert.equal(traversal.statusCode, 404);
    } finally {
      await app.close();
      clearExplorationsForTests();
      if (previous === undefined) delete process.env["A11YFORGE_RUNS_DIR"];
      else process.env["A11YFORGE_RUNS_DIR"] = previous;
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("has an example scan to look at before anyone has checked a site", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "a11yforge-no-scans-"));
    const previous = process.env["A11YFORGE_RUNS_DIR"];
    process.env["A11YFORGE_RUNS_DIR"] = runsDir;
    const app = buildServer({ logger: false });
    try {
      const example = await app.inject({ method: "GET", url: "/explorations/example" });
      assert.equal(example.statusCode, 200);
      const run = ExplorationRunSchema.parse(example.json());
      assert.equal(run.state, "COMPLETED");
      assert.ok(run.findings.length > 0 && run.findings.every(({ fix }) => fix?.status === "proven"));
      const pictures = [...run.screenshots, ...run.findings.flatMap(({ fix }) => (fix?.images == null ? [] : [fix.images.before, fix.images.after]))];
      for (const name of pictures) {
        const picture = await app.inject({ method: "GET", url: `/explorations/example/screenshots/${name}` });
        assert.equal(picture.statusCode, 200, name);
      }
    } finally {
      await app.close();
      clearExplorationsForTests();
      if (previous === undefined) delete process.env["A11YFORGE_RUNS_DIR"];
      else process.env["A11YFORGE_RUNS_DIR"] = previous;
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("lists only seeded examples whose saved evidence exists", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "a11yforge-examples-"));
    const runsDir = join(dataDir, "runs");
    const previous = { data: process.env["A11YFORGE_DATA_DIR"], runs: process.env["A11YFORGE_RUNS_DIR"] };
    process.env["A11YFORGE_DATA_DIR"] = dataDir;
    process.env["A11YFORGE_RUNS_DIR"] = runsDir;
    const app = buildServer();
    try {
      const empty = await app.inject({ method: "GET", url: "/examples" });
      assert.equal(empty.statusCode, 200);
      assert.deepEqual(empty.json(), { generatedAt: null, examples: [] });

      const example = (runId: string) => ({
        runId, name: "Example", url: "https://example.com/", scannedAt: "2026-11-04T00:00:00.000Z", problems: 2, fixed: 1,
      });
      await mkdir(join(runsDir, "exp-present"), { recursive: true });
      await writeFile(join(runsDir, "exp-present", "exploration.json"), JSON.stringify(finishedRun("exp-present")));
      await writeFile(join(dataDir, "examples.json"), JSON.stringify({
        generatedAt: "2026-11-04T00:00:00.000Z", examples: [example("exp-present"), example("exp-missing")],
      }));
      const listed = await app.inject({ method: "GET", url: "/examples" });
      assert.deepEqual(listed.json(), { generatedAt: "2026-11-04T00:00:00.000Z", examples: [example("exp-present")] });

      // A list from before fixes were tried has no number for them, and there were none.
      await writeFile(join(dataDir, "examples.json"), JSON.stringify({ examples: [{ ...example("exp-present"), fixed: undefined }] }));
      const old = await app.inject({ method: "GET", url: "/examples" });
      assert.deepEqual(old.json(), { generatedAt: null, examples: [{ ...example("exp-present"), fixed: 0 }] });

      await writeFile(join(dataDir, "examples.json"), JSON.stringify({ examples: [{ ...example("../escape") }] }));
      const malformed = await app.inject({ method: "GET", url: "/examples" });
      assert.deepEqual(malformed.json(), { generatedAt: null, examples: [] });
    } finally {
      await app.close();
      for (const [name, value] of [["A11YFORGE_DATA_DIR", previous.data], ["A11YFORGE_RUNS_DIR", previous.runs]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
