# A11yForge

Finds keyboard and screen reader problems in a web app, traces them to the source, and has a model propose a fix. The fix only counts if it survives the compiler, the build and a replay in a real browser.

[![CI](https://github.com/Amirtheshwaran/a11yforge/actions/workflows/ci.yml/badge.svg)](https://github.com/Amirtheshwaran/a11yforge/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**[Step through a recorded repair](https://amirtheshwaran.github.io/a11yforge/console/)** · **[Watch the demo (2:28)](https://cdn.jsdelivr.net/gh/Amirtheshwaran/a11yforge@0b3fc25a0f02d2c4b63cff94f7ffef5f43d29224/submission-assets/video/a11yforge-demo.mp4)** · [Transcript](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/video/a11yforge-demo-transcript.md)

![The model's first fix is rejected because it fails strict TypeScript](https://raw.githubusercontent.com/Amirtheshwaran/a11yforge/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/screenshots/06-first-fix-rejected.png)

*A recorded run. The first fix helped in the browser but failed strict TypeScript, so it was rejected and revised once.*

## How it works

```mermaid
flowchart LR
  A["Scan<br/>Playwright + axe-core"] --> B["Trace to source"]
  B --> C["Model proposes<br/>a small edit"]
  C --> D{"Compiles, builds, replays,<br/>no new violations?"}
  D -- "yes" --> E["Accepted"]
  D -- "no, first try" --> C
  D -- "no, second try" --> F["Rejected"]
```

- **Scanning uses no model.** Probes for dialogs, forms, tabs, disclosure widgets and keyboard traps run alongside axe-core.
- **The model is boxed in.** Meta's Muse Spark gets at most four calls per run, answers in strict JSON, and can only edit text it quotes exactly.
- **The checks decide.** Strict `tsc`, `vite build`, forward and reverse Tab replay, and a before and after axe comparison run in an isolated copy. The model cannot overrule them.

## Testing the checks

`pnpm eval:fixtures` feeds seven fixes to the checks: one good, six broken in different ways. They accept the good one and reject the rest. CI runs that along with the full test suite.

This measures the checks, not how often the model is right. The recorded runs, token counts and caveats are in the [engine README](packages/engine/README.md).

## Run it

Needs Node 22.18 or newer and pnpm 10.

```sh
git clone https://github.com/Amirtheshwaran/a11yforge.git && cd a11yforge
pnpm install --frozen-lockfile
pnpm --filter @a11yforge/engine exec playwright install chromium
pnpm build && pnpm start
```

Open [localhost:3000](http://localhost:3000). Scanning, source tracing and the recorded repair all work without an API key. Live repairs need `MODEL_API_KEY` in `.env`.

| Folder | What's in it |
| --- | --- |
| `apps/web` | Next.js interface and the 3D results tour |
| `apps/api` | Fastify API with live progress over SSE |
| `packages/engine` | Probes, source tracing and the repair checks |
| `packages/meta` | The only code that calls a model |
| `fixtures/broken-shop` | Demo shop with five planted defects |

## Limits

- Live repair only targets the bundled demo shop. Repairing other people's code needs container isolation that a public host does not have.
- A clean scan shows that the tested behavior works. It does not prove a site is accessible.
- Pages behind a login, CAPTCHA or bot check are reported as untested.

Built solo for the Meta Global AI Developer Hackathon (October 2026). AI tools were used for development assistance.
