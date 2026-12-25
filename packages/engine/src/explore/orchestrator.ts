import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import {
  ExplorationPolicySchema,
  ExplorationRunSchema,
  ExplorationStageSchema,
  type ExplorationEvent,
  type ExplorationLimitation,
  type ExplorationPolicy,
  type ExplorationRun,
  type ExplorationStage,
  type Fix,
  type PageSurface,
  type ProbeResult,
  type WebTarget,
} from "@a11yforge/shared";
import { MissingBrowserError, openBrowser } from "../browser.js";
import { createTargetGuard, TargetRejectedError, validateTargetUrl } from "./target.js";
import {
  collectPageSurface,
  filterNavigableSameOriginLinks,
  snapshotAbsoluteLinks,
  waitForStablePage,
} from "./surface.js";
import { affectedBy, projectFindings, type FixesByResult } from "./findings.js";
import { fixBehavior } from "./fixes/behavior-fixes.js";
import { fixRules } from "./fixes/rule-fixes.js";
import { axeProbe } from "./probes/axe-probe.js";
import { keyboardProbe } from "./probes/keyboard-probe.js";
import { dialogProbe } from "./probes/dialog-probe.js";
import { reachProbe } from "./probes/reach-probe.js";
import { tabsProbe } from "./probes/tabs-probe.js";
import { disclosureProbe } from "./probes/disclosure-probe.js";
import type { AccessibilityProbe, ProbeContext } from "./probes/types.js";
import { installPageTools } from "./page-tools.js";
import { openPracticeTab } from "./practice-tab.js";

/**
 * Phase 8 — universal exploration orchestrator.
 *
 * Drives a real Chromium instance through bounded same-origin discovery and
 * generic accessibility probes. Zero model calls: every assertion outcome
 * comes from browser measurements. Safe by default: unsafe request targets
 * are aborted before fetch, forms are never submitted, and probes that press
 * controls do it in a practice tab that cannot send data or leave the page.
 */

const ALL_PROBES: AccessibilityProbe[] = [axeProbe, reachProbe, keyboardProbe, dialogProbe, disclosureProbe, tabsProbe];

export class ExplorationCancelledError extends Error {
  constructor() {
    super("Exploration cancelled by the user.");
    this.name = "ExplorationCancelledError";
  }
}

export interface RunExplorationOptions {
  runId: string;
  entryUrl: string;
  policy?: Partial<ExplorationPolicy>;
  /** Directory holding `<runId>/` artifact folders. */
  runsDir: string;
  allowPrivate?: boolean;
  emit?: (event: Omit<ExplorationEvent, "eventId" | "runId" | "sequence" | "timestamp">) => void;
  signal?: AbortSignal;
  /** Gets what went wrong in full, for whoever runs the server. Visitors are told in plain words. */
  onProblem?: (problem: unknown) => void;
}

function stageState(
  done: ExplorationStage[],
  current: ExplorationStage | null,
): ExplorationRun["stages"] {
  return ExplorationStageSchema.options.map((stage) => ({
    stage,
    state: (done.includes(stage) ? "passed" : current === stage ? "running" : "pending") as
      | "pending"
      | "running"
      | "passed"
      | "failed"
      | "skipped",
  }));
}

/** Counts visible password fields — a generic authentication signal. */
function snapshotPasswordFieldCount(): number {
  const fields = Array.from(document.querySelectorAll('input[type="password"]'));
  return fields.filter((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    return window.getComputedStyle(el).display !== "none";
  }).length;
}

