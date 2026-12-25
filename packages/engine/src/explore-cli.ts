/**
 * Checks a website from the command line, with the same scanner as the app:
 *
 *   pnpm explore -- --url https://example.com
 *   pnpm explore -- --url http://localhost:3000 --allow-private --source ../my-site
 *
 * With --source it also finds every problem in the code of the site, and writes
 * the tested changes as a patch. No model is used.
 */

import { randomUUID } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { hasCompletedChecks, headlineOf, limitsOf, problemsOf, statusTextOf, type ExplorationRun, type Problem, type SourceReport } from "@a11yforge/shared";
import { MissingBrowserError } from "./browser.js";
import { runExploration } from "./explore/orchestrator.js";
import { isPrivateTargetsAllowed } from "./explore/target.js";
import { findInFolder, findInRepository } from "./source/connect.js";
import { repositoryAt, RepositoryError } from "./source/repository.js";

const USAGE = `Usage: pnpm explore -- --url https://example.com [options]

  --max-pages <number>   How many pages to check, from 1 to 25. Normally 3.
  --source <where>       The code of the site: a folder, or the address of a public
                         Git repository. Finds each problem in it and writes a patch.
  --allow-private        Also allow addresses on this computer or network.
  --strict               End with an error when something fails WCAG, to stop a build.`;

/** A mistake in how this was called, to be shown without a stack of code. */
class UsageError extends Error {}

function readOptions(): { url: string; maxPages: number; source: string | null; allowPrivate: boolean; strict: boolean } {
  let values;
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2).filter((arg, index) => !(arg === "--" && index === 0)),
      options: { url: { type: "string" }, "max-pages": { type: "string" }, source: { type: "string" }, "allow-private": { type: "boolean" }, strict: { type: "boolean" } },
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : "Those options cannot be read.");
  }
  const maxPages = Number(values["max-pages"] ?? 3);
  if (values.url === undefined || values.url === "") throw new UsageError("The address of the site is missing.");
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 25) throw new UsageError("--max-pages must be a number from 1 to 25.");
  const url = /^[a-z][a-z\d+.-]*:\/\//i.test(values.url) ? values.url : `https://${values.url}`;
  return { url, maxPages, source: values.source ?? null, allowPrivate: values["allow-private"] === true || isPrivateTargetsAllowed(), strict: values.strict === true };
}

/** Found out before the scan, which takes a while. */
async function readerFor(source: string): Promise<(run: ExplorationRun) => Promise<SourceReport>> {
  // pnpm runs this in the folder of the engine, and says where it was started.
  const folder = resolve(process.env["INIT_CWD"] ?? "", source);
  const isFolder = await stat(folder).then((found) => found.isDirectory(), () => false);
  if (isFolder) return (run) => findInFolder(run, folder);
  try {
    repositoryAt(source);
  } catch (error) {
    throw new UsageError(`${source} is not a folder. ${error instanceof RepositoryError ? error.message : ""}`);
  }
  return (run) => findInRepository(run, source);
}

function showProblems(run: ExplorationRun, problems: Problem[]): void {
  const { title, text } = headlineOf(run, problems);
  console.log(`\n${run.pagesVisited.length} ${run.pagesVisited.length === 1 ? "page" : "pages"} checked. ${title}${text === "" ? "" : `\n${text}`}`);
  if (problems.length > 0) console.log("");
  for (const problem of problems) {
    console.log(`  ${problem.number}. ${problem.title.replace(/\.$/, "")}${problem.goodPractice ? " (good practice, not required by WCAG)" : ""}`);
    console.log(`     ${statusTextOf(problem)}`);
    for (const { url } of problem.pages) console.log(`     ${url}`);
  }
  const limits = limitsOf(run);
  if (limits.length > 0) console.log("\nWhat this cannot tell you:");
  for (const limit of limits) {
    console.log(`  - ${limit.text}`);
    for (const url of limit.pages) console.log(`    ${url}`);
  }
}

function showSource(problems: Problem[], report: SourceReport, patchFile: string): void {
  console.log(`\nIn the code of ${report.repository}${report.revision === null ? "" : ` at ${report.revision.slice(0, 7)}`} (${report.files} files read${report.complete ? "" : ", some were left out because of their size"}):`);
  for (const { problem, places, missing } of report.problems) {
    console.log(`  ${(problems.find(({ kind }) => kind === problem)?.title ?? problem).replace(/\.$/, "")}`);
    for (const { file, line, url, changed, note, sure } of places) {
      console.log(`    ${sure ? "" : "maybe "}${url ?? `${file}:${line}`}${changed === null ? "  change by hand" : ""}`);
      if (note !== "") console.log(`      ${note}`);
    }
    if (missing > 0) console.log(`    ${missing} not found in this code`);
  }
  if (report.patch === "") {
    console.log("\nNothing here can be changed for you.");
    return;
  }
  const guesses = report.problems.flatMap(({ places }) => places).filter(({ changed, words }) => changed !== null && words?.guessed === true);
  if (guesses.length > 0) console.log("\nCheck these words. They are guesses:");
  for (const { file, line, words } of guesses) console.log(`  ${file}:${line}  ${words?.text === "" ? "no description" : `"${words?.text}"`}, because of ${words?.from}`);
  console.log(`\nThe tested changes are in ${patchFile}`);
  console.log(`To make them, run this in the folder of the site: git apply "${patchFile}"`);
}

async function main(): Promise<void> {
  const { url, maxPages, source, allowPrivate, strict } = readOptions();
  const readSource = source === null ? null : await readerFor(source);
  if (allowPrivate) console.warn("Addresses on this computer and network are allowed. Never do this on a public server.");
  const runsDir = resolve(process.env["A11YFORGE_RUNS_DIR"] ?? ".a11yforge/runs");
  const runId = `exp-${Date.now()}-${randomUUID().slice(0, 8)}`;
  let problem: unknown = null;
  const run = await runExploration({
    runId, entryUrl: url, policy: { maxPages }, runsDir, allowPrivate, onProblem: (reason) => { problem = reason; },
    emit: ({ step, message }) => { if (!step) console.log(message); },
  });
  if (run.state !== "COMPLETED") {
    console.error(run.error === null ? "The scan did not finish." : `\nCould not check ${url}`);
    if (!allowPrivate && run.limitations.some(({ code }) => code === "invalid-target")) console.error("For an address on this computer or network, add --allow-private.");
    if (problem !== null && !(problem instanceof MissingBrowserError)) console.error(problem);
    process.exitCode = 1;
    return;
  }
  const problems = problemsOf(run);
  if (!hasCompletedChecks(run)) {
    const { title, text } = headlineOf(run, problems);
    console.error(`\n${title}\n${text}`);
    process.exitCode = 1;
    return;
  }
  showProblems(run, problems);
  if (readSource !== null) {
    const report = await readSource(run);
    const patchFile = join(runsDir, runId, "fixes.patch");
    if (report.patch !== "") await writeFile(patchFile, report.patch);
    showSource(problems, report, patchFile);
  }
  console.log(`\nThe whole result is in ${join(runsDir, runId)}`);
  if (strict && problems.some(({ goodPractice }) => !goodPractice)) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  if (error instanceof UsageError) console.error(`${error.message}\n\n${USAGE}`);
  else if (error instanceof RepositoryError) console.error(error.message);
  else throw error;
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
