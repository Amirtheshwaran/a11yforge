import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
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
  filterNavigableSameSiteLinks,
  isSamePage,
  isSameSite,
  snapshotAbsoluteLinks,
  waitForStablePage,
} from "./surface.js";
import { affectedByRule, projectFindings, type FixesByResult } from "./findings.js";
import { fixBehavior, fixRulesInDialog } from "./fixes/behavior-fixes.js";
import { fixRules } from "./fixes/rule-fixes.js";
import { axeProbe } from "./probes/axe-probe.js";
import { keyboardProbe } from "./probes/keyboard-probe.js";
import { dialogProbe } from "./probes/dialog-probe.js";
import { reachProbe } from "./probes/reach-probe.js";
import { tabsProbe } from "./probes/tabs-probe.js";
import { disclosureProbe } from "./probes/disclosure-probe.js";
import { buildProbeResult, listOf, plural, type AccessibilityProbe, type ProbeContext } from "./probes/types.js";
import { installPageTools } from "./page-tools.js";
import { calledOf, clearTheWay, findNewDialog, waitForArrival, waitForDialog, type DialogFacts } from "./dialogs.js";
import { openPracticeTab } from "./practice-tab.js";
import { isDownload, refusalIn, snapshotFewWords, whyNotOpened, whyUnavailable, withoutEncryption } from "./unavailable.js";

/**
 * Phase 8 — universal exploration orchestrator.
 *
 * Drives a real Chromium instance through bounded same-site discovery and
 * generic accessibility probes. Zero model calls: every assertion outcome
 * comes from browser measurements. Safe by default: unsafe request targets
 * are aborted before fetch, forms are never submitted, and probes that press
 * controls do it in a practice tab that cannot send data or leave the page.
 */

export const ALL_PROBES: AccessibilityProbe[] = [axeProbe, reachProbe, keyboardProbe, dialogProbe, disclosureProbe, tabsProbe];

