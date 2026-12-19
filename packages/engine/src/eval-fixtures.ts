import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  RepairProposalSchema,
  type RepairProposal,
} from "@a11yforge/shared";
import { checkShopBaseline } from "./verify/shop-baseline.js";
import { findWorkspaceRoot } from "./scanner/workspace.js";
import { startFixtureServer } from "./scanner/fixture-server.js";
import { runAxeScan } from "./scanner/scan.js";
import { defaultFixtureSourceRoot } from "./trace/trace.js";
import {
  REPAIR_WORKSPACE_BASE_CONFIG,
  REPAIR_WORKSPACE_ENTRIES,
  REPAIR_WORKSPACE_FIXTURE_DIR,
} from "./verify/workspace.js";
import { RepairApplyError, applyRepairProposal } from "./verify/apply.js";
import { buildWorkspace } from "./verify/build.js";
import {
  replayCheckoutScenario,
  scanRepairedTarget,
  startStaticServer,
} from "./verify/replay.js";
import {
  evaluateReverseTraversal,
  replayReverseTraversal,
} from "./verify/reverse.js";
import { compareAxeScans, snapshotTargetAssertion } from "./verify/regression.js";

/**
 * Zero-cost deterministic evaluation harness against `fixtures/broken-shop`.
 *
 * Exercises the real apply, strict TypeScript typecheck, Vite build,
 * Playwright forward/reverse replay, and axe-core regression gates with
 * deterministic candidate patches (including the committed recorded run
 * proposals). Makes zero model calls and reports actual measured outcomes.
 */

type EvalVerdict =
  | "VERIFIED"
  | "TYPECHECK_FAILED"
  | "BUILD_FAILED"
  | "VERIFY_FAILED"
  | "REGRESSION_FAILED"
  | "REJECTED";

interface EvalCase {
  id: string;
  description: string;
  expected: EvalVerdict;
  proposal: RepairProposal;
}

interface EvalCaseResult {
  id: string;
  expected: EvalVerdict;
  actual: EvalVerdict;
  matched: boolean;
  reason: string;
  durationMs: number;
}

const RECORDED_RUN_DIR = [
  "demo",
  "accepted-run",
  "2026-10-26T19-04-29-541Z-27affb",
] as const;

const MODAL_ANCHOR = [
  "              <div",
  '                role="dialog"',
  '                aria-modal="true"',
  '                aria-labelledby="checkout-modal-title"',
  '                data-testid="checkout-modal"',
  '                id="checkout-modal"',
  '                className="checkout-modal"',
  "              >",
].join("\n");

const FORWARD_ONLY_TRAP_REPLACEMENT = [
  "              <div",
  '                role="dialog"',
  '                aria-modal="true"',
  '                aria-labelledby="checkout-modal-title"',
  '                data-testid="checkout-modal"',
  '                id="checkout-modal"',
  '                className="checkout-modal"',
  "                onKeyDown={(e) => {",
  '                  if (e.key !== "Tab" || e.shiftKey) return;',
  "                  const container = e.currentTarget;",
  "                  const focusable = Array.from(",
  "                    container.querySelectorAll<HTMLElement>(",
  "                      'button, [href], input, select, textarea, [tabindex]:not([tabindex=\"-1\"])'",
  "                    )",
  '                  ).filter((el) => !el.hasAttribute("disabled"));',
  "                  const first = focusable[0];",
  "                  const last = focusable[focusable.length - 1];",
  "                  if (first === undefined || last === undefined) return;",
  "                  if (document.activeElement === last) {",
  "                    e.preventDefault();",
  "                    first.focus();",
  "                  }",
  "                }}",
  "              >",
].join("\n");