export async function runExploration(options: RunExplorationOptions): Promise<ExplorationRun> {
  const policy = ExplorationPolicySchema.parse(options.policy ?? {});
  const startedAt = new Date().toISOString();
  const runDir = join(options.runsDir, options.runId);
  await mkdir(runDir, { recursive: true });
  const pageCaptures: NonNullable<ExplorationRun["pageCaptures"]> = [];
  let pageNumber = 0;

  const emit = (
    stage: ExplorationStage,
    status: ExplorationEvent["status"],
    message: string,
    more: { step?: boolean; screenshot?: string | null } = {},
  ): void => {
    options.emit?.({ stage, status, message, page: pageNumber, step: false, screenshot: null, ...more });
  };

  const checkCancelled = (): void => {
    if (options.signal?.aborted === true) throw new ExplorationCancelledError();
  };

  const deadline = Date.now() + policy.maxDurationMs;
  const outOfTime = (): boolean => Date.now() >= deadline;

  const pagesVisited: string[] = [];
  const surfaces: PageSurface[] = [];
  const probeResults: ProbeResult[] = [];
  const limitations: ExplorationLimitation[] = [];
  const screenshotNames: string[] = [];
  const doneStages: ExplorationStage[] = [];
  const fixes: FixesByResult = new Map();
  const pageFixes: ExplorationRun["pageFixes"] = [];

  /** Saves everything collected so far as the result of this run. */
  const finish = async (state: ExplorationRun["state"], target: WebTarget, error: string | null = null): Promise<ExplorationRun> => {
    const run = ExplorationRunSchema.parse({
      runId: options.runId,
      target,
      state,
      stages: stageState(doneStages, null),
      pagesVisited,
      surfaces,
      probeResults,
      findings: projectFindings(probeResults, fixes),
      limitations,
      screenshots: screenshotNames,
      startedAt,
      finishedAt: new Date().toISOString(),
      error,
      pageCaptures,
      pageFixes,
    });
    await writeFile(join(runDir, "exploration.json"), `${JSON.stringify(run, null, 2)}\n`, "utf8");
    return run;
  };

  // Entry validation happens before any browser starts.
  let validated: { normalizedUrl: string; origin: string; hostname: string };
  try {
    validated = await validateTargetUrl(options.entryUrl, { allowPrivate: options.allowPrivate });
  } catch (error) {
    const message =
      error instanceof TargetRejectedError ? error.message : "That website address could not be tested.";
    emit("opening", "failed", message);
    const target: WebTarget = {
      targetId: options.runId,
      entryUrl: options.entryUrl,
      normalizedUrl: options.entryUrl,
      origin: "",
      createdAt: startedAt,
      policy,
    };
    limitations.push({ code: "invalid-target", message, pageUrl: options.entryUrl });
    return finish("FAILED", target, message);
  }

  const target: WebTarget = {
    targetId: options.runId,
    entryUrl: options.entryUrl,
    normalizedUrl: validated.normalizedUrl,
    origin: validated.origin,
    createdAt: startedAt,
    policy,
  };

  const guard = createTargetGuard({ allowPrivate: options.allowPrivate });
  let screenshotCounter = 0;
  let reservedCaptures = 0;

  let browser: Browser | null = null;
  try {
    emit("opening", "running", `Opening ${validated.hostname} in a real browser.`);
    // Pages that glide to where they scroll would still be moving when a check looks at them.
    browser = await openBrowser({ args: ["--disable-smooth-scrolling"] });
    // A service worker could fetch addresses the guard below never sees.
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    await context.addInitScript(installPageTools);
    // Proactive SSRF guard: unsafe navigation targets never fetch.
    // Non-http(s) subresources (data:, blob:) are page-local and allowed;
    // every http(s) request is revalidated against the target policy.
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      if (!url.startsWith("http:") && !url.startsWith("https:")) {
        await route.continue().catch(() => undefined);
        return;
      }
      if (await guard.checkUrl(url)) {
        await route.continue().catch(() => undefined);
      } else {
        await route.abort().catch(() => undefined);
      }
    });
    const page = await context.newPage();

    let capturing = 0;
    const captureScreenshot = async (target: Page, overview = false): Promise<string | null> => {
      const limit = policy.maxScreenshots - (overview ? 0 : reservedCaptures);
      if (screenshotNames.length + capturing >= limit || outOfTime()) return null;
      const name = `screenshot-${screenshotCounter}.png`;
      screenshotCounter += 1;
      capturing += 1;
      try {
        await target.screenshot({ path: join(runDir, name), timeout: Math.min(5000, Math.max(1, deadline - Date.now())) });
        screenshotNames.push(name);
        return name;
      } catch {
        if (overview) limitations.push({ code: "capture-failed", message: "The page opened, but its visual capture could not finish. Other recorded checks remain available.", pageUrl: target.url() });
        return null;
      } finally {
        capturing -= 1;
      }
    };

    let fixImages = 0;
    const saveImages = async (before: Buffer, after: Buffer): Promise<Fix["images"]> => {
      const names = { before: `fix-${fixImages}-before.png`, after: `fix-${fixImages}-after.png` };
      fixImages += 1;
      await Promise.all([writeFile(join(runDir, names.before), before), writeFile(join(runDir, names.after), after)]);
      return names;
    };

    const capturePage = async (pageUrl: string): Promise<void> => {
      const screenshot = await captureScreenshot(page, true);
      if (screenshot === null) return;
      pageCaptures.push({ pageUrl, screenshot, title: await page.title().catch(() => "") });
      emit(pageNumber === 1 ? "opening" : "exploring", "running", `Opened ${pageUrl}.`, { step: true, screenshot });
    };

    /** Reports what one tab is doing. A new picture comes with the latest words. */
    const follow = (stage: ExplorationStage, doing: string): Pick<ProbeContext, "say"> & { shoot: (target: Page) => Promise<string | null> } => {
      let latest = doing;
      emit(stage, "running", doing);
      const say: ProbeContext["say"] = (message, screenshot = null) => {
        latest = message;
        emit(stage, "running", message, { step: true, screenshot });
      };
      return {
        say,
        shoot: async (target) => {
          const screenshot = await captureScreenshot(target);
          if (screenshot !== null) say(latest, screenshot);
          return screenshot;
        },
      };
    };

    const queue: string[] = [validated.normalizedUrl];
    const seen = new Set<string>([validated.normalizedUrl]);

    // Links that lead nowhere do not count as pages, but they cannot go on forever.
    let attemptsLeft = policy.maxPages * 2;
    while (queue.length > 0 && pagesVisited.length < policy.maxPages && attemptsLeft > 0) {
      attemptsLeft -= 1;
      reservedCaptures = 0;
      checkCancelled();
      if (outOfTime()) {
        limitations.push({
          code: "time-budget-exceeded",
          message: `Exploration stopped after the ${Math.round(policy.maxDurationMs / 1000)}-second budget; results cover the pages tested so far.`,
          pageUrl: "",
        });
        break;
      }
      const pageUrl = queue.shift();
      if (pageUrl === undefined) break;
      const isFirst = pagesVisited.length === 0;
      pageNumber = pagesVisited.length + 1;
      emit(isFirst ? "opening" : "exploring", "running", isFirst ? `Opening ${pageUrl}.` : `Exploring ${pageUrl}.`);

      let responseStatus: number | null = null;
      let incompleteNavigation = false;
      const previousUrl = page.url();
      try {
        const response = await page.goto(pageUrl, {
          waitUntil: "domcontentloaded",
          timeout: policy.navigationTimeoutMs,
        });
        responseStatus = response?.status() ?? null;
      } catch (error) {
        const reason = error instanceof ExplorationCancelledError ? "cancelled" : "unreachable";
        if (reason === "cancelled") throw error;
        incompleteNavigation = error instanceof Error && error.name === "TimeoutError" && page.url() !== previousUrl
          && await page.evaluate(() => document.readyState !== "loading" && document.body !== null && document.body.childElementCount > 0).catch(() => false);
        limitations.push({
          code: "navigation-failed",
          message: `Could not load ${pageUrl}. The site may be down, blocking automated browsers, or unreachable from here.`,
          pageUrl,
        });
        emit("exploring", "failed", `Could not load ${pageUrl}.`);
        if (!incompleteNavigation) continue;
      }

      // Every redirect hop already passed the request guard; revalidate the
      // final URL explicitly so a safe entry can never settle on private content.
      const finalUrl = page.url();
      if (!(await guard.checkUrl(finalUrl))) {
        const reason = (await guard.rejectionReason(finalUrl)) ?? "That redirect target cannot be tested.";
        limitations.push({ code: "redirect-blocked", message: `${pageUrl} redirected somewhere unsafe: ${reason}`, pageUrl });
        emit("exploring", "failed", "That page redirected somewhere unsafe, so it was skipped.");
        continue;
      }
      if (incompleteNavigation) {
        await capturePage(finalUrl);
        continue; // Visible partial content is evidence, not a completed accessibility test.
      }
      if (responseStatus !== null && responseStatus >= 400) {
        // Preserve what the server actually displayed, without testing its error page.
        await capturePage(finalUrl);
        limitations.push({
          code: "page-unavailable",
          message: `The server answered ${responseStatus} for ${finalUrl}, so there was no usable page to test.`,
          pageUrl: finalUrl,
        });
        continue;
      }

      await waitForStablePage(page, policy.navigationTimeoutMs);
      checkCancelled();
      // Capture independently of axe and interaction probes, which can fail or time out.
      await capturePage(finalUrl);

      if (!doneStages.includes("opening")) {
        doneStages.push("opening");
        emit("opening", "passed", "Website opened.");
      }

      // Generic authentication signal: a password field on a page we did
      // not land on directly means a login wall redirected us.
      const passwordFields = await page.evaluate(snapshotPasswordFieldCount).catch(() => 0);
      if (passwordFields > 0 && finalUrl !== pageUrl) {
        // A visible sign-in page is still valid visual evidence for the tour.
        // Capture it before stopping; it is never a finding about private content.
        limitations.push({
          code: "authentication-required",
          message: "This site redirected to a sign-in page. A11yForge does not sign in or guess credentials, so testing stopped at the login wall.",
          pageUrl: finalUrl,
        });
        emit("exploring", "skipped", "Sign-in required — testing stopped at the login wall.");
        pagesVisited.push(finalUrl);
        break;
      }

      const surface = await collectPageSurface(page, pageUrl, finalUrl);
      pagesVisited.push(finalUrl);
      surfaces.push(surface);
      emit("exploring", "passed", `Mapped ${finalUrl} (${surface.keyboardOrderSize} keyboard stops, ${surface.buttonCount} buttons).`);

      // Discover more same-origin pages (bounded).
      if (pagesVisited.length < policy.maxPages) {
        const rawLinks = await page.evaluate(snapshotAbsoluteLinks).catch(() => []);
        for (const link of filterNavigableSameOriginLinks(rawLinks, validated.origin)) {
          if (seen.has(link)) continue;
          seen.add(link);
          queue.push(link);
        }
      }

      // Probes run against live state, most observational first.
      reservedCaptures = Math.min(queue.length, Math.max(0, policy.maxPages - pagesVisited.length));
      let practiceTab: Page | null = null;
      const closePracticeTab = async (): Promise<void> => {
        await practiceTab?.close().catch(() => undefined);
        practiceTab = null;
      };
      const probeCtx: Omit<ProbeContext, "say" | "captureScreenshot"> = {
        targetId: target.targetId,
        page,
        pageUrl: finalUrl,
        surface,
        maxTabSteps: policy.maxTabStepsPerPage,
        limit: (code, message) => { limitations.push({ code, message, pageUrl: finalUrl }); },
        freshPage: async () => {
          await closePracticeTab();
          practiceTab = await openPracticeTab(context, finalUrl, policy.navigationTimeoutMs);
          return practiceTab;
        },
        checkCancelled,
        outOfTime,
      };
      const runProbes = async (probes: AccessibilityProbe[]): Promise<ProbeResult[]> => {
        const results: ProbeResult[] = [];
        for (const probe of probes) {
          checkCancelled();
          if (outOfTime()) break;
          if (!probe.applicable(surface)) continue;
          const stage = probe === axeProbe ? "scanning" : "interacting";
          const { say, shoot } = follow(stage, probe.doing);
          try {
            const own = probe.pressesControls ? await probeCtx.freshPage() : page;
            results.push(...(await probe.execute({ ...probeCtx, page: own, say, captureScreenshot: () => shoot(probe.pressesControls ? practiceTab ?? own : page) })));
          } catch (error) {
            if (error instanceof ExplorationCancelledError) throw error;
            limitations.push({
              code: "probe-error",
              message: `One check (${probe.id}) could not finish on ${finalUrl}; its area is reported as untested rather than guessed.`,
              pageUrl: finalUrl,
            });
          } finally {
            if (probe.pressesControls) await closePracticeTab();
          }
          if (stage === "scanning") emit(stage, "passed", "Finished the automated rules.");
        }
        return results;
      };
      // Checks that only look, and checks that press things, use different tabs, so they can run side by side.
      const found = (await Promise.all([
        runProbes(ALL_PROBES.filter((probe) => !probe.pressesControls)),
        runProbes(ALL_PROBES.filter((probe) => probe.pressesControls)),
      ])).flat();
      emit("interacting", "passed", "Finished the keyboard checks.");
      probeResults.push(...found);
      const failed = found.filter((result) => result.status === "failed");

      // Try a fix for everything that failed, and keep the ones that work.
      const rules = failed.find((result) => result.probeId === "page-axe-scan");
      const behaviors = failed.filter((result) => result !== rules);
      const total = { before: behaviors.reduce((sum, result) => sum + affectedBy(result), 0), after: 0 };
      total.after = total.before;
      const unfinished: string[] = [];
      if (failed.length > 0 && !outOfTime()) {
        const { say, shoot } = follow("fixing", "Trying fixes in the browser and checking again.");
        const fixAutomated = async (): Promise<void> => {
          if (rules === undefined) return;
          try {
            const result = await fixRules({ page, say, saveImages, checkCancelled, outOfTime });
            fixes.set(rules, result.fixes);
            total.before += result.before;
            total.after += result.after;
          } catch (error) {
            if (error instanceof ExplorationCancelledError) throw error;
            unfinished.push(error instanceof Error ? error.message : "unknown");
            total.before += rules.evidence.length;
            total.after += rules.evidence.length;
          }
        };
        const fixBehaviors = async (): Promise<void> => {
          try {
            const result = await fixBehavior({ ...probeCtx, say, saveImages, captureScreenshot: () => shoot(practiceTab ?? page) }, behaviors);
            for (const [source, fix] of result.fixes) {
              fixes.set(source, new Map([[source.evidence[0]?.kind ?? "", fix]]));
              total.after -= fix.fixed;
            }
            unfinished.push(...result.unfinished);
          } finally {
            await closePracticeTab();
          }
        };
        await Promise.all([fixAutomated(), fixBehaviors()]);
        emit("fixing", "passed", "Finished trying fixes.");
        if (unfinished.length > 0) {
          limitations.push({ code: "fix-error", message: `Not every fix for ${finalUrl} could be tried out, so some problems are listed without one.`, pageUrl: finalUrl });
          for (const reason of unfinished) options.onProblem?.(new Error(`A fix for ${finalUrl} could not be tried: ${reason}`));
        }
      }
      pageFixes.push({ pageUrl: finalUrl, ...total });

      for (const stage of ["exploring", "scanning", "interacting", "fixing"] as const) if (!doneStages.includes(stage)) doneStages.push(stage);
    }

    emit("reviewing", "running", "Reviewing the collected evidence.");
    doneStages.push("reviewing", "done");
    emit("done", "passed", `Test complete: ${pagesVisited.length} ${pagesVisited.length === 1 ? "page" : "pages"} tested.`);
    return await finish("COMPLETED", target);
  } catch (error) {
    if (error instanceof ExplorationCancelledError) {
      emit("done", "skipped", "Test cancelled.");
      return await finish("CANCELLED", target);
    }
    options.onProblem?.(error);
    const message = error instanceof MissingBrowserError ? error.message : "The scan broke off because of an error in A11yForge or in its browser. Please try again.";
    emit("done", "failed", message);
    return await finish("FAILED", target, message);
  } finally {
    // Never leave Chromium behind: cancelled, failed, or finished.
    await browser?.close().catch(() => undefined);
  }
}
