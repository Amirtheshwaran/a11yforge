import type { Page } from "playwright";
import type { ProbeResult } from "@a11yforge/shared";
import type { ElementFacts } from "../page-tools.js";
import {
  buildProbeResult,
  elementEvidence,
  listOf,
  newTraceRecorder,
  plural,
  type AccessibilityProbe,
  type ProbeContext,
} from "./types.js";

/**
 * Opens dialogs the way a keyboard user would and checks that they can be used.
 *
 * It runs in a practice tab that cannot send data or leave the page. Buttons
 * that say they open a dialog go first, then other plain buttons. Submit
 * buttons, and buttons whose words suggest a purchase, a message or a deletion,
 * are never pressed.
 */

export interface DialogOpener {
  selector: string;
  label: string;
  /** The markup itself says that this opens a dialog. */
  announced: boolean;
}

/** Runs inside the page: buttons that may open a dialog, the likeliest first, and the names of those that are better left alone. */
export function listDialogOpeners(): { openers: DialogOpener[]; risky: string[] } {
  const RISKY = /\b(add|remove|delete|clear|empty|buy|pay|order|purchase|donate|book|reserve|subscribe|unsubscribe|sign ?out|log ?out|send|submit|post|publish|save|confirm|accept|agree|allow|reject|decline|deny|consent|download|print|call|share|like|follow|vote|report|upload|install|reset|restore|cancel)\b/i;
  const tools = window.__a11yforge;
  const announcesDialog = (el: Element): boolean => {
    const target = el.getAttribute("aria-controls") ?? el.getAttribute("popovertarget") ?? el.getAttribute("commandfor")
      ?? (el.getAttribute("href")?.startsWith("#") === true ? el.getAttribute("href")!.slice(1) : null);
    const controlled = target === null || target === "" ? null : document.getElementById(target);
    return el.getAttribute("aria-haspopup") === "dialog" || el.getAttribute("command") === "show-modal"
      || [el.getAttribute("data-toggle"), el.getAttribute("data-bs-toggle")].includes("modal")
      || controlled?.matches('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]') === true;
  };
  const names = new Set<string>();
  const openers: DialogOpener[] = [];
  const risky: string[] = [];
  for (const el of tools.tabStops()) {
    const button = el as HTMLButtonElement;
    const announced = announcesDialog(el);
    if (tools.roleOf(el) !== "button" && !announced) continue;
    const submits = ["submit", "reset", "image"].includes(button.type) && button.form != null;
    const changesPage = el.localName === "a" && !(el.getAttribute("href") ?? "#").startsWith("#");
    const facts = tools.describe(el);
    // Menus and expandable sections have their own check.
    const expands = el.hasAttribute("aria-expanded") && !announced;
    if (submits || changesPage || expands || el.localName === "summary" || el.getAttribute("aria-disabled") === "true") continue;
    if (names.has(facts.label)) continue;
    names.add(facts.label);
    if (RISKY.test(facts.name)) risky.push(facts.name.length > 40 ? `${facts.name.slice(0, 39).trimEnd()}…` : facts.name);
    else openers.push({ selector: facts.selector, label: facts.label, announced });
  }
  return { openers: openers.sort((a, b) => Number(b.announced) - Number(a.announced)), risky };
}

export interface DialogFacts extends ElementFacts {
  modal: boolean;
  /** The name the author gave it, which is all a screen reader announces. */
  givenName: string;
  heading: string;
  stops: number;
}

/** Runs inside the page: the topmost open dialog that is not in `known`. */
function findNewDialog(known: number[]): DialogFacts | null {
  const tools = window.__a11yforge;
  const dialog = tools.openDialogs().filter((el) => !known.includes(tools.idOf(el))).at(-1);
  if (dialog === undefined) return null;
  const heading = dialog.querySelector("h1, h2, h3, h4, h5, h6, [role='heading']");
  return {
    ...tools.describe(dialog),
    modal: tools.isModal(dialog),
    givenName: tools.explicitNameOf(dialog),
    heading: heading === null ? "" : tools.textOf(heading),
    stops: tools.tabStops().filter((el) => tools.contains(dialog, el)).length,
  };
}

