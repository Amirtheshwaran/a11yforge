import type { Frame, Page } from "playwright";
import type { ElementFacts } from "./page-tools.js";

/** Finding, opening and leaving dialogs with nothing but a keyboard. */

export interface DialogOpener {
  selector: string;
  label: string;
  /** The markup itself says that this opens a dialog. */
  announced: boolean;
}

export interface DialogFacts extends ElementFacts {
  modal: boolean;
  /** The name the author gave it, which is all a screen reader announces. */
  givenName: string;
  heading: string;
  stops: number;
  /** It holds an embedded page, whose controls are not among `stops`. */
  embedded: boolean;
}

/** Runs inside the page: the topmost open dialog that is not in `known`. */
export function findNewDialog(known: number[]): DialogFacts | null {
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
    embedded: dialog.querySelector("iframe") !== null,
  };
}

/** Waits for a dialog to open by itself, for as long as the page is still loading something. */
export async function waitForArrival(page: Page, maxMs: number): Promise<DialogFacts | null> {
  let dialog = await page.evaluate(findNewDialog, []);
  if (dialog !== null) return dialog;
  let quiet = false;
  void page.waitForLoadState("networkidle", { timeout: maxMs }).catch(() => undefined).then(() => { quiet = true; });
  while (dialog === null && !quiet) {
    await page.waitForTimeout(100);
    dialog = await page.evaluate(findNewDialog, []);
  }
  return dialog === null ? null : settled(page, [], dialog);
}

/** Waits for one dialog that is known to open by itself. */
export async function waitForDialog(page: Page, selector: string, maxMs: number): Promise<DialogFacts | null> {
  for (let waited = 0; ; waited += 100) {
    const dialog = await page.evaluate(findNewDialog, []);
    if (dialog?.selector === selector) return waited === 0 ? dialog : settled(page, [], dialog);
    if (waited >= maxMs) return null;
    await page.waitForTimeout(100);
  }
}

/** Lets an opening animation finish before anything is measured. */
async function settled(page: Page, known: number[], dialog: DialogFacts): Promise<DialogFacts> {
  await page.waitForTimeout(250);
  return (await page.evaluate(findNewDialog, known)) ?? dialog;
}

/** Makes the next Tab press start at the top of the page, wherever focus is now. */
export async function startAtTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    const start = document.createElement("span");
    start.tabIndex = -1;
    document.body?.prepend(start);
    start.focus({ preventScroll: true });
    start.remove();
    window.scrollTo(0, 0);
  });
}

/** What to call a dialog in a sentence. */
export function calledOf({ givenName, heading }: Pick<DialogFacts, "givenName" | "heading">, unnamed = "the dialog"): string {
  const title = givenName || heading;
  return title === "" ? unnamed : `the "${title}" dialog`;
}

/** The first step of every description of what went wrong in a dialog. */
export const openingOf = (dialog: DialogFacts, opener: DialogOpener | null): string =>
  opener === null ? "The dialog opened by itself." : `Pressed Enter on ${opener.label}, and ${calledOf(dialog)} opened.`;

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
    if (dialog !== null) return { dialog: await settled(page, before, dialog) };
  }
  return { dialog: null };
}

/** Opens a dialog again in another tab, or waits for it when it opens by itself. Null when it does not come back. */
export async function openAgain(page: Page, { selector }: { selector: string }, opener: DialogOpener | null): Promise<DialogFacts | null> {
  const dialog = opener === null ? await waitForDialog(page, selector, 5000) : (await pressOpener(page, opener))?.dialog ?? null;
  return dialog?.selector === selector ? dialog : null;
}

