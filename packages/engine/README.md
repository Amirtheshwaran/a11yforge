# The engine

How A11yForge decides what is a problem, which fixes work, and which change of a model is accepted. The [main README](../../README.md) says what the app does.

## A check

`runExploration` in `src/explore/orchestrator.ts` opens up to 25 pages of one site, normally 3, and runs these on each:

| Check | What it reports |
| --- | --- |
| Rules (`axe-probe.ts`) | What axe-core finds on the page, and inside each dialog that opens. What it cannot decide, such as the contrast of text on a picture, is listed apart from the problems. |
| Tab key (`keyboard-probe.ts`) | Places that keyboard focus cannot leave, focus that cannot be seen, and focus that goes to something out of sight or behind a bar that stays on the screen. |
| Reach (`reach-probe.ts`) | Controls that Tab never gets to. |
| Dialogs (`dialog-probe.ts`) | Focus that leaves an open dialog, or is lost when it closes, and dialogs without a name. |
| Menus and sections (`disclosure-probe.ts`) | Controls that open something for the mouse but not for Enter or Space, and ones that do not tell screen readers that they opened. |
| Tabs (`tabs-probe.ts`) | Tabs without a name, and tabs that neither Tab nor the arrow keys get to. |

The site is where the typed address leads, for example from `site.com` to `www.site.com`. Links in its menu and content are followed first, then the others, and the same page in another language last. Links that lead to other websites are not followed. A sign-in page is checked like any other, but nothing behind it.

A page that answers with an error is not checked, and neither is one that only turns automated browsers away. Some of those answer as if all was well, so they are recognized by the few words on them, and the results quote these (`unavailable.ts`).

Whether focus can be seen is decided with pictures of the screen, with and without focus on a control (`focus-visibility.ts`). What moves by itself, such as a slideshow, does not count.

Everything that has to press something happens in a practice tab, which cannot send data or leave the page (`practice-tab.ts`). Buttons that submit, or whose words suggest a purchase, a message or a deletion, are never pressed.

Some pages open with a dialog that covers them, such as a question about cookies. It is checked by itself, then closed, and the rest of the checks run on the page behind it (`dialogs.ts`). Escape is tried first, then buttons to close or refuse. "Accept" is pressed only when nothing else closes a question about cookies. Since this happens in a practice tab, the site is never told.

One page gets two minutes, every further page adds one, and ten minutes are the limit. The time is shared between the pages, and a third of it is kept for trying fixes.

What a check did not get to is part of the result: a dialog that could not be closed, buttons that were not pressed, controls that there was no time to look at, a walk with the Tab key that ended early (at the latest after 300 controls), a check that broke off, or time that ran out.

Addresses that are not on the public internet are refused, also when a page redirects to one, unless `A11YFORGE_ALLOW_PRIVATE_TARGETS` is `true` (`target.ts`).

## A fix

`src/explore/fixes` changes the page in its own browser and runs the check that failed again.

- A fix is **proven** when every affected element passes now, and **partial** when only some do.
- All fixes for the rules on a page are tried together. One that makes another rule fail is taken back.
- A fix for the keyboard is used with the keyboard: focus is sent all the way round a dialog, or the menu is opened with Enter.
- Names and descriptions come from the page, and the result says from where: the words next to a field, a tooltip, the file name of a picture. Unless those words clearly belong to the element, they are marked as a guess.

## The code of a site

`src/source` finds each problem in the code by its tag, its text and what is around it, in HTML, JSX, Vue, Svelte, Astro and other templates. The files are only read. Nothing in them is run.

- A place is **sure** when nothing else in the code fits as well. Otherwise it is shown as a "maybe".
- The patch has only the changes that were tested on the page, moved to where the tag is in the code.
- Repositories have to be public, and are read without running anything in them, not even their Git hooks.

## A repair

`runRepair` in `src/repair/run.ts` is the only place where a model is involved, and the practice shop is the only website it works on. It writes each step to `record.json` when it happens, and the page in the app shows that file.

A change is accepted when all of these pass, and the model's second opinion does not turn it down:

1. The text it wants to replace is in the code exactly once.
2. TypeScript accepts the shop, with strict settings.
3. The shop builds.
4. Tab stays in the dialog, and so does Shift+Tab.
5. The automated rules find the same as before: no new problems, and none of the other planted ones gone.

An answer that does not have the right form, cites evidence that does not exist, or calls the problem something else than what was measured, is refused.

### What was run with a live model

| | Recorded repair | Separate diagnosis |
| --- | --- | --- |
| Date | 26 October 2026 | 1 November 2026 |
| Model | `muse-spark-1.3-contributor` | `meta-models/muse-spark-open-1026`, hosted by Baseten |
| What it did | A whole repair. The first change was refused by TypeScript (`TS18048`), the second one was accepted. | Only the first question. It called the problem `contrast`, although keyboard focus was measured. |
| Files | [`demo/accepted-run`](../../demo/accepted-run/2026-10-26T19-04-29-541Z-27affb) | [Verification run](https://github.com/Amirtheshwaran/a11yforge/tree/275e56b3d01e7e6005a7cad66d640b1f3ce45a9a/submission-assets/live-verification-2026-11-01) |

The recorded repair, from [`model-usage-summary.json`](../../demo/accepted-run/2026-10-26T19-04-29-541Z-27affb/model-usage-summary.json):

| Question | Tokens read | Tokens written | Of these, reasoning | Time |
| --- | ---: | ---: | ---: | ---: |
| What is wrong? | 952 | 880 | 601 | 8.0 s |
| How to change the code? | 1,738 | 1,565 | 919 | 12.4 s |
| How to do it better? | 3,163 | 1,406 | 727 | 9.7 s |
| Is the change good? | 1,078 | 1,055 | 916 | 10.7 s |

One repair says that the loop works, not how often a model gets it right. That was not measured.

The code was rewritten after both runs. An answer like the one from 1 November is refused now. The tests run the new code with the recorded answers, and it has not been run with a live model yet.
