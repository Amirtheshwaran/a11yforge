import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer, loadSettings } from "./index.js";
import { bundledDir, dataDir, runsDir } from "./folders.js";

/** Where files are kept, and what the server says about itself. */

const SAVED_ENV: Record<string, string | undefined> = {};

function saveEnv(...names: string[]): void {
  for (const name of names) SAVED_ENV[name] = process.env[name];
}

function restoreEnv(): void {
  for (const [name, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

describe("folders", () => {
  before(() => saveEnv("A11YFORGE_DATA_DIR", "A11YFORGE_RUNS_DIR"));
  after(() => restoreEnv());

  it("uses A11YFORGE_RUNS_DIR for scans and repairs, whatever A11YFORGE_DATA_DIR says", () => {
    process.env["A11YFORGE_DATA_DIR"] = join(tmpdir(), "data-dir-test");
    process.env["A11YFORGE_RUNS_DIR"] = join(tmpdir(), "runs-override-test");
    assert.equal(dataDir(), join(tmpdir(), "data-dir-test"));
    assert.equal(runsDir(), join(tmpdir(), "runs-override-test"));
  });

  it("keeps scans and repairs in the data folder otherwise", () => {
    delete process.env["A11YFORGE_RUNS_DIR"];
    process.env["A11YFORGE_DATA_DIR"] = join(tmpdir(), "data-dir-test");
    assert.equal(
      runsDir(),
      join(tmpdir(), "data-dir-test", ".a11yforge", "runs"),
    );
  });

  it("finds what ships with the app", () => {
    for (const name of ["accepted-run", "scans"] as const) assert.ok(bundledDir(name) !== null);
  });
});

describe("GET /health", () => {
  let emptyRuns = "";
  const savedKey = process.env["MODEL_API_KEY"];
  const savedRunsDir = process.env["A11YFORGE_RUNS_DIR"];
  const savedDataDir = process.env["A11YFORGE_DATA_DIR"];

  before(async () => {
    emptyRuns = await mkdtemp(join(tmpdir(), "api-health-runs-"));
  });

  after(async () => {
    if (savedKey === undefined) delete process.env["MODEL_API_KEY"];
    else process.env["MODEL_API_KEY"] = savedKey;
    if (savedRunsDir === undefined) delete process.env["A11YFORGE_RUNS_DIR"];
    else process.env["A11YFORGE_RUNS_DIR"] = savedRunsDir;
    if (savedDataDir === undefined) delete process.env["A11YFORGE_DATA_DIR"];
    else process.env["A11YFORGE_DATA_DIR"] = savedDataDir;
    await rm(emptyRuns, { recursive: true, force: true });
  });

  it("says what works on this server, and nothing private", async () => {
    delete process.env["MODEL_API_KEY"];
    delete process.env["A11YFORGE_DATA_DIR"];
    delete process.env["A11YFORGE_VERSION"];
    process.env["A11YFORGE_RUNS_DIR"] = emptyRuns;
    const app = buildServer({ logger: false });
    try {
      const res = await app.inject({ method: "GET", url: "/health" });
      assert.equal(res.statusCode, 200);
      const body = res.json() as Record<string, unknown>;
      assert.equal(body["status"], "ok");
      assert.equal(body["service"], "a11yforge-api");
      assert.equal(body["version"], null, "nobody said which version this is");
      assert.equal(body["modelConfigured"], false);
      assert.equal(typeof body["dataDirWritable"], "boolean");
      const serialized = JSON.stringify(body);
      assert.match(serialized, /"status":"ok"/);
      assert.doesNotMatch(serialized, /\/home\/|\/Users\/|MODEL_API_KEY=|Bearer /);
    } finally {
      await app.close();
    }
  });
});

describe("settings", () => {
  it("are read from the file even when some are set already, and those stay as they are", async () => {
    const folder = await mkdtemp(join(tmpdir(), "api-settings-"));
    const names = ["MODEL_API_KEY", "A11YFORGE_RUN_PASSCODE"] as const;
    const saved = names.map((name) => process.env[name]);
    try {
      await writeFile(join(folder, ".env"), "MODEL_API_KEY=from-the-file\nA11YFORGE_RUN_PASSCODE=from-the-file\n");
      process.env["MODEL_API_KEY"] = "from-the-shell";
      delete process.env["A11YFORGE_RUN_PASSCODE"];
      loadSettings([join(folder, "nothing-here"), folder]);
      assert.deepEqual(names.map((name) => process.env[name]), ["from-the-shell", "from-the-file"]);
    } finally {
      names.forEach((name, index) => { const value = saved[index]; if (value === undefined) delete process.env[name]; else process.env[name] = value; });
      await rm(folder, { recursive: true, force: true });
    }
  });
});