async function waitUntilClosed(page: Page, dialogId: number): Promise<boolean> {
  for (let waited = 0; waited < 700; waited += 100) {
    const isOpen = await page.evaluate((id) => {
      const tools = window.__a11yforge;
      return tools.openDialogs().some((el) => tools.idOf(el) === id);
    }, dialogId);
    if (!isOpen) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

// Names of buttons, in the languages of many websites.
const CLOSES = /^[×✕✖⨯x]$|^(close|cancel|dismiss|skip|(maybe )?later|no,? thank(s| you)|not now|schlie(ß|ss)en|abbrechen|nein,? danke|später|fermer|annuler|non,? merci|plus tard|cerrar|cancelar|no,? gracias|chiudi|annulla|no,? grazie|sluiten|annuleren|nee,? bedankt|fechar)(?!\p{L})/iu;
const REFUSES = /\b(reject|decline|deny|refuse)\b|\b(necessary|essential|required)( cookies)? only\b|\bonly (the )?(strictly )?(necessary|essential|required)\b|\bwithout accepting\b|ablehnen|nur (notwendige|erforderliche|essenzielle)|refuser|sans accepter|rechazar|rifiuta|weigeren|alleen noodzakelijke|rejeitar|recusar/iu;
const TAKES_NOTE = /^(ok(ay)?|got it|(i )?underst(an|oo)d|verstanden|compris|entendido|ho capito|begrepen)(?!\p{L})/iu;
const ACCEPTS = /^((i |yes,? i )?(accept|agree|allow|consent)|continue|(alle )?(cookies )?(akzeptieren|zulassen|erlauben)|zustimmen|einverstanden|(tout )?accepter|aceptar|accett[ao]|accepteren|akkoord|aceitar)(?!\p{L})/iu;
const ABOUT_COOKIES = /cookie|consent|gdpr|privacy|datenschutz|confidentialité|privacidad/iu;

interface Control {
  frame: Frame;
  id: number;
  name: string;
  label: string;
  looksLikeClose: boolean;
}

/** Runs inside a page: the controls in a dialog, or all of them when the page itself is in the dialog. */
function listControls(dialogId: number | null): { text: string; controls: Omit<Control, "frame">[] } {
  const tools = window.__a11yforge;
  const dialog = dialogId === null ? document.body : tools.byId(dialogId);
  if (dialog === null) return { text: "", controls: [] };
  return {
    text: dialog.textContent ?? "",
    controls: tools.tabStops().filter((stop) => tools.contains(dialog, stop)).map((stop) => ({
      id: tools.idOf(stop), name: tools.nameOf(stop), label: tools.describe(stop).label,
      looksLikeClose: /close|dismiss/i.test(`${stop.id} ${stop.getAttribute("class") ?? ""}`),
    })),
  };
}

/** What can be pressed in a dialog now. Questions about cookies are often in an embedded page of their own. */
async function controlsIn(page: Page, dialogId: number): Promise<{ text: string; controls: Control[] }> {
  const main = page.mainFrame();
  const { text, controls } = await main.evaluate(listControls, dialogId);
  const all = { text, controls: controls.map((control) => ({ ...control, frame: main })) };
  for (const frame of page.frames()) {
    if (frame === main) continue;
    try {
      let outer = frame;
      for (let parent = outer.parentFrame(); parent !== null && parent !== main; parent = parent.parentFrame()) outer = parent;
      const isInside = await (await outer.frameElement()).evaluate((el, id) => {
        const tools = window.__a11yforge;
        const dialog = tools.byId(id);
        return dialog !== null && tools.contains(dialog, el as Element);
      }, dialogId);
      if (!isInside) continue;
      const inside = await frame.evaluate(listControls, null);
      all.text += ` ${inside.text}`;
      all.controls.push(...inside.controls.map((control) => ({ ...control, frame })));
    } catch {
      // This embedded page is gone, or does not let anyone look into it.
    }
  }
  return all;
}

/** Presses one control in a dialog with Enter, but only when it really has the focus. */
async function press(page: Page, dialogId: number, { frame, id }: Control): Promise<void> {
  const hasFocus = await frame.evaluate((controlId) => {
    const tools = window.__a11yforge;
    const el = tools.byId(controlId) as HTMLElement | null;
    el?.focus();
    return el !== null && tools.activeElement() === el;
  }, id).catch(() => false);
  const isInDialog = await page.evaluate((dialogNow) => {
    const tools = window.__a11yforge;
    const [dialog, active] = [tools.byId(dialogNow), tools.activeElement()];
    return dialog !== null && active !== null && tools.contains(dialog, active);
  }, dialogId);
  if (hasFocus && isInDialog) await page.keyboard.press("Enter");
}

/**
 * Closes a dialog the way a keyboard user would: with Escape, or else with a
 * button in it. Returns what worked, or null when it stayed open.
 *
 * A dialog that was open from the start may also be refused, and a question
 * about cookies accepted if nothing else helps. That happens in a tab that
 * cannot send anything, so no website is ever told.
 */
export async function leaveDialog(page: Page, dialogId: number, wasOpen: boolean): Promise<string | null> {
  await page.evaluate((id) => {
    const tools = window.__a11yforge;
    const [dialog, active] = [tools.byId(id), tools.activeElement()];
    if (dialog === null || (active !== null && tools.contains(dialog, active))) return;
    (tools.tabStops().find((stop) => tools.contains(dialog, stop)) as HTMLElement | undefined)?.focus();
  }, dialogId);
  await page.keyboard.press("Escape");
  if (await waitUntilClosed(page, dialogId)) return "Escape";

  // One button may only lead to the next, as in "Manage cookies" and then "Reject all".
  const pressed = new Set<string>();
  const keyOf = ({ id, label }: Control): string => `${id} ${label}`;
  while (pressed.size < 4) {
    const { text, controls } = await controlsIn(page, dialogId);
    const left = controls.filter((control) => !pressed.has(keyOf(control)));
    const words = wasOpen ? [REFUSES, TAKES_NOTE, ...(ABOUT_COOKIES.test(text) ? [ACCEPTS] : [])] : [];
    const next = left.find(({ name, looksLikeClose }) => (name === "" ? looksLikeClose : CLOSES.test(name)))
      ?? words.flatMap((each) => left.find(({ name }) => each.test(name)) ?? [])[0];
    if (next === undefined) return null;
    pressed.add(keyOf(next));
    await press(page, dialogId, next);
    if (await waitUntilClosed(page, dialogId)) return next.label;
  }
  return null;
}

/** Closes the dialogs that cover a page when it opens. `closedWith` is null when none was there. */
export async function clearTheWay(page: Page): Promise<{ clear: boolean; closedWith: string | null }> {
  let closedWith: string | null = null;
  let clear = false;
  for (let count = 0; count < 4 && !clear; count += 1) {
    const dialog = await page.evaluate(findNewDialog, []);
    if (dialog?.modal !== true) {
      clear = true;
      break;
    }
    const how = await leaveDialog(page, dialog.id, true);
    if (how === null) break;
    closedWith ??= how;
    await page.waitForTimeout(250); // The next one may only open now.
  }
  return { clear, closedWith };
}