/** Runs inside the page: is focus in this dialog, and on what. */
function readPlace(dialogId: number): { place: "inside" | "outside" | "nowhere"; on: ElementFacts | null } {
  const tools = window.__a11yforge;
  const dialog = tools.byId(dialogId);
  const active = tools.activeElement();
  if (active === null || dialog === null) return { place: "nowhere", on: null };
  return { place: tools.contains(dialog, active) ? "inside" : "outside", on: tools.describe(active) };
}

const isOpen = (page: Page, dialogId: number): Promise<boolean> => page.evaluate((id) => {
  const tools = window.__a11yforge;
  return tools.openDialogs().some((el) => tools.idOf(el) === id);
}, dialogId);

async function waitUntilClosed(page: Page, dialogId: number): Promise<boolean> {
  for (let waited = 0; waited < 700; waited += 100) {
    if (!(await isOpen(page, dialogId))) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

const PROBE_ID = "dialog-behavior";
const DIALOG_GUIDE = "https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/";

/** Presses Tab, then Shift+Tab, all the way round. Returns the way focus got out, if it did. */
export async function walkDialog(page: Page, dialog: { id: number; stops: number }): Promise<{
  inside: ElementFacts[];
  escape: { to: ElementFacts; key: string; presses: number } | null;
}> {
  const inside: ElementFacts[] = [];
  const rounds = Math.min(30, dialog.stops + 2);
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let presses = 1; presses <= rounds; presses += 1) {
      await page.keyboard.press(key);
      let now = await page.evaluate(readPlace, dialog.id);
      if (now.place === "outside") {
        await page.waitForTimeout(80); // Some dialogs send focus back a moment later.
        now = await page.evaluate(readPlace, dialog.id);
      }
      // Reaching the browser's own controls ("nowhere") is allowed.
      if (now.place === "outside" && now.on !== null) return { inside, escape: { to: now.on, key, presses } };
      if (now.on !== null) inside.push(now.on);
    }
  }
  return { inside, escape: null };
}

/** Presses a button with Enter. Null when it takes no focus; `dialog` is null when nothing opened. */
export async function pressOpener(page: Page, opener: DialogOpener): Promise<{ dialog: DialogFacts | null } | null> {
  const before = await page.evaluate((selector) => {
    const tools = window.__a11yforge;
    const el = tools.find(selector) as HTMLElement | null;
    el?.focus();
    return el !== null && tools.activeElement() === el ? tools.openDialogs().map((dialog) => tools.idOf(dialog)) : null;
  }, opener.selector);
  if (before === null) return null;
  await page.keyboard.press("Enter");
  for (let waited = 0; waited < (opener.announced ? 1500 : 450); waited += 75) {
    await page.waitForTimeout(75);
    const dialog = await page.evaluate(findNewDialog, before);
    if (dialog === null) continue;
    await page.waitForTimeout(250); // Let an opening animation settle before measuring.
    return { dialog: (await page.evaluate(findNewDialog, before)) ?? dialog };
  }
  return { dialog: null };
}

export interface DialogCheck {
  results: ProbeResult[];
  closed: boolean;
  closedWith: string;
  /** What had focus after it closed. */
  focusAfter: string | null;
}

