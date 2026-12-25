# A11yForge

Finds out where a website is hard to use with a keyboard or a screen reader. Then it tries fixes on the page, in a real browser, and shows which ones work.

[![CI](https://github.com/Amirtheshwaran/a11yforge/actions/workflows/ci.yml/badge.svg)](https://github.com/Amirtheshwaran/a11yforge/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**[See a finished check](https://amirtheshwaran.github.io/a11yforge/explore/example/)** · **[Walk through a recorded AI repair](https://amirtheshwaran.github.io/a11yforge/console/)**

![The finished check. It says "6 problems, and a fix that works for each." Next to it is a picture of a small shop, with numbered outlines around two of them.](demo/pictures/check.jpg)

*The finished check that comes with the app. The website in it is our own practice shop, which is broken on purpose.*

## How it works

1. **It opens the site in a real browser.** Up to three pages, signed out, the way a visitor sees them.
2. **It finds problems.** It runs the automated rules of [axe-core](https://github.com/dequelabs/axe-core), and it uses the page: it presses Tab all the way through, and opens dialogs, menus and tabs. A dialog that covers the page, such as a question about cookies, is checked and then closed to get to the page behind it.
3. **It tries a fix on the page.** Only in its own browser. The real site is never changed.
4. **It runs the check that failed again.** The fix counts when that check passes now and the other automated rules find nothing new. Where only a person can decide, it says so.

Each problem is explained in plain words, with the places it is in, the change to copy, how the change was tested, and what a screen reader says before and after.

With the address of the site's public Git repository, each problem also shows its exact line in the code, and the tested changes come as one patch file.

None of this uses an AI model.

![One problem and its fix: a form field has no label. There is a picture of the field, the change to copy, and what a screen reader says: "text field" now, and "Email, text field" after the fix.](demo/pictures/fix.jpg)

## Run it

**Without installing anything:** [open it in GitHub Codespaces](https://codespaces.new/Amirtheshwaran/a11yforge) and click "Create codespace". You need a GitHub account, which has [free hours for this every month](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces). The first start takes a few minutes. Then the app opens in a new tab. If it does not, click the address of port 3000 under "Ports".

**On your own computer** you need [Node](https://nodejs.org) 22.18 or newer, [pnpm](https://pnpm.io/installation) 10 and [Git](https://git-scm.com).

```sh
git clone https://github.com/Amirtheshwaran/a11yforge.git
cd a11yforge
pnpm install
pnpm --filter @a11yforge/engine exec playwright install chromium
pnpm build
pnpm start
```

Then open [localhost:3000](http://localhost:3000) and enter the address of a website.

**With [Docker](https://www.docker.com)**, in the same folder:

```sh
docker build -t a11yforge .
docker run -p 3000:3000 a11yforge
```

To check a website that only runs on your own computer, start the app there without Docker. Before that, copy `.env.example` to `.env` and set `A11YFORGE_ALLOW_PRIVATE_TARGETS=true`. That file explains all the other settings too.

### On the command line

```sh
pnpm explore -- --url https://www.example.org
pnpm explore -- --url http://localhost:5173 --allow-private --source /path/to/the/code --strict
```

`--source` is a folder or the address of a public repository. Code in a folder never leaves your computer. `--strict` ends with an error when something fails WCAG, so that a build stops there. When a site could not be checked at all, the command always ends with an error.

## AI repair

A check does not touch the code of a site. The app also shows how far an AI model gets with real code, on one website: the [practice shop](fixtures/broken-shop), where the keyboard can leave the checkout dialog while it is still open.

1. A real browser opens the dialog and presses Tab until the keyboard is outside of it. What was measured is the evidence.
2. Meta's Muse Spark explains the problem from that evidence. Then it gets the code and proposes a small change.
3. The change is made in a copy of the shop. TypeScript has to accept it, the shop has to build, Tab and Shift+Tab have to stay in the dialog, and the automated rules have to find the same as before.
4. If something fails, the model is told what, and gets one more try. If everything passes, it is asked for a second opinion, which can turn the change down but cannot save one that failed.

The model proposes, and the checks decide.

**The repair in the app is a recording** of a run on 26 October 2026 with `muse-spark-1.3-contributor`. It took 47 seconds and four questions. TypeScript refused the first change, and the second one passed every check. Everything on that page was written down during the run, and [its files are here](demo/accepted-run/2026-10-26T19-04-29-541Z-27affb).

**To start a new one,** copy `.env.example` to `.env`, fill in the key of a model, and start the app again. The page then has a button for it. Each repair asks the model up to four times, which your provider may charge you for.

The code that runs a repair was rewritten after the recording. Since then it was tested with the recorded answers, but not yet with a live model.

## What it cannot do

- It finds many problems, but not all. A clean result does not prove that a site is accessible. Whether the words make sense and tasks can be finished, only people can tell.
- It does not sign in, and it cannot get past a CAPTCHA or a block against automated browsers. It says so when that happens.
- Fixes are tested on the page. The patch for the code is not built or run, so review it like any other change.
- Some names and descriptions are guesses, for example from the name of a picture's file. They are marked, so that a person can check them.
- The AI repair only changes the practice shop.

## For developers

| Folder | What is in it |
| --- | --- |
| `apps/web` | The website (Next.js, Three.js) |
| `apps/api` | The server that runs the checks and repairs (Fastify) |
| `packages/engine` | The scanner, the fixes, the search in the code, and the repair. [How they decide](packages/engine/README.md) |
| `packages/meta` | The questions for the model. Nothing else talks to one |
| `packages/shared` | The data that all parts exchange, and the words for each problem |
| `fixtures/broken-shop` | The practice shop |
| `demo` | The example check and the recorded repair |
| `deploy` | Scripts for a server, and for the copy on GitHub Pages |

`pnpm dev` starts the app and restarts it when the code changes. `pnpm lint`, `pnpm typecheck` and `pnpm test` check the code.

On a server that others can open, set `A11YFORGE_RUN_PASSCODE` together with the key of a model, and leave `A11YFORGE_ALLOW_PRIVATE_TARGETS` out. `node deploy/smoke.mjs <address>` checks a running copy from the outside.

---

Built solo for the Meta Global AI Developer Hackathon (October 2026). AI tools were used for development assistance. The [demo video](https://cdn.jsdelivr.net/gh/Amirtheshwaran/a11yforge@0b3fc25a0f02d2c4b63cff94f7ffef5f43d29224/submission-assets/video/a11yforge-demo.mp4) from the hackathon ([transcript](https://github.com/Amirtheshwaran/a11yforge/blob/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/video/a11yforge-demo-transcript.md)) shows the first version, which looked different.
