import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { modelFrom, type ModelOptions } from "@a11yforge/meta";
import { RepairRecordSchema, type RepairRecord, type RepairSummary } from "@a11yforge/shared";
import { RECORD_FILE, recordedRepair, type runRepair } from "@a11yforge/engine";
import { bundledDir, runsDir } from "./folders.js";
import { passcodeMatches, RUN_PASSCODE_HEADER, runPasscode, type ApiLimits } from "./rate-limit.js";

/**
 * AI repairs of the practice shop: the recorded one, and those made here.
 *
 * - `GET /runs` lists them, the latest first.
 * - `GET /runs/demo` is the recorded one.
 * - `GET /runs/:id` is the record of one, also while it is being made.
 * - `GET /runs/:id/artifacts/:name` is a picture that the record names. No
 *   other file can be read.
 * - `POST /runs` starts one, which asks a paid model up to four times.
 */

export type RepairStarter = typeof runRepair;
interface Found { record: RepairRecord; folder: string }

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const newId = (): string => `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;

async function findRecorded(): Promise<Found | null> {
  const dir = bundledDir("accepted-run");
  if (dir === null) return null;
  const { runId } = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as { runId: string };
  const folder = join(dir, runId);
  return { record: await recordedRepair(folder), folder };
}

async function readRecord(id: string): Promise<RepairRecord | null> {
  try {
    const record = RepairRecordSchema.parse(JSON.parse(await readFile(join(runsDir(), id, RECORD_FILE), "utf8")));
    if (record.id !== id) return null;
    // Nobody is working on it any more, or it would not be read from here.
    return record.state === "RUNNING" ? { ...record, state: "FAILED", now: null, error: "The server was stopped in the middle of this repair." } : record;
  } catch {
    return null;
  }
}

export function registerRepairRoutes(app: FastifyInstance, limits: ApiLimits, repair: RepairStarter): void {
  /** The last one that was started here. There is never more than one at work. */
  let latest: RepairRecord | null = null;
  const recorded = findRecorded().catch((err: unknown) => {
    app.log.error({ err }, "the recorded repair cannot be read");
    return null;
  });

  async function find(id: string): Promise<Found | null> {
    if (!ID.test(id)) return null;
    const demo = await recorded;
    if (demo?.record.id === id) return demo;
    const record = latest?.id === id ? latest : await readRecord(id);
    return record === null ? null : { record, folder: join(runsDir(), id) };
  }

  app.get("/runs", async (_request, reply) => {
    const ids = await readdir(runsDir()).catch(() => []);
    const saved = await Promise.all(ids.filter((id) => ID.test(id) && id !== latest?.id).map(readRecord));
    const runs = [latest, (await recorded)?.record ?? null, ...saved].flatMap((record): RepairSummary[] => (record === null ? [] : [{ id: record.id, startedAt: record.startedAt, state: record.state }]));
    return reply.send({ runs: runs.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)) });
  });

  app.get<{ Params: { id: string } }>("/runs/:id", async (request, reply) => {
    const found = request.params.id === "demo" ? await recorded : await find(request.params.id);
    if (found === null) return reply.status(404).send({ error: "There is no such repair." });
    const text = JSON.stringify(found.record);
    // The key only ever goes to the model's server. This is for the case that something sends it back.
    const key = process.env["MODEL_API_KEY"]?.trim() ?? "";
    if (key !== "" && text.includes(key)) return reply.status(500).send({ error: "This repair cannot be shown." });
    return reply.type("application/json; charset=utf-8").send(text);
  });

  app.get<{ Params: { id: string; name: string } }>("/runs/:id/artifacts/:name", async (request, reply) => {
    const { id, name } = request.params;
    const found = await find(id);
    const pictures = found === null ? [] : [found.record.before, ...found.record.tries.map(({ walk }) => walk)].map((walk) => walk?.picture?.file);
    const picture = found !== null && pictures.includes(name) ? await readFile(join(found.folder, name)).catch(() => null) : null;
    if (picture === null) return reply.status(404).send({ error: "There is no such picture." });
    return reply.type("image/png").header("cache-control", "public, max-age=3600").send(picture);
  });

  app.post("/runs", async (request, reply) => {
    // What a visitor cannot help comes first, so that it does not use up what they have left.
    const passcode = runPasscode();
    const given = request.headers[RUN_PASSCODE_HEADER];
    if (passcode !== null) {
      if (typeof given !== "string" || given === "") return reply.status(401).send({ error: "This server asks for a passcode before it starts a repair." });
      const attempt = limits.passcodesPerClient.hit(request.ip);
      if (!attempt.allowed) return reply.status(429).header("retry-after", String(attempt.retryAfterSeconds)).send({ error: "Too many passcodes were tried from here. Please try again later." });
      if (!passcodeMatches(given, passcode)) return reply.status(401).send({ error: "That passcode is not right." });
    }
    if (latest?.state === "RUNNING") return reply.status(409).send({ error: "A repair is being made right now.", runId: latest.id });
    let model: ModelOptions;
    try {
      model = modelFrom();
    } catch (error) {
      return reply.status(503).send({ error: (error as Error).message });
    }
    const visitor = limits.runsPerClient.hit(request.ip);
    if (!visitor.allowed) {
      return reply.status(429).header("retry-after", String(visitor.retryAfterSeconds)).send({ error: "You have started as many repairs as this server allows in an hour. Please try again later." });
    }
    if (!limits.runsPerDay.take()) {
      return reply.status(429).header("retry-after", String(limits.runsPerDay.secondsUntilReset())).send({ error: "This server has made as many repairs as it is allowed to today. The recorded one is always there." });
    }

    const id = newId();
    const onProblem = (err: unknown): void => app.log.error({ err, id }, "a repair had a problem");
    void repair({ id, folder: join(runsDir(), id), model, onChange: (record) => { latest = record; }, onProblem }).catch((err: unknown) => {
      onProblem(err);
      if (latest?.id === id) latest = { ...latest, state: "FAILED", now: null, finishedAt: new Date().toISOString(), error: "Something went wrong on the server." };
    });
    return reply.status(202).send({ runId: id });
  });
}
