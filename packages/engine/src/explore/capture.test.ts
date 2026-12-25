import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PROBES, runExploration, type RunExplorationOptions } from "./orchestrator.js";
import { whyUnavailable } from "./unavailable.js";

type LiveEvent = Parameters<NonNullable<RunExplorationOptions["emit"]>>[0];

describe("visual evidence at access boundaries", () => {
  const server = createServer((request, response) => {
    if (request.url === "/pending.js") {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.write("/* Deliberately unfinished dependency. */");
      return;
    }
    if (request.url === "/stalled") return; // No document is committed.
    if (request.url === "/late") {
      setTimeout(() => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end('<!doctype html><html lang="en"><head><title>Late</title></head><body><main><h1>Late</h1><button type="button">Details</button><button aria-expanded="false">More</button><div role="tablist"><button role="tab">One</button></div></main></body></html>');
      }, 4_900);
      return;
    }
    if (request.url === "/long") {
      // Every look at a control takes long here, because something keeps changing at the other end of the screen.
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html lang="en"><head><title>Long</title><style>a:focus { outline: none }</style></head><body><main><h1>Long</h1><p><a href="/sign-in">Next page</a></p>
        <div style="columns:4">${Array.from({ length: 80 }, (_, index) => `<p><a href="#${index}">Link ${index + 1}</a></p>`).join("")}</div></main>
        <div id="far" style="position:fixed;right:0;bottom:0;width:90px;height:60px"></div><script>let n = 0; setInterval(() => { n += 40; far.style.background = "hsl(" + n + " 80% 60%)"; }, 60);</script></body></html>`);
      return;
    }
    if (request.url === "/before-stall") {
      response.writeHead(200, { "content-type": "text/html", "content-security-policy": "script-src 'none'" });
      response.end('<!doctype html><html lang="en"><head><title>First page</title></head><body><main><h1>First page</h1><a href="/stalled">Next</a></main></body></html>');
      return;
    }
    if (request.url === "/partial") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<!doctype html><html><head><title>Partial page</title><script defer src="/pending.js"></script></head><body><h1>Visible before dependencies finish</h1></body></html>');
      return;
    }
    if (request.url === "/public" || request.url === "/second") {
      // The page takes the name the automated rules need, so that check cannot start.
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<!doctype html><html lang="en"><head><title>Public page</title><script>Object.defineProperty(window, "axe", { value: {} })</script></head><body><main><h1>Public content</h1><a href="/second">Next page</a></main></body></html>');
      return;
    }
    if (request.url === "/entry" || request.url === "/sent-on") {
      response.writeHead(302, { location: request.url === "/entry" ? "/sign-in" : "/unavailable?token=12345" });
      response.end();
      return;
    }
    const refused = request.url?.startsWith("/unavailable") === true;
    response.writeHead(refused ? 403 : 200, { "content-type": "text/html" });
    response.end(refused
      ? "<!doctype html><html><body><h1>Access unavailable</h1></body></html>"
      : '<!doctype html><html><body><h1>Sign in</h1><label>Password<input type="password"></label></body></html>');
  });
  let origin = "";
  let runsDir = "";
  before(async () => {
    runsDir = await mkdtemp(join(tmpdir(), "a11yforge-access-capture-"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    origin = `http://127.0.0.1:${address.port}`;
  });
  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(runsDir, { recursive: true, force: true });
  });
  for (const [path, code] of [["/entry", "authentication-required"], ["/unavailable", "page-unavailable"]] as const) {
    it(`retains the visible ${code} page without probing protected content`, async () => {
      const runId = code;
      const run = await runExploration({ runId, entryUrl: `${origin}${path}`, runsDir, allowPrivate: true, policy: { maxPages: 1 } });
      assert.equal(run.state, "COMPLETED");
      assert.equal(run.limitations[0]?.code, code);
      assert.equal(run.limitations[0]?.message, path === "/entry" ? "This site leads to a sign-in page. This check does not sign in, so it stopped there." : whyUnavailable(403, `${origin}${path}`));
      assert.equal(run.screenshots.length, 1);
      assert.equal(run.pageCaptures?.[0]?.screenshot, run.screenshots[0]);
      assert.equal(run.pageCaptures?.[0]?.pageUrl, `${origin}${path === "/entry" ? "/sign-in" : path}`);
      assert.deepEqual(run.probeResults, []);
      assert.deepEqual(run.findings, []);
      const image = await readFile(join(runsDir, runId, run.screenshots[0]!));
      assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      assert.ok(image.length > 1000);
    });
  }
  it("names the address that was asked for, not where the site sent the browser", async () => {
    const run = await runExploration({ runId: "sent-on", entryUrl: `${origin}/sent-on`, runsDir, allowPrivate: true, policy: { maxPages: 1 } });
    assert.equal(run.limitations[0]?.message, whyUnavailable(403, `${origin}/sent-on`));
  });
  it("explains an address that it does not open, without starting a browser", async () => {
    for (const [entryUrl, reason] of [["not a website", /^"not a website" is not a website address\.$/], [`${origin}/public`, /^127\.0\.0\.1 is not on the public internet/]] as const) {
      const run = await runExploration({ runId: "refused", entryUrl, runsDir, allowPrivate: false });
      assert.equal(run.state, "FAILED");
      assert.match(run.error ?? "", reason);
      assert.deepEqual([run.target.entryUrl, run.pagesVisited, run.screenshots], [entryUrl, [], []]);
    }
  });
  it("honors a zero screenshot budget at a sign-in boundary", async () => {
    const run = await runExploration({ runId: "no-capture-budget", entryUrl: `${origin}/entry`, runsDir, allowPrivate: true, policy: { maxPages: 1, maxScreenshots: 0 } });
    assert.equal(run.limitations[0]?.code, "authentication-required");
    assert.deepEqual(run.screenshots, []);
    assert.deepEqual(run.probeResults, []);
  });
  it("captures every visited page even when axe cannot run and the screenshot budget is tight", async () => {
    const events: LiveEvent[] = [];
    const problems: unknown[] = [];
    const run = await runExploration({
      runId: "independent-captures", entryUrl: `${origin}/public`, runsDir, allowPrivate: true, policy: { maxPages: 2, maxScreenshots: 2, maxTabStepsPerPage: 3 },
      emit: (event) => events.push(event), onProblem: (problem) => problems.push(problem),
    });
    assert.equal(run.state, "COMPLETED");
    assert.deepEqual(run.pagesVisited, [`${origin}/public`, `${origin}/second`]);
    assert.equal(run.screenshots.length, 2);
    assert.equal(run.pageCaptures?.length, 2);
    assert.deepEqual(run.pageCaptures?.map((capture) => capture.pageUrl), run.pagesVisited);
    assert.ok(run.pageCaptures?.every((capture) => run.screenshots.includes(capture.screenshot)));
    const broken = run.limitations.filter((limitation) => limitation.code === "probe-error");
    assert.deepEqual(broken.map(({ message, pageUrl }) => [message, pageUrl]), run.pagesVisited.map((url) => ["One check broke off, so these results say nothing about it: the automated rules.", url]));
    assert.equal(problems.length, 2, "whoever runs the server can see what went wrong");
    const rules = events.filter(({ stage, step }) => stage === "scanning" && !step);
    assert.deepEqual([...new Set(rules.map(({ status }) => status))], ["running", "failed"], "a check that broke off has not finished");
    assert.ok(events.some(({ stage, status }) => stage === "interacting" && status === "passed"), "the others have");
  });
  it("names every check that there was no time for", async () => {
    const events: LiveEvent[] = [];
    const run = await runExploration({ runId: "late", entryUrl: `${origin}/late`, runsDir, allowPrivate: true, policy: { maxPages: 1, maxDurationMs: 5_000 }, emit: (event) => events.push(event) });
    assert.equal(run.state, "COMPLETED");
    const limit = run.limitations.find(({ code }) => code === "time-budget-exceeded");
    assert.match(limit?.message ?? "", /^There was not enough time to finish this page, so this may be incomplete: /);
    assert.equal(limit?.pageUrl, `${origin}/late`);
    const done = new Set(run.probeResults.map(({ probeId }) => probeId));
    const missing = ALL_PROBES.filter(({ id }) => !done.has(id));
    assert.ok(missing.length > 0);
    for (const { name } of missing) assert.ok(limit?.message.includes(name), `${name} in: ${limit?.message}`);
    assert.ok(!events.some(({ stage, status }) => (stage === "interacting" || stage === "scanning") && status === "passed"), "nothing was finished");
  });
  it("leaves time for the pages after a slow one", async () => {
    const run = await runExploration({ runId: "slow-first", entryUrl: `${origin}/long`, runsDir, allowPrivate: true, policy: { maxPages: 2, maxDurationMs: 16_000 } });
    assert.deepEqual(run.pagesVisited, [`${origin}/long`, `${origin}/sign-in`]);
    assert.deepEqual(run.limitations.map(({ code, pageUrl }) => [code, pageUrl]), [["focus-not-judged", `${origin}/long`]]);
    assert.ok(run.probeResults.some(({ probeId, pageUrl }) => probeId === "keyboard-traversal" && pageUrl.endsWith("/sign-in")), "the second page was checked");
  });
  it("gives a check more time the more pages it covers", async () => {
    const limitFor = async (maxPages: number): Promise<number> => (await runExploration({ runId: `limit-${maxPages}`, entryUrl: `${origin}/sign-in`, runsDir, allowPrivate: true, policy: { maxPages } })).target.policy.maxDurationMs / 60_000;
    assert.deepEqual(await Promise.all([1, 3, 25].map(limitFor)), [2, 4, 10]);
  });
  it("retains visible partial content on navigation timeout without claiming it was tested", async () => {
    const run = await runExploration({ runId: "partial-navigation", entryUrl: `${origin}/partial`, runsDir, allowPrivate: true, policy: { maxPages: 1, navigationTimeoutMs: 1000 } });
    assert.equal(run.state, "COMPLETED");
    assert.equal(run.pageCaptures?.[0]?.pageUrl, `${origin}/partial`);
    assert.equal(run.screenshots.length, 1);
    assert.deepEqual(run.probeResults, []);
    assert.ok(run.limitations.some((limitation) => limitation.code === "navigation-failed"));
  });
  it("never reuses the previous document as a capture of an uncommitted navigation", async () => {
    const run = await runExploration({ runId: "stale-document", entryUrl: `${origin}/before-stall`, runsDir, allowPrivate: true, policy: { maxPages: 2, navigationTimeoutMs: 1000, maxTabStepsPerPage: 3 } });
    assert.equal(run.pageCaptures?.length, 1);
    assert.equal(run.pageCaptures?.[0]?.pageUrl, `${origin}/before-stall`);
    assert.ok(run.limitations.some((limitation) => limitation.code === "navigation-failed" && limitation.pageUrl === `${origin}/stalled`));
  });
});
