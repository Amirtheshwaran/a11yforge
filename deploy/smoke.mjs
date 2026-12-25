#!/usr/bin/env node
// Smoke test of a running deployment through its one public port.
// Usage: node deploy/smoke.mjs <base-url> [scan-target-url]
// Set SMOKE_SKIP_SCAN=1 for a light check that skips the real website scan.
//
// Makes real requests, including one real website scan. It never asks a model:
// a new repair is only asked for where the server has to refuse it.

const baseUrl = (process.argv[2] ?? "").replace(/\/$/, "");
const scanTarget = process.argv[3] ?? "https://example.com/";
if (baseUrl === "") {
  console.error("Usage: node deploy/smoke.mjs <base-url> [scan-target-url]");
  process.exit(2);
}

const STARTUP_TIMEOUT_MS = 180_000;
const SCAN_TIMEOUT_MS = 180_000;
const api = `${baseUrl}/backend`;
let failures = 0;

function check(name, passed, detail = "") {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
  if (!passed) failures += 1;
}

/** Every response body is read to the end so its connection can be reused. */
async function request(url, init) {
  const res = await fetch(url, init);
  const body = await res.text();
  return { status: res.status, ok: res.ok, contentType: res.headers.get("content-type") ?? "", body };
}

function postJson(url, body) {
  return request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function waitForHealth() {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await request(`${api}/health`);
      if (res.ok) return JSON.parse(res.body);
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

/** Reads the proxied SSE stream until it ends, counting real stage events. */
async function readEvents(runId) {
  const res = await fetch(`${api}/explorations/${runId}/events`, {
    signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
  });
  const decoder = new TextDecoder();
  const arrivals = [];
  for await (const chunk of res.body) {
    const text = decoder.decode(chunk);
    const count = (text.match(/^data: /gm) ?? []).length;
    for (let i = 0; i < count; i += 1) arrivals.push(Date.now());
    // The server leaves a live stream open; the client closes it on this event.
    if (text.includes('"stage":"done"') || text.includes('"done":true')) break;
  }
  return { contentType: res.headers.get("content-type") ?? "", arrivals };
}

const health = await waitForHealth();
check("API health through the proxy", health?.status === "ok", JSON.stringify(health));
if (health === null) process.exit(1);
check("runtime data directory is writable", health.dataDirWritable === true);

for (const path of ["/", "/console", "/explore/example"]) {
  const res = await request(`${baseUrl}${path}`);
  check(`page ${path}`, res.ok, String(res.status));
}

const demo = JSON.parse((await request(`${api}/runs/demo`)).body);
check("the recorded repair ended well", demo.state === "ACCEPTED", demo.id);
const pictures = [demo.before, ...(demo.tries ?? []).map(({ walk }) => walk)].flatMap((walk) => walk?.picture?.file ?? []);
check("the recorded repair has pictures", pictures.length > 1, String(pictures.length));
for (const picture of pictures) {
  const res = await request(`${api}/runs/${demo.id}/artifacts/${picture}`);
  check(`picture of the recorded repair: ${picture}`, res.ok && res.contentType.startsWith("image/"), String(res.status));
}

for (const target of ["http://127.0.0.1:3001/health", "http://169.254.169.254/latest/meta-data/", "http://localhost/"]) {
  const res = await postJson(`${api}/explorations`, { url: target });
  check(`private target refused: ${target}`, res.status === 400, String(res.status));
}
for (const address of ["/etc", "file:///etc"]) {
  const res = await postJson(`${api}/explorations/example/source`, { address });
  check(`not a public repository, so refused: ${address}`, res.status === 400, String(res.status));
}
const exampleCode = JSON.parse((await request(`${api}/explorations/example/source`)).body);
check("the example shows its problems in the code", exampleCode.report?.problems.length > 0, exampleCode.state);

// A new repair costs money, so a public server either cannot make one or asks for a passcode.
if (health.modelConfigured === true && health.runPasscodeRequired !== true) {
  check("not everyone can start a repair that costs money", false, "set A11YFORGE_RUN_PASSCODE, or remove MODEL_API_KEY");
} else {
  const res = await request(`${api}/runs`, { method: "POST" });
  check("not everyone can start a repair that costs money", res.status === (health.modelConfigured ? 401 : 503), String(res.status));
}

if (process.env["SMOKE_SKIP_SCAN"] === "1") {
  console.log(failures === 0 ? "\nAll smoke checks passed (scan skipped)." : `\n${failures} smoke check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

const started = await postJson(`${api}/explorations`, { url: scanTarget, maxPages: 1 });
check(`scan accepted: ${scanTarget}`, started.status === 202, String(started.status));
if (started.status !== 202) process.exit(1);
const { runId } = JSON.parse(started.body);
const stream = await readEvents(runId);
const spreadMs = stream.arrivals.length > 1 ? stream.arrivals.at(-1) - stream.arrivals[0] : 0;
check("scan progress streams as SSE", stream.contentType.includes("text/event-stream") && stream.arrivals.length > 1, `${stream.arrivals.length} events`);
// Events arriving together at the end would mean a proxy buffered the stream.
check("scan events arrive over time, not in one burst", spreadMs > 500, `${spreadMs} ms first to last`);

let run = null;
const deadline = Date.now() + SCAN_TIMEOUT_MS;
while (Date.now() < deadline) {
  run = JSON.parse((await request(`${api}/explorations/${runId}`)).body);
  if (run.finishedAt !== undefined && run.finishedAt !== null) break;
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
check("scan completed", run?.state === "COMPLETED", `${run?.state}, ${run?.findings?.length ?? "?"} findings`);
const screenshot = run?.pageCaptures?.[0]?.screenshot ?? run?.screenshots?.[0];
if (typeof screenshot === "string") {
  const image = await request(`${api}/explorations/${runId}/screenshots/${encodeURIComponent(screenshot)}`);
  check("real page screenshot is served", image.ok && image.contentType.startsWith("image/"), screenshot);
} else {
  check("real page screenshot is served", false, "the run recorded no screenshot");
}
const page = await request(`${baseUrl}/explore/${runId}`);
check("result deep link loads", page.ok, String(page.status));

// Reading the code of a site must not open addresses inside the server's own network either.
await postJson(`${api}/explorations/${runId}/source`, { address: "https://localhost/a/b" });
let source = { state: "READING" };
for (let tries = 0; source.state === "READING" && tries < 20; tries += 1) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  source = JSON.parse((await request(`${api}/explorations/${runId}/source`)).body);
}
check("private repository address refused: https://localhost/a/b", source.state === "FAILED" && /not on the public internet/.test(source.error), source.error ?? source.state);

console.log(failures === 0 ? "\nAll smoke checks passed." : `\n${failures} smoke check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