export async function checkDialog(ctx: ProbeContext, page: Page, dialog: DialogFacts, opener: DialogOpener | null): Promise<DialogCheck> {
  const startedAt = new Date().toISOString();
  const title = dialog.givenName || dialog.heading;
  const called = title === "" ? "the dialog" : `the "${title}" dialog`;
  const results: ProbeResult[] = [];
  const opening = opener === null ? "The dialog was open when the page loaded." : `Pressed Enter on ${opener.label}, and ${called} opened.`;
  const context = { dialog: { selector: dialog.selector, name: title, html: dialog.html, around: dialog.around }, opener };
  ctx.say(opening);
  const fail = async (input: {
    kind: string; severity: ProbeResult["severity"]; title: string; summary: string; steps: string[];
    path: ElementFacts[]; reference: string;
  }): Promise<void> => {
    ctx.say(input.title);
    const screenshot = await ctx.captureScreenshot();
    const trace = newTraceRecorder(ctx.pageUrl);
    for (const step of [opening, ...input.steps]) trace.record("step", step);
    results.push(buildProbeResult(ctx, {
      probeId: PROBE_ID,
      status: "failed",
      title: input.title,
      humanSummary: input.summary,
      severity: input.severity,
      evidence: input.path.map((element) => elementEvidence(input.kind, element, input.title, screenshot, context)),
      actionTrace: trace.steps,
      screenshots: screenshot === null ? [] : [screenshot],
      standardReferences: [input.reference],
      startedAt,
    }));
  };

  // The automated rules already cover a dialog that was open when they ran.
  if (dialog.givenName === "" && opener !== null) {
    await fail({
      kind: "dialog-missing-name", severity: "serious", title: "A dialog does not say what it is.",
      summary: `${opener.label} opens a dialog that has no name${dialog.heading === "" ? "" : `, although it shows the heading "${dialog.heading}"`}. Screen readers announce only "dialog".`,
      steps: ["Read the dialog's name as a screen reader would: there is none."], path: [dialog], reference: DIALOG_GUIDE,
    });
  }

  let walked = "";
  if (dialog.modal) {
    const { inside, escape } = await walkDialog(page, dialog);
    if (escape !== null) {
      const path = [...new Map(inside.map((element) => [element.id, element])).values(), escape.to];
      await fail({
        kind: "dialog-focus-escape", severity: "critical", title: "Keyboard focus can leave an open dialog.",
        summary: `While ${called} was still open, pressing ${escape.key} moved focus to ${escape.to.label} on the page behind it. People using a keyboard or screen reader can end up operating a page they cannot see.`,
        steps: [
          ...(inside.length === 0 ? [] : [`Pressed ${escape.key} through ${listOf(inside.map((element) => element.label))}.`]),
          `Pressed ${escape.key} again: focus moved to ${escape.to.label}, outside the dialog.`,
        ],
        path, reference: "https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html",
      });
    } else {
      walked = `Tab and Shift+Tab stayed on its ${plural(dialog.stops, "control")}. `;
    }
  }

  // Leave it the way a keyboard user would.
  if (await page.evaluate(readPlace, dialog.id).then(({ place }) => place !== "inside")) {
    await page.evaluate((id) => {
      const tools = window.__a11yforge;
      const el = tools.byId(id);
      if (el !== null) (tools.tabStops().find((stop) => tools.contains(el, stop)) as HTMLElement | undefined)?.focus();
    }, dialog.id);
  }
  await page.keyboard.press("Escape");
  let closedWith = "Escape";
  let closed = await waitUntilClosed(page, dialog.id);
  if (!closed) {
    const button = await page.evaluate((id) => {
      const tools = window.__a11yforge;
      const el = tools.byId(id);
      const close = el === null ? undefined : tools.tabStops().find((stop) => tools.contains(el, stop) && /^(close|cancel|dismiss|no,? thanks|not now|back|×|✕|x)\b/i.test(tools.nameOf(stop)));
      (close as HTMLElement | undefined)?.focus();
      return close === undefined ? null : tools.describe(close).label;
    }, dialog.id);
    if (button !== null) {
      await page.keyboard.press("Enter");
      closedWith = button;
      closed = await waitUntilClosed(page, dialog.id);
    }
  }
  let focusAfter: string | null = null;
  if (closed && opener !== null) {
    await page.waitForTimeout(100);
    const after = await page.evaluate((selector) => {
      const tools = window.__a11yforge;
      const button = tools.find(selector);
      const active = tools.activeElement();
      return { focus: active === null ? null : tools.describe(active).label, opener: button !== null && tools.isRendered(button) ? tools.describe(button) : null };
    }, opener.selector);
    focusAfter = after.focus;
    if (after.focus === null && after.opener !== null) {
      await fail({
        kind: "dialog-focus-lost", severity: "moderate", title: "Closing a dialog loses the reader's place.",
        summary: `After ${called} closed, keyboard focus was nowhere on the page instead of back on ${after.opener.label}. People using a keyboard have to start again from the top.`,
        steps: [`Closed the dialog with ${closedWith}.`, "Looked for keyboard focus: no control had it."],
        path: [after.opener], reference: "https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html",
      });
    }
  }

  if (results.length === 0) {
    results.push(buildProbeResult(ctx, {
      probeId: PROBE_ID,
      status: dialog.modal ? "passed" : "observed",
      title: dialog.modal ? `${called[0]?.toUpperCase()}${called.slice(1)} can be used with a keyboard.` : `${called[0]?.toUpperCase()}${called.slice(1)} leaves the page behind it available.`,
      humanSummary: `${opening} ${walked}${closed ? `${closedWith} closed it${opener === null ? "" : " and focus went back to the page"}.` : "It stayed open when Escape was pressed."}`,
      startedAt,
    }));
  }
  return { results, closed, closedWith, focusAfter };
}