export class ExplorationCancelledError extends Error {
  constructor() {
    super("The check was cancelled.");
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

/** How much of the time for a page its checks may take. The rest is for trying fixes. */
const SHARE_OF_CHECKS = 0.65;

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
  const seconds = Math.round(policy.maxDurationMs / 1000);

  const pagesVisited: string[] = [];
  const surfaces: PageSurface[] = [];
  const probeResults: ProbeResult[] = [];
  const limitations: ExplorationLimitation[] = [];
  const screenshotNames: string[] = [];
  const doneStages: ExplorationStage[] = [];
  const fixes: FixesByResult = new Map();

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
      error instanceof TargetRejectedError ? error.message : "That address cannot be checked.";
    emit("opening", "failed", message);
    const target: WebTarget = {
      targetId: options.runId,
      entryUrl: options.entryUrl,
      normalizedUrl: options.entryUrl,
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
    const chromium = await openBrowser({ args: ["--disable-smooth-scrolling"] });
    browser = chromium;
    /** The browser as someone has it who was never on this site. */
    const openContext = async (): Promise<BrowserContext> => {
      // A service worker could fetch addresses the guard below never sees.
      const context = await chromium.newContext({ serviceWorkers: "block", acceptDownloads: false });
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
      return context;
    };
    const context = await openContext();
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
        if (overview) limitations.push({ code: "capture-failed", message: "The page opened, but no picture of it could be taken. The other checks ran as usual.", pageUrl: target.url() });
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

    /** Dialogs that covered a page and were checked. Many sites show the same one everywhere. */
    const metDialogs = new Set<string>();
    /** Where the typed address led: "site.com" is often sent on to "www.site.com". */
    let site = validated.normalizedUrl;
    const isChecked = (url: string): boolean => pagesVisited.some((visited) => isSamePage(visited, url));
    const queue: string[] = [validated.normalizedUrl];
    const seen = new Set<string>([validated.normalizedUrl]);

    // Links that lead nowhere do not count as pages, but they cannot go on forever.
    let attemptsLeft = policy.maxPages * 2;
    while (queue.length > 0 && pagesVisited.length < policy.maxPages && attemptsLeft > 0) {
      attemptsLeft -= 1;
      reservedCaptures = 0;
      checkCancelled();
      if (outOfTime()) {
        if (!limitations.some(({ code }) => code === "time-budget-exceeded")) {
          limitations.push({ code: "time-budget-exceeded", message: `The time ran out after ${seconds} seconds. The results cover the pages checked until then.`, pageUrl: "" });
        }
        break;
      }
      const pageUrl = queue.shift();
      if (pageUrl === undefined) break;
      if (isChecked(pageUrl)) continue;
      const isFirst = pagesVisited.length === 0;
      pageNumber = pagesVisited.length + 1;
      emit(isFirst ? "opening" : "exploring", "running", `Opening ${pageUrl}.`);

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
        // Chrome shows a page of its own a moment later, which would cut off opening the next one.
        if (error instanceof Error && error.message.includes("net::ERR_")) await page.waitForURL(/^chrome-error:/, { waitUntil: "commit", timeout: 2000 }).catch(() => undefined);
        if (!isFirst && isDownload(error)) continue; // Like a link that ends in .pdf: not a page that was left out.
        const plainUrl = isFirst && !incompleteNavigation ? withoutEncryption(error, pageUrl) : null;
        if (plainUrl !== null) {
          emit("opening", "running", `${pageUrl} did not open. Trying ${plainUrl}.`);
          seen.add(plainUrl);
          queue.unshift(plainUrl);
          continue;
        }
        limitations.push({ code: "navigation-failed", message: whyNotOpened(error, pageUrl, incompleteNavigation), pageUrl });
        emit("exploring", "failed", `${pageUrl} did not open.`);
        if (!incompleteNavigation) continue;
      }

      // Every redirect hop already passed the request guard; revalidate the
      // final URL explicitly so a safe entry can never settle on private content.
      const finalUrl = page.url();
      if (!(await guard.checkUrl(finalUrl))) {
        const reason = (await guard.rejectionReason(finalUrl)) ?? "That address cannot be checked.";
        limitations.push({ code: "redirect-blocked", message: `${pageUrl} leads to another address. ${reason}`, pageUrl });
        emit("exploring", "failed", "This page leads to an address that may not be opened.");
        continue;
      }
      if (isFirst) {
        if (!isSameSite(finalUrl, site)) limitations.push({ code: "another-site", message: `${new URL(site).host} leads to ${new URL(finalUrl).host}, so that is the website these results are about.`, pageUrl: "" });
        site = finalUrl;
      }
      if (!isSameSite(finalUrl, site)) {
        const message = `${pageUrl} leads to another website (${new URL(finalUrl).host}), so it was not checked.`;
        limitations.push({ code: "leads-elsewhere", message, pageUrl });
        emit("exploring", "skipped", message);
        continue;
      }
      if (isChecked(finalUrl)) continue;
      if (incompleteNavigation) {
        await capturePage(finalUrl);
        continue; // Visible partial content is evidence, not a completed accessibility test.
      }
      if (responseStatus !== null && responseStatus >= 400) {
        // Preserve what the server actually displayed, without testing its error page.
        await capturePage(finalUrl);
        const message = whyUnavailable(responseStatus, pageUrl);
        limitations.push({ code: "page-unavailable", message, pageUrl });
        emit("exploring", "failed", message);
        continue;
      }

      await waitForStablePage(page, policy.navigationTimeoutMs);
      checkCancelled();
      // Capture independently of axe and interaction probes, which can fail or time out.
      await capturePage(finalUrl);

      // Questions about cookies and the like often come a moment after the page.
      const arrived = await waitForArrival(page, 3000).catch(() => null);
      const refusal = refusalIn(await page.evaluate(snapshotFewWords).catch(() => ({ title: "", text: "", fields: 0 })));
      if (refusal !== null) {
        const message = `The site did not let our browser see ${pageUrl}. It showed a page that says: "${refusal}"${/[.!?]$/.test(refusal) ? "" : "."}`;
        limitations.push({ code: "turned-away", message, pageUrl });
        emit("exploring", "failed", message);
        continue;
      }

      if (!doneStages.includes("opening")) {
        doneStages.push("opening");
        emit("opening", "passed", "The website is open.");
      }

      // Generic authentication signal: a password field on a page we did
      // not land on directly means a login wall redirected us. That page is
      // public, so it is checked like any other.
      const passwordFields = await page.evaluate(snapshotPasswordFieldCount).catch(() => 0);
      if (passwordFields > 0 && !isSamePage(finalUrl, pageUrl)) {
        const message = `${pageUrl} leads to a page that asks for a password. This check does not sign in, so it says nothing about what is behind it.`;
        limitations.push({ code: "authentication-required", message, pageUrl });
        emit("exploring", "running", message);
      }

      let comesAgain = arrived !== null;
      const openTab = async (firstVisit = false): Promise<Page> => {
        const tab = await openPracticeTab(firstVisit ? await openContext() : context, finalUrl, policy.navigationTimeoutMs);
        if (arrived === null || !(firstVisit || comesAgain)) return tab;
        const cameAgain = await waitForDialog(tab, arrived.selector, 4000) !== null;
        if (!firstVisit) comesAgain = cameAgain; // Many sites ask only once.
        return tab;
      };

      // A dialog in the way is closed as a visitor would, but in a tab that cannot send anything.
      let view = page;
      let arrival: DialogFacts | null = null;
      const covering = arrived?.modal === true ? arrived : null;
      const isNewDialog = covering !== null && !metDialogs.has(`${covering.selector} ${covering.givenName}`);
      if (covering !== null) {
        const called = calledOf(covering, "a dialog");
        const tab = await openTab().catch(() => null);
        const { clear, closedWith } = tab === null ? { clear: false, closedWith: null } : await clearTheWay(tab).catch(() => ({ clear: false, closedWith: null }));
        if (tab !== null && clear) {
          await tab.unrouteAll({ behavior: "ignoreErrors" });
          view = tab;
          arrival = covering;
          const title = closedWith === null ? `Checked the page behind ${called}.` : `Closed ${called} with ${closedWith} and checked the page behind it.`;
          probeResults.push(buildProbeResult({ targetId: target.targetId, pageUrl: finalUrl }, {
            probeId: "dialog-on-arrival", status: "passed", title, humanSummary: title, startedAt: new Date().toISOString(),
          }));
          emit("exploring", "running", closedWith === null ? `Going on behind ${called}.` : `Closed ${called} with ${closedWith}, to get to the page behind it.`, { screenshot: await captureScreenshot(view) });
        } else {
          await tab?.close().catch(() => undefined);
          limitations.push({ code: "dialog-in-the-way", message: `The page opened with ${called}, which could not be closed. What is behind it was only checked in part.`, pageUrl: finalUrl });
        }
        metDialogs.add(`${covering.selector} ${covering.givenName}`);
      }

      const surface = await collectPageSurface(view, pageUrl, finalUrl);
      if (arrival !== null) surface.dialogCount += 1;
      pagesVisited.push(finalUrl);
      surfaces.push(surface);
      emit("exploring", "passed", `The page has ${plural(surface.keyboardOrderSize, "stop")} for the Tab key and ${plural(surface.buttonCount, "button")}.`);

      // Discover more pages of the same site (bounded).
      if (pagesVisited.length < policy.maxPages) {
        const rawLinks = await page.evaluate(snapshotAbsoluteLinks).catch(() => []);
        for (const link of filterNavigableSameSiteLinks(rawLinks, site)) {
          if (seen.has(link)) continue;
          seen.add(link);
          queue.push(link);
        }
      }

      // Every page gets its share of the time that is left. What it does not need goes to the next ones.
      const [now, pagesLeft] = [Date.now(), 1 + Math.min(queue.length, policy.maxPages - pagesVisited.length)];
      const timeHere = Math.max(0, deadline - now) / pagesLeft;
      const timeForChecks = (): number => now + timeHere * SHARE_OF_CHECKS - Date.now();
      const checksAreOver = (): boolean => timeForChecks() <= 0;
      const pageIsOver = (): boolean => Date.now() >= now + timeHere;

      // Probes run against live state, most observational first.
      reservedCaptures = Math.min(queue.length, Math.max(0, policy.maxPages - pagesVisited.length));
      let practiceTab: Page | null = null;
      const closePracticeTab = async (): Promise<void> => {
        const own = practiceTab?.context();
        await practiceTab?.close().catch(() => undefined);
        if (own !== context) await own?.close().catch(() => undefined);
        practiceTab = null;
      };
      const probeCtx: Omit<ProbeContext, "say" | "captureScreenshot"> = {
        targetId: target.targetId,
        page: view,
        pageUrl: finalUrl,
        surface,
        arrival,
        blocked: covering !== null && arrival === null,
        openOnPage: arrival === null ? arrived?.selector ?? null : null,
        opensByItself: async ({ selector, givenName }) => {
          const open = await view.evaluate(findNewDialog, []).catch(() => null);
          return open !== null && (open.selector === selector || (givenName !== "" && open.givenName === givenName));
        },
        maxTabSteps: policy.maxTabStepsPerPage,
        limit: (code, message) => { limitations.push({ code, message, pageUrl: finalUrl }); },
        freshPage: async (firstVisit = false) => {
          await closePracticeTab();
          practiceTab = await openTab(firstVisit);
          if (!firstVisit && arrival !== null) await clearTheWay(practiceTab);
          return practiceTab;
        },
        checkCancelled,
        timeLeft: timeForChecks,
        outOfTime: checksAreOver,
      };
      const probesHere = ALL_PROBES.filter((probe) => probe.applicable(surface));
      const finished = new Set<AccessibilityProbe>();
      const brokeOff = new Set<AccessibilityProbe>();
      const endStage = (stage: ExplorationStage, complete: boolean, done: string, notDone: string): void => emit(stage, complete ? "passed" : "failed", complete ? done : notDone);
      const endRules = (): void => endStage("scanning", finished.has(axeProbe), "Finished the automated rules.", "The automated rules could not finish on this page.");
      const runProbes = async (probes: AccessibilityProbe[]): Promise<ProbeResult[]> => {
        const results: ProbeResult[] = [];
        for (const probe of probes) {
          checkCancelled();
          if (checksAreOver()) {
            if (probe === axeProbe) endRules();
            continue;
          }
          const stage = probe === axeProbe ? "scanning" : "interacting";
          const { say, shoot } = follow(stage, probe.doing);
          try {
            const own = probe.pressesControls ? await probeCtx.freshPage(probe === dialogProbe && isNewDialog) : view;
            results.push(...(await probe.execute({ ...probeCtx, page: own, say, captureScreenshot: () => shoot(probe.pressesControls ? practiceTab ?? own : view) })));
            if (!checksAreOver()) finished.add(probe);
          } catch (error) {
            if (error instanceof ExplorationCancelledError) throw error;
            brokeOff.add(probe);
            limitations.push({ code: "probe-error", message: `One check broke off, so these results say nothing about it: ${probe.name}.`, pageUrl: finalUrl });
            options.onProblem?.(error);
          } finally {
            if (probe.pressesControls) await closePracticeTab();
          }
          if (probe === axeProbe) endRules();
        }
        return results;
      };
      // Checks that only look, and checks that press things, use different tabs, so they can run side by side.
      const found = (await Promise.all([
        runProbes(probesHere.filter((probe) => !probe.pressesControls)),
        runProbes(probesHere.filter((probe) => probe.pressesControls)),
      ])).flat();
      endStage("interacting", probesHere.every((probe) => probe === axeProbe || finished.has(probe)), "Finished the keyboard checks.", "Not every keyboard check could finish on this page.");
      const cutShort = probesHere.filter((probe) => !finished.has(probe) && !brokeOff.has(probe)).map(({ name }) => name);
      probeResults.push(...found);
      const failed = found.filter((result) => result.status === "failed");

      // Try a fix for everything that failed, and keep the ones that work.
      const isInDialog = ({ evidence }: ProbeResult): boolean => evidence[0]?.data["dialog"] !== undefined;
      const [byRules, behaviors] = [failed.filter(({ probeId }) => probeId === axeProbe.id), failed.filter(({ probeId }) => probeId !== axeProbe.id)];
      const unfinished: string[] = [];
      if (failed.length > 0 && !pageIsOver()) {
        const { say, shoot } = follow("fixing", "Trying fixes in the browser and checking again.");
        const fixAutomated = async (rules: ProbeResult, tryFixes: () => Promise<Map<string, Fix> | null>): Promise<void> => {
          try {
            const result = await tryFixes();
            if (result === null) throw new Error("the dialog did not open again");
            fixes.set(rules, result);
          } catch (error) {
            if (error instanceof ExplorationCancelledError) throw error;
            unfinished.push(error instanceof Error ? error.message : "unknown");
          }
        };
        const fixOnPage = async (): Promise<void> => {
          for (const rules of byRules.filter((result) => !isInDialog(result))) await fixAutomated(rules, () => fixRules({ page: view, found: affectedByRule(rules), say, saveImages, checkCancelled, outOfTime: pageIsOver }));
        };
        const fixInPractice = async (): Promise<void> => {
          const practiceCtx = { ...probeCtx, outOfTime: pageIsOver, say, saveImages, captureScreenshot: () => shoot(practiceTab ?? view) };
          try {
            for (const rules of byRules.filter(isInDialog)) await fixAutomated(rules, () => fixRulesInDialog(practiceCtx, rules));
            const result = await fixBehavior(practiceCtx, behaviors);
            for (const [source, fix] of result.fixes) fixes.set(source, new Map([[source.evidence[0]?.kind ?? "", fix]]));
            unfinished.push(...result.unfinished);
          } finally {
            await closePracticeTab();
          }
        };
        await Promise.all([fixOnPage(), fixInPractice()]);
        if (unfinished.length > 0) {
          limitations.push({ code: "fix-error", message: "Not every fix could be tried out, so some problems are listed without one.", pageUrl: finalUrl });
          for (const reason of unfinished) options.onProblem?.(new Error(`A fix for ${finalUrl} could not be tried: ${reason}`));
        }
      }
      if (failed.length > 0) {
        if (pageIsOver()) cutShort.push("the fixes");
        endStage("fixing", !pageIsOver() && unfinished.length === 0, "Finished trying fixes.", "Not every fix could be tried on this page.");
      }
      if (cutShort.length > 0) {
        limitations.push({ code: "time-budget-exceeded", message: `There was not enough time to finish this page, so this may be incomplete: ${listOf(cutShort, cutShort.length)}.`, pageUrl: finalUrl });
      }
      if (view !== page) await view.close().catch(() => undefined);

      for (const stage of ["exploring", "scanning", "interacting", "fixing"] as const) if (!doneStages.includes(stage)) doneStages.push(stage);
    }

    emit("reviewing", "running", "Saving the result.");
    doneStages.push("reviewing", "done");
    emit("done", "passed", pagesVisited.length === 0 ? "Finished. No page could be checked." : `Finished. ${plural(pagesVisited.length, "page was", "pages were")} checked.`);
    return await finish("COMPLETED", target);
  } catch (error) {
    if (error instanceof ExplorationCancelledError) {
      emit("done", "skipped", "The check was cancelled.");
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