async function runTypecheck(
  workspaceSourceRoot: string,
): Promise<{ passed: boolean; outputTail: string }> {
  const workspaceRequire = createRequire(
    join(workspaceSourceRoot, "package.json"),
  );
  const tsPkgPath = workspaceRequire.resolve("typescript/package.json");
  const tscBin = join(dirname(tsPkgPath), "bin", "tsc");
  let output = "";
  const exitCode: number | null = await new Promise((resolve) => {
    const child = spawn(process.execPath, [tscBin, "--noEmit"], {
      cwd: workspaceSourceRoot,
      env: process.env,
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  return { passed: exitCode === 0, outputTail: output.slice(-600).trim() };
}

function makeProposal(
  proposalId: string,
  summary: string,
  edits: RepairProposal["edits"],
): RepairProposal {
  return RepairProposalSchema.parse({
    proposalId,
    diagnosisId: "eval-deterministic-focus-escape",
    summary,
    rationale: "Deterministic fixture evaluation case (no model call).",
    evidenceIds: ["ev-eval-fixture"],
    targetFiles: [...new Set(edits.map((e) => e.filePath))],
    edits,
    risks: ["Synthetic eval candidate."],
    verificationPlan: ["Apply, typecheck, build, replay forward/reverse, axe diff."],
  });
}

async function normalizeAppLineEndings(sourceRoot: string): Promise<void> {
  const appPath = join(sourceRoot, "src", "App.tsx");
  const raw = await readFile(appPath, "utf8");
  if (raw.includes("\r\n")) {
    await writeFile(appPath, raw.replace(/\r\n/g, "\n"), "utf8");
  }
}

async function createEvalWorkspace(args: {
  caseId: string;
  fixtureRoot: string;
  workspacesDir: string;
  tsconfigBasePath: string;
}): Promise<{ sourceRoot: string }> {
  const workspaceRoot = join(args.workspacesDir, `eval-${args.caseId}`);
  const sourceRoot = join(workspaceRoot, ...REPAIR_WORKSPACE_FIXTURE_DIR);
  await mkdir(sourceRoot, { recursive: true });
  for (const entry of REPAIR_WORKSPACE_ENTRIES) {
    await cp(join(args.fixtureRoot, entry), join(sourceRoot, entry), {
      recursive: true,
      errorOnExist: false,
    });
  }
  await copyFile(
    args.tsconfigBasePath,
    join(workspaceRoot, REPAIR_WORKSPACE_BASE_CONFIG),
  );
  // Windows requires "junction" to link directories without elevated/developer privileges.
  await symlink(
    join(args.fixtureRoot, "node_modules"),
    join(sourceRoot, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  return { sourceRoot };
}

async function runCase(args: {
  evalCase: EvalCase;
  fixtureRoot: string;
  workspacesDir: string;
  tsconfigBasePath: string;
  screenshotsDir: string;
  baseline: Awaited<ReturnType<typeof runAxeScan>>;
}): Promise<EvalCaseResult> {
  const started = Date.now();
  const {
    evalCase,
    fixtureRoot,
    workspacesDir,
    tsconfigBasePath,
    screenshotsDir,
    baseline,
  } = args;
  const finish = (actual: EvalVerdict, reason: string): EvalCaseResult => ({
    id: evalCase.id,
    expected: evalCase.expected,
    actual,
    matched: actual === evalCase.expected,
    reason,
    durationMs: Date.now() - started,
  });

  const ws = await createEvalWorkspace({
    caseId: evalCase.id,
    fixtureRoot,
    workspacesDir,
    tsconfigBasePath,
  });
  await normalizeAppLineEndings(ws.sourceRoot);

  try {
    await applyRepairProposal({
      workspaceSourceRoot: ws.sourceRoot,
      proposal: evalCase.proposal,
    });
  } catch (error) {
    if (error instanceof RepairApplyError) {
      return finish("REJECTED", error.message);
    }
    throw error;
  }

  const tc = await runTypecheck(ws.sourceRoot);
  if (!tc.passed) {
    const codeMatch = tc.outputTail.match(/TS\d+/);
    return finish(
      "TYPECHECK_FAILED",
      codeMatch ? `tsc failed (${codeMatch[0]})` : "tsc failed",
    );
  }

  const build = await buildWorkspace({ workspaceSourceRoot: ws.sourceRoot });
  if (!build.passed) {
    return finish(
      "BUILD_FAILED",
      `vite build exited ${String(build.exitCode)}: ${build.stderrTail.slice(-300).trim()}`,
    );
  }

  const server = await startStaticServer(join(ws.sourceRoot, "dist"));
  try {
    const forward = await replayCheckoutScenario({
      targetUrl: server.url,
      screenshotDir: screenshotsDir,
    });
    const forwardSnapshot = snapshotTargetAssertion(forward);
    if (!forwardSnapshot.passed) {
      return finish(
        "VERIFY_FAILED",
        `forward focus containment failed (${forwardSnapshot.actualFocus})`,
      );
    }

    const reverse = await replayReverseTraversal({
      targetUrl: server.url,
      screenshotDir: screenshotsDir,
    });
    const reverseVerdict = evaluateReverseTraversal(reverse);
    if (!reverseVerdict.passed || !reverseVerdict.allInsideModal) {
      return finish(
        "VERIFY_FAILED",
        `reverse Shift+Tab containment failed (${reverseVerdict.actualFocus})`,
      );
    }

    const repairedScan = await scanRepairedTarget(server.url);
    const axeDiff = compareAxeScans({ baseline, repaired: repairedScan });
    if (axeDiff.regressions.length > 0) {
      return finish("REGRESSION_FAILED", axeDiff.regressions.join("; "));
    }

    return finish("VERIFIED", "typecheck, build, forward/reverse replay, and axe diff passed");
  } finally {
    await server.stop();
  }
}

async function main(): Promise<void> {
  const suiteStarted = Date.now();
  const root = findWorkspaceRoot();
  const fixtureRoot = defaultFixtureSourceRoot();
  const recordedDir = join(root, ...RECORDED_RUN_DIR);

  const recordedAttempt1 = RepairProposalSchema.parse(
    JSON.parse(await readFile(join(recordedDir, "repair-proposal.json"), "utf8")),
  );
  const recordedAttempt2 = RepairProposalSchema.parse(
    JSON.parse(
      await readFile(join(recordedDir, "repair-revision-proposal.json"), "utf8"),
    ),
  );
  const attempt2Edit = recordedAttempt2.edits[0];
  if (!attempt2Edit) {
    throw new Error("Expected recorded Attempt 2 proposal to contain at least one edit.");
  }

  const cases: EvalCase[] = [
    {
      id: "recorded-attempt-1-ts18048",
      description: "Committed Attempt 1 proposal missing strict undefined guard",
      expected: "TYPECHECK_FAILED",
      proposal: recordedAttempt1,
    },
    {
      id: "recorded-attempt-2-verified",
      description: "Committed Attempt 2 revised proposal with strict undefined guard",
      expected: "VERIFIED",
      proposal: recordedAttempt2,
    },
    {
      id: "incomplete-forward-only-trap",
      description: "Traps Tab forward only; omits Shift+Tab wrap",
      expected: "VERIFY_FAILED",
      proposal: makeProposal(
        "eval-forward-only",
        "Forward-only Tab trap",
        [
          {
            filePath: "src/App.tsx",
            originalText: MODAL_ANCHOR,
            replacementText: FORWARD_ONLY_TRAP_REPLACEMENT,
            reason: "Eval case to verify reverse Shift+Tab check.",
          },
        ],
      ),
    },
    {
      id: "syntax-typecheck-failure",
      description: "Invalid JSX syntax caught by strict TypeScript before browser replay",
      expected: "TYPECHECK_FAILED",
      proposal: makeProposal(
        "eval-syntax-error",
        "Broken JSX edit",
        [
          {
            filePath: "src/App.tsx",
            originalText: "        <h1>Everyday Ceramic Mug</h1>",
            replacementText: "        <h1>Everyday Ceramic Mug",
            reason: "Eval case to verify compiler gate.",
          },
        ],
      ),
    },
    {
      id: "unrelated-defect-removed",
      description: "Fixes focus trap and also removes intentional image-alt fixture defect",
      expected: "REGRESSION_FAILED",
      proposal: makeProposal(
        "eval-removed-baseline",
        "Focus trap plus unrelated image-alt edit",
        [
          {
            filePath: "src/App.tsx",
            originalText: attempt2Edit.originalText,
            replacementText: attempt2Edit.replacementText,
            reason: "Valid focus trap.",
          },
          {
            filePath: "src/App.tsx",
            originalText: '<img className="product-image" src="/product.svg" />',
            replacementText: '<img className="product-image" src="/product.svg" alt="Ceramic mug" />',
            reason: "Unrelated edit expected to trigger baseline regression gate.",
          },
        ],
      ),
    },
    {
      id: "new-serious-regression",
      description: "Fixes focus trap while adding an unnamed link (new link-name violation)",
      expected: "REGRESSION_FAILED",
      proposal: makeProposal(
        "eval-new-regression",
        "Focus trap plus unnamed link",
        [
          {
            filePath: "src/App.tsx",
            originalText: attempt2Edit.originalText,
            replacementText: attempt2Edit.replacementText,
            reason: "Valid focus trap.",
          },
          {
            filePath: "src/App.tsx",
            originalText: "        <p className=\"price\">$18.00</p>",
            replacementText: '        <p className="price">$18.00</p>\n        <a href="#empty" aria-label=""></a>',
            reason: "New serious violation expected to fail axe regression gate.",
          },
        ],
      ),
    },
    {
      id: "missing-anchor-refused",
      description: "Proposal referencing nonexistent source text",
      expected: "REJECTED",
      proposal: makeProposal(
        "eval-missing-anchor",
        "Missing anchor edit",
        [
          {
            filePath: "src/App.tsx",
            originalText: "/* anchor that does not exist */",
            replacementText: "/* noop */",
            reason: "Eval case to verify fail-closed apply refusal.",
          },
        ],
      ),
    },
  ];

  const tempBase = await mkdtemp(join(tmpdir(), "a11yforge-eval-"));
  const workspacesDir = join(tempBase, "workspaces");
  const screenshotsDir = join(tempBase, "screenshots");

  try {
    await mkdir(screenshotsDir, { recursive: true });
    const tsconfigBasePath = join(root, REPAIR_WORKSPACE_BASE_CONFIG);

    const baselineServer = await startFixtureServer();
    let baseline: Awaited<ReturnType<typeof runAxeScan>>;
    try {
      baseline = await runAxeScan(baselineServer.url);
    } finally {
      await baselineServer.stop();
    }

    const baselineRuleIds = [...new Set(baseline.findings.map((f) => f.ruleId))].sort();
    const results: EvalCaseResult[] = [];
    for (const evalCase of cases) {
      results.push(
        await runCase({
          evalCase,
          fixtureRoot,
          workspacesDir,
          tsconfigBasePath,
          screenshotsDir,
          baseline,
        }),
      );
    }

    const verifiedRepairs = results.filter((r) => r.actual === "VERIFIED").length;
    const regressionFailures = results.filter((r) => r.actual === "REGRESSION_FAILED").length;
    const rejectedRepairs = results.filter((r) => r.actual !== "VERIFIED").length;
    const baselineCheck = checkShopBaseline(baseline.findings.map((f) => f.ruleId));
    const allMatched = baselineCheck.matched && results.length > 0 && results.every((r) => r.matched);

    const report = {
      mode: "deterministic-fixture-replay",
      note: "Not a live model evaluation. Uses committed recorded proposals and deterministic synthetic negative cases.",
      paidApiCalls: 0,
      baselineFixture: "fixtures/broken-shop",
      baselineFindingsCount: baseline.findings.length,
      baselineRuleIds,
      baselineCheck,
      repairAttempts: results.length,
      verifiedRepairs,
      rejectedRepairs,
      regressionFailures,
      allExpectedOutcomesMatched: allMatched,
      totalDurationMs: Date.now() - suiteStarted,
      results,
    };

    console.log(JSON.stringify(report, null, 2));
    if (!allMatched) {
      process.exitCode = 1;
    }
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
}

void main();
