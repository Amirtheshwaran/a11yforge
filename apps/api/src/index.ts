import { constants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import Fastify, { type FastifyHttpOptions } from "fastify";
import type { ApiHealth } from "@a11yforge/shared";
import { hasModelKey } from "@a11yforge/meta";
import { runRepair } from "@a11yforge/engine";
import { registerExplorationRoutes } from "./explorations.js";
import { dataDir } from "./folders.js";
import { createApiLimits, DEFAULT_TRUST_PROXY_HOPS, readLimit, runPasscode, TRUST_PROXY_HOPS_ENV, type ApiLimits } from "./rate-limit.js";
import { registerRepairRoutes, type RepairStarter } from "./repairs.js";
import { registerSourceRoutes } from "./sources.js";

const PROJECT = fileURLToPath(new URL("../../../", import.meta.url));

/** Reads the `.env` files. What is set already stays as it is. */
export function loadSettings(folders = [process.cwd(), PROJECT]): void {
  for (const folder of folders) {
    try {
      process.loadEnvFile(join(folder, ".env"));
    } catch {
      /* There is none. */
    }
  }
}

async function canWrite(): Promise<boolean> {
  try {
    await mkdir(dataDir(), { recursive: true });
    await access(dataDir(), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function buildServer({ repair = runRepair, limits = createApiLimits(), logger = true }: { repair?: RepairStarter; limits?: ApiLimits; logger?: boolean } = {}) {
  // The API listens on loopback behind the web server's /backend proxy, so
  // the client address arrives in X-Forwarded-For. Next.js does not append
  // to that header: it fills it with the socket address only when absent
  // and otherwise passes it through. With the default of 1 hop the API uses
  // the LAST forwarded address — the one written by the nearest front proxy
  // (Cloudflare, nginx, ngrok), which earlier forged entries cannot displace.
  // Raise it only for additional appending proxies. Without any front proxy
  // a client can choose this key; the passcode and the daily cap do not
  // depend on it.
  const trustHops = readLimit(process.env, TRUST_PROXY_HOPS_ENV, DEFAULT_TRUST_PROXY_HOPS);
  const options: FastifyHttpOptions<Server> = {
    logger,
    // Equivalent to proxy-addr's numeric hop count: trust the socket peer
    // and each forwarded address up to `trustHops` hops back.
    trustProxy: trustHops > 0 ? (_address: string, hop: number) => hop < trustHops : false,
  };
  const app = Fastify(options);

  // On a computer the page and the API have different ports. Any page may read
  // from here by default, because there is nothing private to read.
  const origin = process.env["A11YFORGE_CORS_ORIGIN"] || "*";
  app.addHook("onRequest", async (request, reply) => {
    reply.header("access-control-allow-origin", origin);
    reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
    reply.header("access-control-allow-headers", "content-type, accept, x-a11yforge-passcode");
    if (request.method === "OPTIONS") return reply.status(204).send();
  });

  app.get<{ Reply: ApiHealth }>("/health", async (_request, reply) => reply.send({
    status: "ok",
    service: "a11yforge-api",
    version: process.env["A11YFORGE_VERSION"] || null,
    modelConfigured: hasModelKey(),
    dataDirWritable: await canWrite(),
    runPasscodeRequired: runPasscode() !== null,
    runsRemainingToday: limits.runsPerDay.remaining,
  }));

  registerRepairRoutes(app, limits, repair);
  registerExplorationRoutes(app, limits);
  registerSourceRoutes(app, limits);
  return app;
}

async function main(): Promise<void> {
  loadSettings();
  const app = buildServer();
  if (!hasModelKey()) app.log.info("MODEL_API_KEY is not set. Everything works without it, but no new AI repair can be started.");
  else if (runPasscode() === null) app.log.warn("MODEL_API_KEY is set without A11YFORGE_RUN_PASSCODE, so anyone who can open this site can start repairs that cost money, up to the limit for a day.");
  if (!await canWrite()) app.log.warn(`Nothing can be saved in ${dataDir()}, so scans and repairs will fail.`);
  try {
    await app.listen({ port: Number(process.env["PORT"] || 3001), host: process.env["HOST"] || "127.0.0.1" });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) void main();
