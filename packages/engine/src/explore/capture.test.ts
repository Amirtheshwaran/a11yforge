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
    if (request.url === "/wall") {
      // Like some sites do it: the page comes first, and a script then finds that no person is there.
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html><body><p>Loading</p><script>setTimeout(() => { document.body.innerHTML = "<p>You've been blocked by network security.</p><p>File a ticket below.</p>"; }, 900); fetch("/slow-answer").catch(() => {});</script></body></html>`);
      return;
    }
    if (request.url === "/slow-answer") {
      setTimeout(() => response.end(), 1500);
      return;
    }
    if (request.url === "/broken") {
      request.socket.destroy();
      return;
    }
    const otherName = `http://localhost:${(server.address() as { port: number }).port}`;
    const sentOnTo = { "/moved": `${otherName}/home`, "/old-home": `${otherName}/home`, "/partner": `${otherName}/home`, "/sent-home": "/sent-home/" }[request.url ?? ""];
    if (sentOnTo !== undefined) {
      response.writeHead(301, { location: sentOnTo });
      response.end();
      return;
    }
    const links = { "/members": ["/entry", "/last"], "/partners": ["/partner", "/price-list", "/last"], "/last": [] }[request.url ?? ""];
    if (links !== undefined) {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html lang="en"><head><title>Links</title></head><body><main><h1>Links</h1>${links.map((href) => `<a href="${href}">Page ${href.slice(1)}</a>`).join(" ")}</main></body></html>`);
      return;
    }
    if (request.url === "/home") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<!doctype html><html lang="en"><head><title>Home</title></head><body><main><h1>Home</h1><a href="/home">Home</a> <a href="/old-home">Start</a> <a href="/last">Last</a></main></body></html>');
      return;
    }
    if (request.url === "/two-links") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<!doctype html><html lang="en"><head><title>Two links</title></head><body><main><h1>Two links</h1><a href="/broken">Broken</a> <a href="/last">Fine</a></main></body></html>');
      return;
    }
    if (request.url === "/price-list") {
      response.writeHead(200, { "content-type": "application/pdf" });
      response.end("%PDF-1.4");
      return;
    }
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
  it("keeps a picture of an error page, without checking it", async () => {
    const run = await runExploration({ runId: "refused-page", entryUrl: `${origin}/unavailable`, runsDir, allowPrivate: true, policy: { maxPages: 1 } });
    assert.equal(run.state, "COMPLETED");
    assert.deepEqual(run.limitations, [{ code: "page-unavailable", message: whyUnavailable(403, `${origin}/unavailable`), pageUrl: `${origin}/unavailable` }]);
    assert.equal(run.screenshots.length, 1);
    assert.equal(run.pageCaptures?.[0]?.screenshot, run.screenshots[0]);
    assert.equal(run.pageCaptures?.[0]?.pageUrl, `${origin}/unavailable`);
    assert.deepEqual([run.pagesVisited, run.probeResults, run.findings], [[], [], []]);
    const image = await readFile(join(runsDir, "refused-page", run.screenshots[0]!));
    assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(image.length > 1000);
  });
  it("checks a sign-in page like any other, goes on, and says that nothing behind it was checked", async () => {
    const run = await runExploration({ runId: "members", entryUrl: `${origin}/members`, runsDir, allowPrivate: true, policy: { maxPages: 3 } });
    assert.deepEqual(run.pagesVisited, [`${origin}/members`, `${origin}/sign-in`, `${origin}/last`]);
    const checks = run.probeResults.filter(({ pageUrl }) => pageUrl === `${origin}/sign-in`).map(({ probeId }) => probeId);
    assert.ok(checks.includes("keyboard-traversal") && new Set(checks).size > 1, `on the sign-in page: ${checks.join(", ")}`);
    assert.deepEqual(run.limitations.filter(({ code }) => code === "authentication-required"), [{
      code: "authentication-required", pageUrl: `${origin}/entry`,
      message: `${origin}/entry leads to a page that asks for a password. This check does not sign in, so it says nothing about what is behind it.`,
    }]);
  });
  it("does not take a home page with a place to sign in for a closed door", async () => {
    const run = await runExploration({ runId: "home-with-login", entryUrl: `${origin}/sent-home`, runsDir, allowPrivate: true, policy: { maxPages: 1 } });
    assert.deepEqual(run.pagesVisited, [`${origin}/sent-home/`]);
    assert.deepEqual(run.limitations, []);
  });
  it("leaves out what a link of the site leads to somewhere else", async () => {
    const run = await runExploration({ runId: "elsewhere", entryUrl: `${origin}/partners`, runsDir, allowPrivate: true, policy: { maxPages: 3 } });
    assert.deepEqual(run.pagesVisited, [`${origin}/partners`, `${origin}/last`]);
    assert.deepEqual(run.limitations, [{ code: "leads-elsewhere", message: `${origin}/partner leads to another website (${new URL(origin.replace("127.0.0.1", "localhost")).host}), so it was not checked.`, pageUrl: `${origin}/partner` }]);
  });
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
  it("does not take a page that turns it away for a page of the site", async () => {
    const run = await runExploration({ runId: "wall", entryUrl: `${origin}/wall`, runsDir, allowPrivate: true, policy: { maxPages: 1 } });
    assert.deepEqual([run.pagesVisited, run.probeResults, run.findings], [[], [], []]);
    assert.deepEqual(run.limitations, [{ code: "turned-away", message: `The site did not let our browser see ${origin}/wall. It showed a page that says: "You've been blocked by network security."`, pageUrl: `${origin}/wall` }]);
    assert.equal(run.pageCaptures?.length, 1, "with a picture of it");
  });
  it("opens a site that only answers without encryption, whatever was typed", async () => {
    const events: LiveEvent[] = [];
    const typed = `${origin.replace("http:", "https:")}/before-stall`;
    const run = await runExploration({ runId: "plain", entryUrl: typed, runsDir, allowPrivate: true, policy: { maxPages: 1 }, emit: (event) => events.push(event) });
    assert.deepEqual([run.pagesVisited, run.limitations], [[`${origin}/before-stall`], []]);
    assert.ok(events.some(({ stage, status, message }) => stage === "opening" && status === "running" && message === `${typed} did not open. Trying ${origin}/before-stall.`), "and says so");
  });
  it("follows the links of the site it was sent on to, and checks no page twice", async () => {
    const run = await runExploration({ runId: "moved", entryUrl: `${origin}/moved`, runsDir, allowPrivate: true, policy: { maxPages: 3 } });
    const site = origin.replace("127.0.0.1", "localhost");
    assert.deepEqual(run.pagesVisited, [`${site}/home`, `${site}/last`]);
    assert.equal(run.target.entryUrl, `${origin}/moved`, "what was typed stays as it was");
    assert.deepEqual(run.limitations.map(({ message }) => message), [`${new URL(origin).host} leads to ${new URL(site).host}, so that is the website these results are about.`]);
  });
  it("still opens the page after one that did not open", async () => {
    const run = await runExploration({ runId: "after-broken", entryUrl: `${origin}/two-links`, runsDir, allowPrivate: true, policy: { maxPages: 2 } });
    assert.deepEqual(run.pagesVisited, [`${origin}/two-links`, `${origin}/last`]);
    assert.deepEqual(run.limitations.map(({ code, pageUrl }) => [code, pageUrl]), [["navigation-failed", `${origin}/broken`]]);
  });
  it("says why a page did not open", async () => {
    const reasonFor = async (entryUrl: string): Promise<string | undefined> => {
      const run = await runExploration({ runId: "why", entryUrl, runsDir: join(runsDir, encodeURIComponent(entryUrl)), allowPrivate: true, policy: { maxPages: 1, navigationTimeoutMs: 1000 } });
      assert.deepEqual([run.pagesVisited, run.probeResults, run.limitations.length], [[], [], 1]);
      return run.limitations[0]?.message;
    };
    const unused = createServer();
    await new Promise<void>((resolve) => unused.listen(0, "127.0.0.1", resolve));
    const { port } = unused.address() as { port: number };
    await new Promise((resolve) => unused.close(resolve));
    assert.deepEqual(await Promise.all([`https://127.0.0.1:${port}/`, `${origin}/price-list`, `${origin}/stalled`, `${origin}/partial`].map(reasonFor)), [
      `Nothing answers at http://127.0.0.1:${port}/. Check the address, and whether the site is running.`,
      `${origin}/price-list is a file to download, not a web page.`,
      `${origin}/stalled took too long to open. Try again later.`,
      `${origin}/partial did not finish loading in time, so it was not checked.`,
    ]);
  });
  it("honors a zero screenshot budget at a sign-in boundary", async () => {
    const run = await runExploration({ runId: "no-capture-budget", entryUrl: `${origin}/entry`, runsDir, allowPrivate: true, policy: { maxPages: 1, maxScreenshots: 0 } });
    assert.equal(run.limitations[0]?.code, "authentication-required");
    assert.deepEqual(run.screenshots, []);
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
