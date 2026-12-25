import { createServer, type IncomingMessage } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExplorationFinding, ExplorationPolicy, ExplorationRun, Fix } from "@a11yforge/shared";
import { runExploration, type RunExplorationOptions } from "./orchestrator.js";

/** Small real websites for scanner tests: nothing here is used by the product. */

export interface TestPage {
  html: string;
  headers?: Record<string, string>;
  /** Answers only after this many milliseconds. */
  delay?: number;
}

export interface TestSite {
  origin: string;
  runsDir: string;
  /** Every request the site received, as "METHOD /path". */
  requests: string[];
  scan: (path: string, policy?: Partial<ExplorationPolicy>, emit?: RunExplorationOptions["emit"]) => Promise<ExplorationRun>;
  close: () => Promise<void>;
}

/** Wraps body markup in a page that has no accessibility problems of its own. */
export function pageOf(body: string, head = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title>${head}</head><body><main><h1>Test page</h1>${body}</main></body></html>`;
}

/** A long list of links, and a box that stays in place while they scroll past behind it. */
export function rowsBehind(box: string, list = "", row = (n: number): string => `<a href="#r${n}">Row ${n}</a>`): string {
  const rows = Array.from({ length: 30 }, (_, index) => `<p style="height:44px;margin:0">${row(index + 1)}</p>`).join("");
  return pageOf(`<div style="${list}">${rows}</div><div style="position:fixed;background:#fff;${box}">Free delivery until Sunday</div>`);
}

export async function openTestSite(pages: Record<string, string | TestPage>): Promise<TestSite> {
  const requests: string[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    requests.push(`${request.method} ${path}`);
    const page = pages[path];
    if (page === undefined) {
      response.writeHead(404, { "content-type": "text/html" });
      response.end(pageOf("<p>Nothing here.</p>"));
      return;
    }
    const { html, headers, delay = 0 } = typeof page === "string" ? { html: page } : page;
    setTimeout(() => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers });
      response.end(html);
    }, delay);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The test site did not start.");
  const origin = `http://127.0.0.1:${address.port}`;
  const runsDir = await mkdtemp(join(tmpdir(), "a11yforge-site-"));
  return {
    origin,
    runsDir,
    requests,
    scan: async (path, policy = {}, emit = () => undefined) => {
      const broken: unknown[] = [];
      const run = await runExploration({
        runId: path.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "root",
        entryUrl: `${origin}${path}`,
        runsDir,
        allowPrivate: true,
        policy: { maxPages: 1, ...policy },
        onProblem: (problem) => broken.push(problem),
        emit,
      });
      // An empty result from a scan that never ran must not pass a "no problems" test.
      if (run.state !== "COMPLETED") throw new Error(`The scan did not complete: ${run.error}`, { cause: broken[0] });
      const unfinished = run.limitations.find((limitation) => limitation.code === "probe-error");
      if (unfinished !== undefined) throw new Error(unfinished.message);
      if (broken.length > 0) throw new Error(broken.map(String).join("; "));
      return run;
    },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await rm(runsDir, { recursive: true, force: true });
    },
  };
}

/** Findings that claim a real problem, as opposed to notes about what was tested. */
export function problemsOf(run: ExplorationRun): string[] {
  return run.findings
    .filter((finding) => finding.category === "confirmed-failure" || finding.category === "automated-finding")
    .map((finding) => finding.problem);
}

/** The problems that the fixes for the page do not solve completely. */
export const leftOver = (run: ExplorationRun): string[] =>
  run.findings.filter(({ affected, fix }) => (fix?.fixed ?? 0) < affected).map(({ problem }) => problem);

export function findingFor(run: ExplorationRun, problem: string): ExplorationFinding | undefined {
  return run.findings.find((finding) => finding.problem === problem);
}

export function fixFor(run: ExplorationRun, problem: string): Fix {
  const finding = findingFor(run, problem);
  if (finding === undefined) throw new Error(`The scan did not report ${problem}. It reported: ${problemsOf(run).join(", ") || "nothing"}.`);
  if (finding.fix === null) throw new Error(`No fix was found for ${problem}.`);
  return finding.fix;
}
