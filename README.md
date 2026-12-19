# A11yForge

A11yForge detects accessibility issues in web applications, traces failures to source code, and uses a language model to propose targeted repairs. Each proposed change is checked through browser replay, compilation, and accessibility regression tests.

**[Watch the 2:28 demo video](https://cdn.jsdelivr.net/gh/Amirtheshwaran/a11yforge@0b3fc25a0f02d2c4b63cff94f7ffef5f43d29224/submission-assets/video/a11yforge-demo.mp4)** ([transcript](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/video/a11yforge-demo-transcript.md)) · [Run locally](#run-locally) · [Detection vs. repair](#detection-proposed-repairs-and-verified-repairs) · [Evaluation harness](#deterministic-fixture-evaluation) · [Limitations](#limitations)

![Recorded repair run: the first proposed repair rejected on strict TypeScript output](https://raw.githubusercontent.com/Amirtheshwaran/a11yforge/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/screenshots/06-first-fix-rejected.png)

## Detection, proposed repairs, and verified repairs

A11yForge separates model reasoning from deterministic facts across three stages:

```mermaid
flowchart LR
  subgraph Det["Deterministic (0 model calls)"]
    A["Playwright + axe-core<br/>explore / scan / probes"] --> B["Evidence bundle<br/>& source trace"]
  end
  subgraph Model["Bounded model calls (packages/meta)"]
    B --> C["Diagnosis<br/>(strict JSON + Zod + assertion match)"]
    C --> D["Repair proposal<br/>(exact-anchor edits)"]
  end
  subgraph Verify["Isolated verification (packages/engine)"]
    D --> E["Apply in isolated workspace"]
    E --> F["tsc --noEmit + vite build"]
    F --> G["Forward & reverse Shift+Tab replay<br/>+ axe-core regression diff"]
    G -- "Pass" --> H["Critic review -> ACCEPTED"]
    G -- "Fail (Attempt 1)" --> I["Single bounded revision<br/>(Attempt 2, no Proposal #3)"]
    I --> F
  end
```

1. **Detection (zero model calls):** `packages/engine/src/explore/orchestrator.ts` runs `axeProbe`, `keyboardProbe`, `dialogProbe`, `formProbe`, `tabsProbe`, and `disclosureProbe`. Findings stay classified as `automated-finding` (axe), `confirmed-failure` (failed interaction probe), `observation`, or `not-tested`. Source inspection (`repair-cli.ts`, `POST /sources/connect`) performs shallow cloning and candidate ranking only; it never applies patches and exits with code `3`.
2. **Proposed repairs (bounded model calls):** `packages/meta` is the only model-calling package (default `https://api.meta.ai/v1`, configurable via `MODEL_BASE_URL`). Requests use strict `response_format: json_schema`, validated with Zod. `assertIssueTypeMatchesEvidence` rejects contradictions such as labeling a focus escape as `contrast`. `pipeline.ts` caps a live run at 4 calls (`diagnosis -> proposal -> optional revision -> critic`). Invalid model output fails closed with no retry. One narrow transport retry exists in `packages/engine/src/verify/recover-fixture.ts` when `MetaApiError` returns `status === null`.
3. **Verified repairs (model-independent gates):** Proposals are validated against exact source anchors inside an isolated workspace (`packages/engine/src/verify/`). A repair transitions through `PROPOSED -> APPLYING -> APPLIED -> {BUILD_FAILED | TYPECHECK_FAILED | VERIFY_FAILED | REGRESSION_FAILED | VERIFIED} -> {ACCEPTED | REJECTED}`. Attempt 2 runs `tsc --noEmit` first, then `vite build`, forward `Tab` replay, reverse `Shift+Tab` replay, and axe regression diff against the fresh baseline. Only repairs passing every deterministic gate reach the critic call; evidence IDs cited by the critic are validated in `packages/engine/src/verify/critic.ts`.

### Recorded run vs. live verification evidence

| | Recorded full repair run | Separate live diagnosis check |
| --- | --- | --- |
| Date | 26 October 2026 | 1 November 2026 |
| Model | `muse-spark-1.3-contributor` | `meta-models/muse-spark-open-1026` (Baseten-hosted) |
| Scope | Diagnosis, proposal, single revision (Attempt 1 rejected on `TS18048: 'last' is possibly 'undefined'`), and critic | Diagnosis only against fresh browser evidence |
| Artifacts | [`demo/accepted-run/2026-10-26T19-04-29-541Z-27affb`](demo/accepted-run/2026-10-26T19-04-29-541Z-27affb) | [Verification run](https://github.com/Amirtheshwaran/a11yforge/tree/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/live-verification-2026-11-01) |

Recorded token usage from [`model-usage-summary.json`](demo/accepted-run/2026-10-26T19-04-29-541Z-27affb/model-usage-summary.json) (4 calls, total 6,931 input / 4,906 output / 3,163 reasoning tokens; provider `requestId` is `null` in the sanitized bundle):

| Role | Input tokens | Output tokens | Reasoning tokens | Recorded latency (ms) |
| --- | ---: | ---: | ---: | ---: |
| Diagnosis | 952 | 880 | 601 | 8,042 |
| Repair proposal | 1,738 | 1,565 | 919 | 12,449 |
| Revision | 3,163 | 1,406 | 727 | 9,712 |
| Critic | 1,078 | 1,055 | 916 | 10,710 |

Limits of the 1 November check: proposal, revision, and critic were not re-run through Baseten, and the initial Baseten diagnosis mislabeled the focus escape as `contrast` (which motivated adding `assertIssueTypeMatchesEvidence` in `packages/meta/src/provider.ts`; that rejection check has not yet been re-run against a live model).

## What works without an API key

No mock or fake model fallback exists in production paths.

**Works with zero `MODEL_API_KEY`:**
- Web UI: `/` (live URL scanner), `/explore/[runId]` (live scan results + Three.js spatial tour), `/connect` (public HTTPS Git clone + deterministic trace), `/console` (recorded run `2026-10-26T19-04-29-541Z-27affb` + spatial replay).
- API: `GET /health`, `GET /runs`, `GET /runs/demo`, `GET /runs/:runId`, `POST /explorations` + SSE `/events`, `GET /examples`, `POST /sources/connect` (public HTTPS Git only; `localPath` returns `403`).
- CLI and checks: `pnpm explore`, `pnpm scan`, `pnpm scan:fixture`, `pnpm scenario:fixture`, `pnpm trace:fixture`, `pnpm --filter @a11yforge/engine repair` (inspection only, exits `3`), `pnpm demo:validate`, `pnpm eval:fixtures`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, and all unit/integration test suites.

**Refused without `MODEL_API_KEY`:**
- `POST /runs` (HTTP `503`), `diagnose:fixture`, `propose:fixture`, `recover:fixture`, and the critic call at the end of `repair:fixture`.

## Deterministic fixture evaluation

To verify the deterministic gates reproducibly with zero paid API calls, run:

```sh
pnpm build
pnpm eval:fixtures
```

This harness ([`packages/engine/src/eval-fixtures.ts`](packages/engine/src/eval-fixtures.ts)) executes real strict `tsc --noEmit`, `vite build`, Playwright forward `Tab` and reverse `Shift+Tab` replay, and `axe-core` regression diffs against `fixtures/broken-shop` using the committed recorded proposals plus synthetic negative cases. It is **not** a live model evaluation (`paidApiCalls: 0`).

The command exits with a failure if the broken shop no longer produces one finding per expected rule, if no repairs run, or if a repair verdict changes. Check `baselineCheck.missing` and `baselineCheck.unexpected` in the JSON report before investigating repair failures.

Measured local run (Node `v24.13.1`, Windows 11, Chromium headless shell, 34,413 ms total):
- Baseline findings detected: `4` (`button-name`, `color-contrast`, `image-alt`, `label`)
- Repair attempts evaluated: `7` (`1` verified, `6` rejected, `2` regression failures; all `7` cases matched their expected verifier outcome)

These seven matched expectations confirm that the verifier gates accept and reject each fixture case as designed. They do **not** represent a 100% live AI repair success rate, because the inputs are committed recorded proposals and synthetic negative cases rather than fresh model outputs.

| Case | Expected | Actual | Reason | Time (ms) |
| --- | --- | --- | --- | ---: |
| `recorded-attempt-1-ts18048` | `TYPECHECK_FAILED` | `TYPECHECK_FAILED` | `tsc failed (TS18048)` | 2,400 |
| `recorded-attempt-2-verified` | `VERIFIED` | `VERIFIED` | typecheck, build, forward/reverse replay, axe diff passed | 7,221 |
| `incomplete-forward-only-trap` | `VERIFY_FAILED` | `VERIFY_FAILED` | reverse `Shift+Tab` escaped to `button.proceed-to-checkout` | 6,398 |
| `syntax-typecheck-failure` | `TYPECHECK_FAILED` | `TYPECHECK_FAILED` | `tsc failed (TS17008)` | 1,492 |
| `unrelated-defect-removed` | `REGRESSION_FAILED` | `REGRESSION_FAILED` | baseline `image-alt` defect removed | 6,911 |
| `new-serious-regression` | `REGRESSION_FAILED` | `REGRESSION_FAILED` | new `link-name` violation introduced | 7,099 |
| `missing-anchor-refused` | `REJECTED` | `REJECTED` | anchor not found in `src/App.tsx` | 34 |

## Architecture

| Workspace | Responsibility |
| --- | --- |
| `apps/web` | Next.js 15 App Router UI, Three.js spatial tour, `/backend/*` rewrite |
| `apps/api` | Fastify 5 routes, SSE streams, rate limits, artifact delivery |
| `packages/engine` | Playwright/axe probes, source trace, isolated apply/build/typecheck/replay/regression gates, demo validator, `eval-fixtures` |
| `packages/meta` | Only model-calling package: strict JSON schemas, budget tracking, usage logging |
| `packages/shared` | Shared Zod schemas and types |
| `fixtures/broken-shop` | Controlled Vite + React fixture with 5 intentional defects (A to E) |
| `demo/accepted-run` | Sanitized recorded verification bundle |

## Run locally

Requires **Node.js 22.18+** (needed for `URL.parse` and Node TypeScript type-stripping in `apps/web` tests) and **pnpm 10.34.9**.

```sh
git clone https://github.com/Amirtheshwaran/a11yforge.git
cd a11yforge
pnpm install --frozen-lockfile
pnpm --filter @a11yforge/engine exec playwright install chromium
pnpm build
pnpm start
```

Open [http://localhost:3000](http://localhost:3000) (API listens on port `3001`). To run a live repair against the controlled fixture, copy `.env.example` to `.env` and set `MODEL_API_KEY` (up to 4 paid calls per run; optional `MODEL_BASE_URL` and `A11YFORGE_META_MODEL`).

Verification commands (also executed in [`.github/workflows/ci.yml`](.github/workflows/ci.yml)):

```sh
pnpm build
pnpm typecheck
pnpm lint
pnpm test:meta
pnpm test:engine
pnpm --filter @a11yforge/web test
pnpm --filter @a11yforge/api test
pnpm demo:validate
pnpm eval:fixtures
```

## Safety and limitations

- **Target validation:** Website and Git targets reject private, loopback, link-local, and reserved addresses (including across website redirects); Git redirects are disabled, clones are shallow with hooks disabled, and connecting a repo runs none of its code.
- **Credential stripping scope:** The untrusted-repo sandbox (`packages/engine/src/source/sandbox.ts`, not yet wired to the UI/API) and `gitCloneEnv` strip credentials. Controlled-fixture `tsc --noEmit` and `vite build` currently inherit `process.env`.
- **Controlled fixture scope:** The live repair pipeline targets only `fixtures/broken-shop`'s `checkout-modal-keyboard` / `focus-contained-in-modal` defect. The regression gate requires the 4 unrelated intentional axe defects (`button-name`, `color-contrast`, `image-alt`, `label`) to remain present; fixing them fails the gate.
- **Arbitrary-website repair is not wired:** Running untrusted repositories requires container isolation not enabled on a public host.
- **Hosted deployment auth:** `POST /runs` has no user accounts; when `MODEL_API_KEY` is configured on a hosted instance, set `A11YFORGE_RUN_PASSCODE`. Rate limits and in-progress streams live in memory in a single server process.
- **Windows symlink note:** `packages/engine/src/verify/workspace.ts` calls `symlink(..., "dir")`, which requires elevated/Developer Mode privileges on Windows (the `eval-fixtures` harness uses directory junctions on Windows).
- **Coverage limits:** Authentication, CAPTCHAs, bot protection, and blocked pages are marked untested. A scan or verified repair proves tested behavior only, not whole-site conformance. Physical iOS/Android devices have not been tested.

## Hackathon context and documentation

Built as a solo project for the Meta Global AI Developer Hackathon (Indie Developer track, starting 26 October 2026). Extended documentation under `docs/` and media under `submission-assets/` are excluded from `main` via `.gitignore` and linked at commit `275e56b`:
[New-work audit](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/docs/HACKATHON_NEW_WORK.md) · [All docs](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/docs/README.md) · [Architecture](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/docs/ARCHITECTURE.md) · [Evidence integrity](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/docs/evidence-integrity.md) · [Deployment](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/docs/DEPLOYMENT.md) · [Asset provenance](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/README.md)

No root `LICENSE` file is currently committed in this repository.