const MAX_DIALOGS = 3;
const MAX_OPENERS = 10;

export const dialogProbe: AccessibilityProbe = {
  id: PROBE_ID,
  name: "the check of dialogs",
  doing: "Opening dialogs and checking them with the keyboard.",
  pressesControls: true,
  applicable: (surface) => surface.dialogCount > 0 || surface.buttonCount > 0,

  execute: async (ctx: ProbeContext) => {
    const startedAt = new Date().toISOString();
    const results: ProbeResult[] = [];
    const tested = new Set<string>();
    let { page } = ctx;
    let dialogs = 0;
    let pressed = 0;

    const initial = await page.evaluate(findNewDialog, []);
    if (initial !== null) {
      dialogs += 1;
      tested.add(initial.selector);
      const { results: found, closed } = await checkDialog(ctx, page, initial, null);
      results.push(...found);
      if (!closed) page = await ctx.freshPage();
    }

    const { openers, risky } = await page.evaluate(listDialogOpeners);
    let tried = 0;
    for (const opener of openers.slice(0, MAX_OPENERS)) {
      ctx.checkCancelled();
      if (dialogs >= MAX_DIALOGS || ctx.outOfTime()) break;
      tried += 1;
      const opened = await pressOpener(page, opener);
      if (opened === null) continue;
      pressed += 1;
      const { dialog } = opened;
      if (dialog === null) {
        await page.keyboard.press("Escape"); // Whatever else opened should not stay in the way.
        continue;
      }
      if (!tested.has(dialog.selector)) {
        tested.add(dialog.selector);
        dialogs += 1;
        const { results: found, closed } = await checkDialog(ctx, page, dialog, opener);
        results.push(...found);
        if (closed) continue;
      }
      page = await ctx.freshPage();
    }

    const left = openers.length - tried;
    if (left > 0) ctx.limit("not-pressed", `${plural(left, "more button")} that may open a dialog ${left === 1 ? "was" : "were"} not pressed.`);
    if (risky.length > 0) {
      const [they, them] = risky.length === 1 ? ["it", "it"] : ["they", "them"];
      ctx.limit("not-pressed", `${plural(risky.length, "button was", "buttons were")} not pressed, because ${they} may do something for real: ${listOf(risky.map((name) => `"${name}"`))}. Try ${them} yourself with the keyboard.`);
    }

    if (results.length > 0) return results;
    return [buildProbeResult(ctx, {
      probeId: PROBE_ID,
      status: "not-applicable",
      title: "No dialog opened on this page.",
      humanSummary: pressed === 0
        ? "Nothing on this page looked safe to press that might open a dialog."
        : `Pressed ${plural(pressed, "button")} that might open a dialog. None did.`,
      startedAt,
    })];
  },
};
