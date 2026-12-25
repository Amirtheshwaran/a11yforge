import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RepairRecordSchema, type RepairRecord, type RepairSummary } from "@a11yforge/shared";
import { recordedRepair, type RepairOptions } from "@a11yforge/engine";
import { buildServer } from "./index.js";

/** The repair itself is played here. The engine has its own tests with a real browser. */

const RECORDED = "2026-10-26T19-04-29-541Z-27affb";
const RECORDED_FOLDER = new URL(`../../../demo/accepted-run/${RECORDED}`, import.meta.url).pathname;

describe("AI repairs", () => {
  const saved = { ...process.env };
  let folder: string;
  let app: ReturnType<typeof buildServer>;
  /** Lets the played repair go on, with this as its record from then on. */
  let goOn: (change: Partial<RepairRecord>) => void;
  let options: RepairOptions | null;

  const repair = async (given: RepairOptions): Promise<RepairRecord> => {
    options = given;
    const start: RepairRecord = { ...EMPTY, id: given.id, startedAt: new Date().toISOString() };
    given.onChange?.(start);
    const change = await new Promise<Partial<RepairRecord>>((done) => { goOn = done; });
    const end: RepairRecord = { ...start, now: null, finishedAt: new Date().toISOString(), ...change };
    await mkdir(given.folder, { recursive: true });
    await writeFile(join(given.folder, "record.json"), JSON.stringify(end));
    given.onChange?.(end);
    return end;
  };
  const EMPTY: RepairRecord = {
    id: "", startedAt: "", finishedAt: null, state: "RUNNING", now: "Trying the change", error: null, before: null, diagnosis: null, code: [], tries: [], review: null, calls: [], notes: [],
  };

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "a11yforge-api-"));
    Object.assign(process.env, { A11YFORGE_RUNS_DIR: folder, MODEL_API_KEY: "test-key" });
    for (const name of ["MODEL_BASE_URL", "A11YFORGE_META_MODEL", "A11YFORGE_RUN_PASSCODE"]) delete process.env[name];
    options = null;
    app = buildServer({ repair, logger: false });
  });
  afterEach(async () => {
    await app.close();
    await rm(folder, { recursive: true, force: true });
    for (const name of ["A11YFORGE_RUNS_DIR", "MODEL_API_KEY", "MODEL_BASE_URL"]) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  const get = async <T>(url: string, from = app): Promise<{ status: number; body: T; type: string; bytes: Buffer }> => {
    const answer = await from.inject({ method: "GET", url });
    const type = String(answer.headers["content-type"]);
    return { status: answer.statusCode, body: (type.includes("json") ? answer.json() : null) as T, type, bytes: answer.rawPayload };
  };
  const list = async (from = app): Promise<string[]> => (await get<{ runs: RepairSummary[] }>("/runs", from)).body.runs.map(({ id, state }) => `${id} ${state}`);
  const start = async (): Promise<string> => {
    const answer = await app.inject({ method: "POST", url: "/runs" });
    assert.equal(answer.statusCode, 202, answer.body);
    return answer.json<{ runId: string }>().runId;
  };
  const until = async (state: string, id: string): Promise<RepairRecord> => {
    for (let i = 0; i < 100; i += 1) {
      const { body } = await get<RepairRecord>(`/runs/${id}`);
      if (body.state === state) return body;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error(`${id} never was ${state}.`);
  };

  it("shows the recorded one where none has been made", async () => {
    delete process.env["MODEL_API_KEY"];
    assert.deepEqual(await list(), [`${RECORDED} ACCEPTED`]);
    const demo = await get<RepairRecord>("/runs/demo");
    assert.equal(demo.status, 200);
    assert.deepEqual(RepairRecordSchema.parse(demo.body), await recordedRepair(RECORDED_FOLDER));
    assert.deepEqual((await get(`/runs/${RECORDED}`)).body, demo.body);
    for (const name of [demo.body.before?.picture?.file, demo.body.tries[1]?.walk?.picture?.file]) {
      const picture = await get(`/runs/${RECORDED}/artifacts/${name}`);
      assert.deepEqual([picture.status, picture.type], [200, "image/png"]);
      assert.deepEqual(picture.bytes, await readFile(join(RECORDED_FOLDER, String(name))));
    }
  });

  it("gives out nothing but the pictures of a repair", async () => {
    await writeFile(join(folder, "secret.png"), "not for you");
    for (const url of [
      "/runs/nobody-knows-this", "/runs/..%2F..", "/runs/%2Fetc%2Fpasswd", `/runs/${RECORDED}/artifacts/scenario.json`, `/runs/${RECORDED}/artifacts/modal-open.png`,
      `/runs/${RECORDED}/artifacts/..%2F..%2Fmanifest.json`, `/runs/${RECORDED}/artifacts/..%2Fsecret.png`, "/runs/..%2Fruns/artifacts/secret.png", "/runs/demo/artifacts/.env",
    ]) {
      const { status, bytes } = await get(url);
      assert.equal(status, 404, url);
      assert.doesNotMatch(bytes.toString(), /\/home\/|\/tmp\/|\/app\//);
    }
  });

  it("can be followed while it runs, and is still there after a restart", async () => {
    const id = await start();
    const running = await get<RepairRecord>(`/runs/${id}`);
    assert.deepEqual([running.body.state, running.body.now], ["RUNNING", "Trying the change"]);
    assert.deepEqual(await list(), [`${id} RUNNING`, `${RECORDED} ACCEPTED`]);

    const second = await app.inject({ method: "POST", url: "/runs" });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json<{ runId: string }>().runId, id);

    const recorded = await recordedRepair(RECORDED_FOLDER);
    await cp(join(RECORDED_FOLDER, "focus-escaped.png"), join(folder, id, "focus-escaped.png"));
    goOn({ state: "ACCEPTED", before: recorded.before });
    await until("ACCEPTED", id);
    const restarted = buildServer({ repair, logger: false });
    try {
      assert.deepEqual(await list(restarted), [`${id} ACCEPTED`, `${RECORDED} ACCEPTED`]);
      assert.equal((await get(`/runs/${id}/artifacts/focus-escaped.png`, restarted)).status, 200);
      assert.equal((await get<RepairRecord>("/runs/demo", restarted)).body.id, RECORDED);
    } finally {
      await restarted.close();
    }
    // The next one can start now.
    assert.notEqual(await start(), id);
  });

  it("asks the model that the server is set up with, and never shows its key", async () => {
    Object.assign(process.env, { MODEL_BASE_URL: "https://model.test/v1/", A11YFORGE_META_MODEL: "other" });
    const id = await start();
    assert.deepEqual(options?.model, { apiKey: "test-key", baseUrl: "https://model.test/v1", model: "other" });
    delete process.env["A11YFORGE_META_MODEL"];
    goOn({ state: "FAILED", error: "It said test-key." });
    await new Promise((done) => setTimeout(done, 50));
    const { status, bytes } = await get(`/runs/${id}`);
    assert.equal(status, 500);
    assert.ok(!bytes.toString().includes("test-key"));
  });

  it("cannot be started without a key, or with a wrong address for the model", async () => {
    process.env["MODEL_BASE_URL"] = "http://hidden-value@model.test";
    const wrong = await app.inject({ method: "POST", url: "/runs" });
    assert.equal(wrong.statusCode, 503);
    assert.match(wrong.body, /MODEL_BASE_URL must be an HTTPS URL/);
    assert.ok(!wrong.body.includes("hidden-value"));
    delete process.env["MODEL_API_KEY"];
    const missing = await app.inject({ method: "POST", url: "/runs" });
    assert.equal(missing.statusCode, 503);
    assert.match(missing.body, /MODEL_API_KEY is missing/);
    assert.equal(options, null);
  });

  it("does not wait forever for one that was cut off, and leaves out what it cannot read", async () => {
    const put = async (id: string, name: string, text: string): Promise<void> => { await mkdir(join(folder, id)); await writeFile(join(folder, id, name), text); };
    await put("cut-off", "record.json", JSON.stringify({ ...EMPTY, id: "cut-off", startedAt: "2026-12-01T00:00:00.000Z" }));
    await put("broken", "record.json", "{");
    await put("other-id", "record.json", JSON.stringify({ ...EMPTY, id: "someone-else", startedAt: "2026-12-01T00:00:00.000Z" }));
    await put("exp-1", "exploration.json", "{}");
    assert.deepEqual(await list(), ["cut-off FAILED", `${RECORDED} ACCEPTED`]);
    const { body } = await get<RepairRecord>("/runs/cut-off");
    assert.deepEqual([body.state, body.now, body.error], ["FAILED", null, "The server was stopped in the middle of this repair."]);
  });

  it("does not stay blocked when a repair breaks down", async () => {
    const breaks = buildServer({ repair: (given) => { given.onChange?.({ ...EMPTY, id: given.id, startedAt: "2026-12-01T00:00:00.000Z" }); return Promise.reject(new Error("secret details")); }, logger: false });
    try {
      const { runId } = (await breaks.inject({ method: "POST", url: "/runs" })).json<{ runId: string }>();
      await new Promise((done) => setTimeout(done, 20));
      const { body, bytes } = await get<RepairRecord>(`/runs/${runId}`, breaks);
      assert.equal(body.state, "FAILED");
      assert.ok(!bytes.toString().includes("secret details"));
      assert.equal((await breaks.inject({ method: "POST", url: "/runs" })).statusCode, 202);
    } finally {
      await breaks.close();
    }
  });
});
