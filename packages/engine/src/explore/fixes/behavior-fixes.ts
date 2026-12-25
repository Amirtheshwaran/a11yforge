import type { Page } from "playwright";
import type { Fix, FixEdit, ProbeResult } from "@a11yforge/shared";
import { affectedBy, affectedByRule } from "../findings.js";
import { openAgain, pressOpener, startAtTop, type DialogOpener } from "../dialogs.js";
import { checkDialog } from "../probes/dialog-probe.js";
import { listExpandables, pressExpandable, readExpandState, type ExpandState } from "../probes/disclosure-probe.js";
import { findCover, findHiding, focusShows, type Cover } from "../focus-visibility.js";
import { focusById, readFocus } from "../probes/keyboard-probe.js";
import { findUnreachableTabs, listTabs } from "../probes/tabs-probe.js";
import { loadAxe } from "../probes/axe-probe.js";
import { listOf, plural, type ProbeContext } from "../probes/types.js";
import { announcementsOf, withAnnouncement } from "./announced.js";
import { installFixTools, type Proposal } from "./in-page.js";
import { announce, closeUp, fixRules, photographAround } from "./rule-fixes.js";
import { dialogScript, expandedScript, pressScript, skipHiddenScript, tabsScript, untrapScript } from "./scripts.js";
import { StyleReader, type StyleSource } from "./style-source.js";

/**
 * Fixes for what the scanner ran into while using the page.
 *
 * Each is tried in a fresh practice tab: the change is made, and the same keys
 * are pressed again. A fix is only reported when the problem is gone.
 */

export interface BehaviorFixContext extends ProbeContext {
  saveImages: (before: Buffer, after: Buffer) => Promise<Fix["images"]>;
}

interface Attempt {
  ctx: BehaviorFixContext;
  result: ProbeResult;
  /** Everything found on this page, because one script can solve two problems. */
  failed: ProbeResult[];
}

/** An affected element, as the check recorded it. */
interface Affected {
  selector: string;
  role: string;
  name: string;
  label: string;
}

const kindOf = (result: ProbeResult): string => result.evidence[0]?.kind ?? "";

const affectedElements = (result: ProbeResult): Affected[] => result.evidence.map(({ data }) => ({
  selector: String(data["selector"]), role: String(data["role"]), name: String(data["name"]), label: String(data["boxLabel"]),
}));

/** Opens a fresh practice tab and finds the affected elements in it. Null for one that is not there this time. */
async function freshTab(ctx: BehaviorFixContext, affected: Affected[], firstVisit = false): Promise<{ page: Page; ids: (number | null)[] }> {
  const page = await ctx.freshPage(firstVisit);
  await page.evaluate(installFixTools);
  const ids = await page.evaluate((selectors) => selectors.map((selector) => {
    const el = window.__a11yforge.find(selector);
    return el === null ? null : window.__a11yforge.idOf(el);
  }), affected.map(({ selector }) => selector));
  return { page, ids };
}

const present = (ids: (number | null)[]): number[] => ids.filter((id): id is number => id !== null);
const selectorFor = (page: Page, ids: number[]): Promise<string | null> => page.evaluate((list) => window.__a11yforgeFixes.selectorFor(list), ids);
const countStops = (page: Page): Promise<number> => page.evaluate(() => window.__a11yforge.tabStops().length);

/** Makes the changes. Returns how they read in the code, and what screen readers call each element afterwards. */
async function applyAll(page: Page, proposals: Proposal[]): Promise<{ edits: FixEdit[]; names: string[] }> {
  const named = proposals.filter(({ words }) => words !== null).map(({ id }) => id);
  const before = await announcementsOf(page, named);
  const shown = await page.evaluate((all) => {
    for (const proposal of all) window.__a11yforgeFixes.apply(proposal);
    return all.map((proposal) => window.__a11yforgeFixes.show(proposal));
  }, proposals);
  const after = await announcementsOf(page, named);
  return {
    edits: proposals.flatMap(({ id }, index) => withAnnouncement(shown[index] ?? [], before.get(id), after.get(id))),
    names: named.flatMap((id) => after.get(id)?.name || []),
  };
}

const fixOf = (fixed: number, total: number, fix: Pick<Fix, "summary" | "proof"> & Partial<Fix>): Fix | null => fixed === 0 ? null : {
  status: fixed === total ? "proven" : "partial", edits: [], code: "", language: "js", cause: "", images: null, fixed, total, ...fix,
};

// ------------------------------------------------------------------ dialogs

async function holdFocus({ ctx, result, failed }: Attempt): Promise<Fix | null> {
  const { dialog, opener } = result.evidence[0]?.data as { dialog: { selector: string }; opener: DialogOpener | null };
  const leaks = failed.some((other) => kindOf(other) === "dialog-focus-escape");
  const { page } = await freshTab(ctx, [], opener === null);
  // What Tab can reach without the dialog. Nothing of it may be lost.
  const stops = opener === null ? ctx.surface.keyboardOrderSize : await countStops(page);
  const isModal = leaks || await page.evaluate((selector) => window.__a11yforge.find(selector)?.getAttribute("aria-modal") !== null, dialog.selector);
  const code = dialogScript(isModal ? '[aria-modal="true"]' : '[role="dialog"], [role="alertdialog"], dialog[open]', leaks);
  await page.evaluate(code);
  // A script that takes a closed dialog for an open one would switch the page off.
  if (opener !== null && (await countStops(page)) < stops) return null;

  const opened = await openAgain(page, dialog, opener);
  if (opened === null) return null;
  const check = await checkDialog({ ...ctx, captureScreenshot: async () => null, say: () => undefined }, page, opened, opener);
  const remaining = check.results.map(kindOf);
  const after = await countStops(page);
  if (check.closedWith === null || remaining.includes(kindOf(result)) || remaining.includes("dialog-focus-escape") || after < stops) return null;

  const pressed = opener === null ? "" : `pressed Enter on ${opener.label} and `;
  return fixOf(1, 1, {
    summary: kindOf(result) === "dialog-focus-escape"
      ? "Keep focus inside the dialog while it is open."
      : "Send focus back to the control that opened the dialog.",
    code,
    proof: [
      ...(leaks ? [`Added this script to the page in a real browser, ${pressed}pressed Tab and Shift+Tab all the way round: focus stayed ${opened.embedded ? "in the dialog" : `on the dialog's ${plural(opened.stops, "control")}`}.`] : []),
      ...(opener === null || check.focusAfter === null ? [] : [`${leaks ? "" : `Added this script to the page in a real browser and ${pressed.replace(/ and $/, "")}. `}Closed the dialog with ${check.closedWith}: focus went back to ${check.focusAfter}.`]),
      `Afterwards Tab could still reach all ${plural(after, "control")} on the page.`,
    ],
  });
}

async function nameDialog({ ctx, result }: Attempt): Promise<Fix | null> {
  const { opener } = result.evidence[0]?.data as { opener: DialogOpener };
  const { page } = await freshTab(ctx, []);
  const dialog = (await pressOpener(page, opener))?.dialog ?? null;
  if (dialog === null) return null;
  const own = await page.evaluate((id) => window.__a11yforgeFixes.propose([{ rule: "aria-dialog-name", id, data: [] }], null), dialog.id);
  const openerName = /"(.+)"/.exec(opener.label)?.[1] ?? "";
  const fallback: Proposal[] = openerName === "" ? [] : [{
    rule: "aria-dialog-name", id: dialog.id, changes: [{ id: dialog.id, set: { "aria-label": openerName } }],
    words: { text: openerName, from: "the button that opens it", guessed: true },
  }];
  const { edits, names: [name] } = await applyAll(page, own.length > 0 ? own : fallback);
  if (name === undefined) return null;
  return fixOf(1, 1, {
    summary: own.length > 0 ? "Name the dialog after its own heading." : "Give the dialog a name.",
    edits: edits.reverse(),
    proof: [`Made this change in a real browser and opened the dialog with ${opener.label} again: the browser now tells screen readers it is the "${name}" dialog.`],
  });
}

/** Opens the dialog again and fixes what the automated rules found in it. Null when it does not open again. */
export async function fixRulesInDialog(ctx: BehaviorFixContext, result: ProbeResult): Promise<Map<string, Fix> | null> {
  const { dialog, opener } = result.evidence[0]?.data as { dialog: { selector: string }; opener: DialogOpener | null };
  const page = await ctx.freshPage(opener === null);
  const opened = await openAgain(page, dialog, opener);
  if (opened === null) return null;
  await loadAxe(page);
  return fixRules({ ...ctx, page, found: affectedByRule(result), within: opened.id });
}

// --------------------------------------------------------------------- tabs

async function nameTabs({ ctx, result }: Attempt): Promise<Fix | null> {
  const { page, ids } = await freshTab(ctx, affectedElements(result));
  const nodes = present(ids).map((id) => ({ rule: "aria-command-name", id, data: [] }));
  const proposals = await page.evaluate((list) => window.__a11yforgeFixes.propose(list, null), nodes);
  const { edits, names } = await applyAll(page, proposals);
  return fixOf(names.length, ids.length, {
    summary: "Give each tab a name.", edits,
    proof: [`Made this change in a real browser and asked it what screen readers are told: ${listOf(names.map((name) => `"${name}"`))}.`],
  });
}

async function moveBetweenTabs({ ctx, result }: Attempt): Promise<Fix | null> {
  const affected = affectedElements(result).map(({ selector }) => selector);
  const { page } = await freshTab(ctx, []);
  const lists = (await page.evaluate(listTabs)).filter(({ tabs }) => tabs.some((tab) => affected.includes(tab.selector)));
  const changes = await page.evaluate((all) => all.flatMap((tabs) => {
    const start = tabs.find((tab) => tab.selected) ?? tabs[0];
    const needed = (id: number): boolean => window.__a11yforge.byId(id)?.hasAttribute("tabindex") === false && (window.__a11yforge.byId(id) as HTMLElement).tabIndex < 0;
    return tabs.filter((tab) => needed(tab.id)).map((tab) => ({ id: tab.id, set: { tabindex: tab.id === start?.id ? "0" : "-1" } }));
  }), lists.map(({ tabs }) => tabs.map(({ id, selected }) => ({ id, selected }))));
  const { edits } = await applyAll(page, changes.map((change) => ({ rule: "tabs", id: change.id, changes: [change], words: null })));
  const code = tabsScript(await page.evaluate((ids) => ids.some((id) => !["button", "a"].includes(window.__a11yforge.byId(id)?.localName ?? "")), lists.flatMap(({ tabs }) => tabs.map((tab) => tab.id))));
  await page.evaluate(code);
  const stuck: string[] = [];
  const labels: string[] = [];
  for (const list of (await page.evaluate(listTabs)).filter(({ tabs }) => tabs.some((tab) => affected.includes(tab.selector)))) {
    labels.push(...list.tabs.map((tab) => tab.label));
    stuck.push(...(await findUnreachableTabs(page, list)).map((tab) => tab.selector));
  }
  const fixed = affected.filter((selector) => !stuck.includes(selector)).length;
  return fixOf(labels.length === 0 ? 0 : fixed, affected.length, {
    summary: "Let the arrow keys move between the tabs.", edits, code,
    proof: [`Added this script to the page in a real browser and pressed the arrow keys: focus reached ${listOf(labels)}.`],
  });
}

// ------------------------------------------------- controls and their state

async function pressWithKeys({ ctx, result }: Attempt): Promise<Fix | null> {
  const affected = affectedElements(result);
  const { page, ids } = await freshTab(ctx, affected);
  const selector = await selectorFor(page, present(ids));
  if (selector === null) return null;
  const code = pressScript(selector, ["Enter", "Space"]);
  await page.evaluate(code);
  const controls = (await page.evaluate(listExpandables)).filter((control) => affected.some((entry) => entry.selector === control.selector));
  const opened: string[] = [];
  for (const control of controls) if ((await pressExpandable(page, control)).with === "keyboard") opened.push(control.label);
  return fixOf(opened.length, affected.length, {
    summary: "Let the keyboard press it too.", code,
    proof: [`Added this script to the page in a real browser, focused ${listOf(opened)} and pressed Enter: ${opened.length === 1 ? "it opened" : "they opened"}.`],
  });
}

async function announceState({ ctx, result }: Attempt): Promise<Fix | null> {
  const affected = affectedElements(result);
  const { page, ids } = await freshTab(ctx, affected);
  const selector = await selectorFor(page, present(ids));
  if (selector === null) return null;
  const code = expandedScript(selector);
  await page.evaluate(code);
  const controls = (await page.evaluate(listExpandables)).filter((control) => affected.some((entry) => entry.selector === control.selector));
  const truthful: string[] = [];
  for (const control of controls) {
    const settled = async (): Promise<ExpandState> => {
      await page.waitForTimeout(500); // Opening may be animated.
      return page.evaluate(readExpandState, control.id);
    };
    const { before } = await pressExpandable(page, control);
    const after = await settled();
    await page.evaluate(focusById, control.id);
    await page.keyboard.press("Enter");
    const again = await settled();
    const states = [before, after, again];
    if (after.shown !== before.shown && states.every(({ expanded, shown }) => expanded === String(shown))) truthful.push(control.label);
  }
  return fixOf(truthful.length, affected.length, {
    summary: "Keep aria-expanded in step with what is on screen.", code,
    proof: [`Added this script to the page in a real browser and pressed ${listOf(truthful)} twice: each time, what screen readers are told matched what was on screen.`],
  });
}

/** Runs inside the page: counts presses of one element, without letting the page react to them. */
function countPresses(id: number): void {
  const holder = window as unknown as { __a11yforgePresses?: { id: number; count: number } };
  const isFirst = holder.__a11yforgePresses === undefined;
  const state = holder.__a11yforgePresses ??= { id, count: 0 };
  state.id = id;
  state.count = 0;
  if (!isFirst) return;
  window.addEventListener("click", (event) => {
    const el = window.__a11yforge.byId(state.id);
    if (el === null || event.composedPath()[0] !== el) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    state.count += 1;
  }, true);
}

/** Roles that a press is enough for. A slider or a text box needs far more than that. */
const PRESSABLE = ["button", "link", "checkbox", "switch"];

async function makeReachable({ ctx, result }: Attempt): Promise<Fix | null> {
  const MAX_CONTROLS = 25;
  const { page, ids } = await freshTab(ctx, affectedElements(result).slice(0, MAX_CONTROLS));
  const proposals: Proposal[] = await page.evaluate(({ list, pressable }) => list.flatMap((id) => {
    const el = window.__a11yforge.byId(id);
    const role = el?.getAttribute("role") ?? null;
    // A list item or table cell that became a button would no longer be one.
    const canChange = role === null ? !["li", "td", "th", "tr", "dt", "dd", "option", "fieldset"].includes(el?.localName ?? "") : pressable.includes(role);
    return canChange ? [{ rule: "reach", id, changes: [{ id, set: { ...(role === null ? { role: "button" } : {}), tabindex: "0" } }], words: null }] : [];
  }), { list: present(ids), pressable: PRESSABLE });
  if (proposals.length === 0) return null;

  await loadAxe(page);
  const problems = (): Promise<string[]> => page.evaluate(async () => (await window.__a11yforgeFixes.failing()).map(({ rule, id }) => `${rule}:${id}`));
  const before = new Set(await problems());
  await applyAll(page, proposals);
  const worse = new Set((await problems()).filter((key) => !before.has(key)).map((key) => Number(key.split(":").at(-1))));

  const roles = await page.evaluate((list) => list.map((id) => window.__a11yforge.byId(id)?.getAttribute("role") ?? ""), proposals.map(({ id }) => id));
  const links = proposals.filter((_, index) => roles[index] === "link").map(({ id }) => id);
  const buttons = proposals.map(({ id }) => id).filter((id) => !links.includes(id));
  const [linkSelector, buttonSelector] = [links.length === 0 ? null : await selectorFor(page, links), buttons.length === 0 ? null : await selectorFor(page, buttons)];
  const code = [
    ...(buttonSelector === null ? [] : [pressScript(buttonSelector, ["Enter", "Space"])]),
    ...(linkSelector === null ? [] : [pressScript(linkSelector, ["Enter"])]),
  ].join("\n\n");
  if (code === "") return null;
  await page.evaluate(code);

  const works: Proposal[] = [];
  for (const proposal of proposals) {
    const { id } = proposal;
    if (worse.has(id)) continue;
    // Step onto the control before it, then press Tab for real.
    await page.evaluate((elementId) => {
      const tools = window.__a11yforge;
      const stops = tools.tabStops();
      const previous = stops[stops.findIndex((el) => tools.idOf(el) === elementId) - 1] as HTMLElement | undefined;
      if (previous === undefined) (tools.activeElement() as HTMLElement | null)?.blur();
      previous?.focus();
    }, id);
    await page.keyboard.press("Tab");
    let reached = (await page.evaluate(readFocus)).stop?.id === id;
    if (!reached) reached = await page.evaluate((elementId) => window.__a11yforge.tabStops().some((el) => window.__a11yforge.idOf(el) === elementId), id) && await page.evaluate(focusById, id);
    let presses = 0;
    const keys = links.includes(id) ? ["Enter"] : ["Enter", "Space"];
    for (const key of keys) {
      await page.evaluate(countPresses, id);
      await page.evaluate(focusById, id);
      await page.keyboard.press(key);
      presses += await page.evaluate(() => (window as unknown as { __a11yforgePresses: { count: number } }).__a11yforgePresses.count);
    }
    if (reached && presses === keys.length) works.push(proposal);
  }
  const edits = withAnnouncement(await page.evaluate((all) => all.flatMap((proposal) => window.__a11yforgeFixes.show(proposal)), works), undefined, undefined);
  const labels = await page.evaluate((list) => list.flatMap((id) => {
    const el = window.__a11yforge.byId(id);
    return el === null ? [] : [window.__a11yforge.describe(el).label];
  }), works.map(({ id }) => id));
  return fixOf(works.length, affectedBy(result), {
    summary: "Let Tab reach it and the keyboard press it. Best of all, make it a real <button> or <a href>, which needs no script.",
    edits, code,
    proof: [
      `Made these changes in a real browser: Tab now reaches ${listOf(labels)}, and ${links.length === works.length ? "Enter presses" : "Enter and Space press"} ${works.length === 1 ? "it" : "each of them"}.`,
      "The automated rules found no new problem afterwards.",
    ],
  });
}

// -------------------------------------------------------------------- focus

async function untrap({ ctx, result }: Attempt): Promise<Fix | null> {
  const affected = affectedElements(result);
  const { page, ids: found } = await freshTab(ctx, affected);
  const ids = present(found);
  const [first, last] = [ids[0], ids.at(-1)];
  const selector = first === undefined ? null : await selectorFor(page, ids);
  if (selector === null || first === undefined || last === undefined) return null;
  const code = untrapScript(selector);
  await page.evaluate(code);
  const leave = async (from: number, key: string): Promise<string | null> => {
    if (!(await page.evaluate(focusById, from))) return null;
    for (let presses = 0; presses <= ids.length; presses += 1) {
      await page.keyboard.press(key);
      await page.waitForTimeout(200); // Some traps pull focus back a moment later.
      const { stop } = await page.evaluate(readFocus);
      if (stop === null) return key === "Tab" ? "the end of the page" : "the start of the page";
      if (!ids.includes(stop.id)) return stop.label;
    }
    return null;
  };
  const next = await leave(last, "Tab");
  const previous = next === null ? null : await leave(first, "Shift+Tab");
  if (next === null || previous === null) return null;
  return fixOf(1, 1, {
    summary: "Let the Tab key leave.", code,
    proof: [`Added this script to the page in a real browser and focused ${listOf(affected.map(({ label }) => label))} again: Tab moved on to ${next}, and Shift+Tab moved back to ${previous}.`],
  });
}

const RING = ["outline: 2px solid #000", "box-shadow: 0 0 0 4px #fff"];
const REVEAL = [
  "position: fixed", "top: 8px", "left: 8px", "z-index: 2147483647", "width: auto", "height: auto", "margin: 0", "padding: 8px 16px",
  "clip: auto", "clip-path: none", "overflow: visible", "opacity: 1", "transform: none", "background: #fff", "color: #000", ...RING,
];
const cssRule = (selectors: string[], declarations: string[], important: boolean): string =>
  `${[...new Set(selectors)].join(",\n")} {\n${declarations.map((line) => `  ${line}${important ? " !important" : ""};`).join("\n")}\n}`;

/** Adds a state to each selector in a list, before any ::before or ::after. */
const withState = (list: string, state: string): string[] => list.split(/,\s*\n\s*/).map((selector) => selector.replace(/(::[\w-]+)?$/, `${state}$1`));

/** Adds these styles to the page, in place of the ones that were tried before. */
const useStyles = (page: Page, css: string): Promise<void> => page.evaluate((text) => {
  const holder = window as unknown as { __a11yforgeFocus?: CSSStyleSheet };
  if (holder.__a11yforgeFocus === undefined) {
    holder.__a11yforgeFocus = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, holder.__a11yforgeFocus];
  }
  holder.__a11yforgeFocus.replaceSync(text);
}, css);

type Way = "ring" | "inside" | "reveal" | "around" | "next" | "none";

/** Runs inside the page: why focus cannot be seen here, and which element could show it. */
function explainFocus(id: number): { way: Way; holder: number } {
  const tools = window.__a11yforge;
  const el = tools.byId(id) as HTMLElement;
  el.focus();
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const width = document.documentElement.scrollWidth;
  const isHidden = rect.width <= 2 || rect.height <= 2 || !el.checkVisibility({ opacityProperty: true })
    || (style.clip !== "auto" && style.position === "absolute") || style.clipPath !== "none"
    || rect.right + window.scrollX <= 0 || rect.bottom + window.scrollY <= 0 || rect.left + window.scrollX >= width;
  if (!isHidden) return { way: "ring", holder: id };
  if (!["input", "select"].includes(el.localName)) {
    // Only a skip link belongs on top of the page. Anything else that is off
    // screen, such as a slide, needs a person to decide.
    if (el.localName === "a" && (el as HTMLAnchorElement).hash.length > 1 && (el as HTMLAnchorElement).pathname === location.pathname) return { way: "reveal", holder: id };
    return { way: Array.from(el.children).some((child) => child.getBoundingClientRect().height > 4) ? "inside" : "none", holder: id };
  }
  // A real checkbox is often hidden behind a drawn one. The drawn one has to show focus.
  if (el.nextElementSibling?.localName === "label") return { way: "next", holder: id };
  for (let node = el.parentElement; node !== null && node !== document.body; node = node.parentElement) {
    if (node.querySelectorAll("a[href], button, input, select, textarea").length > 1) break;
    const box = node.getBoundingClientRect();
    if (box.width > 4 && box.height > 4 && tools.isRendered(node)) return { way: "around", holder: tools.idOf(node) };
  }
  return { way: "none", holder: id };
}

/** Whether focus here can certainly be seen now. */
async function showsFocus(page: Page, id: number): Promise<boolean> {
  if (!(await page.evaluate(focusById, id))) return false;
  const { stop } = await page.evaluate(readFocus);
  return stop?.id === id && (stop.outlined || (await focusShows(page, stop)).answer === "yes");
}

async function showFocus({ ctx, result }: Attempt): Promise<Fix | null> {
  const MAX_CONTROLS = 40;
  const { page, ids: found } = await freshTab(ctx, affectedElements(result).slice(0, MAX_CONTROLS));
  const ids = present(found);
  if (ids.length === 0) return null;
  await page.keyboard.press("Tab"); // From here on the browser treats focus as moved by keyboard.
  const reasons = new Map(await Promise.all(ids.map(async (id) => [id, await page.evaluate(explainFocus, id)] as const)));

  // Undo the page's own rule where one removes the outline.
  const reader = await StyleReader.open(page).catch(() => null);
  const sources = new Map<number, StyleSource>();
  try {
    for (const id of ids) {
      if (reader === null || reasons.get(id)?.way !== "ring") continue;
      const source = await reader.find(id, ["outline", "outline-style", "outline-width", "outline-color"], { focused: true }).catch(() => null);
      if (source !== null && /none|transparent|:\s*0/.test(source.declaration)) sources.set(id, source);
    }
  } finally {
    await reader?.close();
  }

  const focusSelector = (selector: string): string => (/:focus(?![-\w])/.test(selector)
    ? selector.replace(/:focus(?![-\w])/g, ":focus-visible") : withState(selector, ":focus-visible").join(",\n"));
  const rulesFor = async (list: number[], isFirstTry: boolean): Promise<string[]> => {
    const of = (way: Way): number[] => list.filter((id) => reasons.get(id)?.way === way);
    const own = isFirstTry ? of("ring").filter((id) => sources.has(id)) : [];
    const others = of("ring").filter((id) => !own.includes(id));
    const select = async (some: number[]): Promise<string> => (some.length === 0 ? "" : (await selectorFor(page, some)) ?? "");
    // Things of one kind in one place share a rule. A ring on a neighbor does no harm.
    const loose = others.length === 0 ? [] : (await page.evaluate((some) => window.__a11yforgeFixes.looseSelectorFor(some), others)).split(",\n");
    const [inside, reveal, around, next] = [await select(of("inside")), await select(of("reveal")), await select(of("around").flatMap((id) => reasons.get(id)?.holder ?? [])), await select(of("next"))];
    const ring = [
      ...own.map((id) => focusSelector(sources.get(id)?.selector ?? "")),
      ...(loose.length > 6 ? [":focus-visible"] : loose.map((selector) => `${selector}:focus-visible`)),
      ...(inside === "" ? [] : withState(inside, ":focus-visible > *")),
      ...(around === "" ? [] : withState(around, ":has(:focus-visible)")),
      ...(next === "" ? [] : withState(next, ":focus-visible + label")),
    ];
    const important = !isFirstTry || others.length > 0 || own.some((id) => sources.get(id)?.important === true);
    return [
      ...(ring.length === 0 ? [] : [cssRule(ring, RING, important)]),
      ...(reveal === "" ? [] : [cssRule(withState(reveal, ":focus"), REVEAL, !isFirstTry)]),
    ];
  };
  const stillHidden = async (list: number[]): Promise<number[]> => {
    const hidden: number[] = [];
    for (const id of list) if (ctx.outOfTime() || !(await showsFocus(page, id))) hidden.push(id);
    return hidden;
  };

  const possible = ids.filter((id) => reasons.get(id)?.way !== "none");
  let rules = await rulesFor(possible, true);
  await useStyles(page, rules.join("\n"));
  const stubborn = await stillHidden(possible);
  let fixed = possible.filter((id) => !stubborn.includes(id));
  if (stubborn.length > 0) {
    const stronger = await rulesFor(stubborn, false);
    await useStyles(page, [...rules, ...stronger].join("\n"));
    const hopeless = await stillHidden(stubborn);
    const helped = stubborn.filter((id) => !hopeless.includes(id));
    // Only what works belongs in the report, so write it again without the rest.
    rules = [...(await rulesFor(fixed, true)), ...(await rulesFor(helped, false))];
    await useStyles(page, rules.join("\n"));
    const remaining = await stillHidden([...fixed, ...helped]);
    fixed = [...fixed, ...helped].filter((id) => !remaining.includes(id));
  }
  const [example] = fixed;
  if (example === undefined) return null;

  const pictureOf = async (): Promise<Buffer | null> => ((await page.evaluate(focusById, example)) ? closeUp(page, example) : null);
  const after = await pictureOf();
  await useStyles(page, "");
  const before = await pictureOf();
  const known = fixed.flatMap((id) => sources.get(id) ?? []);
  const causes = [...new Map(known.map((source) => [`${source.selector}${source.where}`, source])).values()];
  const cause = known.length * 2 > fixed.length ? causes[0] : undefined;
  const isReveal = fixed.every((id) => reasons.get(id)?.way === "reveal");
  const code = rules.join("\n\n");
  return fixOf(fixed.length, affectedBy(result), {
    summary: isReveal ? "Bring the link into view while it has focus." : "Draw a ring around whatever has keyboard focus.",
    code,
    language: "css",
    edits: causes.slice(0, 5).map((source) => ({
      selector: source.selector, before: `${source.selector} { ${source.declaration}; }`, after: `${focusSelector(source.selector)} { ${RING.join("; ")}; }`, around: null, words: null, heard: null,
    })),
    cause: cause === undefined ? "" : `The browser's own outline is removed by "${cause.selector} { ${cause.declaration}; }" in ${cause.where}.`,
    proof: [`Added these styles to the page in a real browser and moved focus to ${fixed.length === 1 ? "the control" : `each of the ${fixed.length} controls`} again: it can be seen now.`],
    images: before === null || after === null || before.equals(after) ? null : await ctx.saveImages(before, after),
  });
}

/** Runs inside the page: puts focus on the last stop before an element, or at the start of the page. */
function focusBefore(id: number): string {
  const tools = window.__a11yforge;
  const el = tools.byId(id);
  const before = tools.tabStops().filter((stop) => el !== null && (stop.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).at(-1);
  if (before !== undefined) {
    (before as HTMLElement).focus();
    return tools.describe(before).label;
  }
  const start = document.createElement("span");
  start.tabIndex = -1;
  document.body.prepend(start);
  start.focus();
  return "the start of the page";
}

async function skipHidden({ ctx, result }: Attempt): Promise<Fix | null> {
  const { page, ids: found } = await freshTab(ctx, affectedElements(result));
  const settle = (): Promise<void> => page.waitForTimeout(150);

  // What is hidden changes as slides move, so the script gets every slide of the strip.
  const groups = new Map<number, { frame: number | null; part: number; ids: number[] }>();
  for (const id of present(found)) {
    await page.evaluate(focusById, id); // Scrolls to it, as far as that is possible.
    const hiding = await page.evaluate(findHiding, id);
    if (hiding === null || hiding.isSeeThrough) continue; // How a faded part comes back cannot be told from here.
    const frame = hiding.frame?.id ?? null;
    const known = groups.get(frame ?? hiding.part);
    if (known === undefined) groups.set(frame ?? hiding.part, { frame, part: hiding.part, ids: [id] });
    else known.ids.push(id);
  }
  const usable: { frame: string | null; parts: string; group: { frame: number | null; part: number; ids: number[] } }[] = [];
  for (const group of groups.values()) {
    const { strip, tag } = await page.evaluate((id) => {
      const { parentElement, localName } = window.__a11yforge.byId(id) ?? document.body;
      return { strip: window.__a11yforge.idOf(parentElement ?? document.body), tag: localName };
    }, group.part);
    const holder = await selectorFor(page, [group.frame === null ? group.part : strip]);
    const frame = group.frame === null ? null : await selectorFor(page, [group.frame]);
    if (holder !== null && (group.frame === null || frame !== null)) usable.push({ parts: group.frame === null ? holder : `${holder} > ${tag}`, frame, group });
  }
  const [first] = usable;
  if (first === undefined) return null;
  const code = skipHiddenScript(usable);
  await page.evaluate(code);
  await settle();

  // Press Tab through every part again. Nothing that is out of sight may get focus.
  let start = "";
  let next = "";
  for (const { group } of usable) {
    const [firstId = 0, lastId = firstId] = [group.ids[0], group.ids.at(-1)];
    const from = await page.evaluate(focusBefore, firstId);
    for (let presses = 0; presses < group.ids.length + 20; presses += 1) {
      await page.keyboard.press("Tab");
      const { stop } = await page.evaluate(readFocus);
      if (next === "") [start, next] = [from, stop?.label ?? "the end of the page"];
      if (stop === null) break;
      const hiding = await page.evaluate(findHiding, stop.id);
      if (hiding !== null && (group.ids.includes(stop.id) || hiding.frame?.id === group.frame)) return null;
      const isPast = await page.evaluate(([last, now]) => {
        const [a, b] = [window.__a11yforge.byId(last ?? 0), window.__a11yforge.byId(now ?? 0)];
        return a !== null && b !== null && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      }, [lastId, stop.id]);
      if (isPast) break;
    }

    // A part that comes into view has to work again.
    await page.evaluate(({ part, frame }) => {
      const tools = window.__a11yforge;
      const el = tools.byId(part) as HTMLElement;
      const strip = frame === null || el.parentElement === tools.byId(frame) ? el : el.parentElement ?? el;
      const box = frame === null ? { x: 0, y: 0 } : tools.byId(frame)?.getBoundingClientRect() ?? { x: 0, y: 0 };
      const now = el.getBoundingClientRect();
      strip.style.translate = `${box.x - now.x}px ${box.y - now.y}px`;
    }, group);
    await settle();
    await page.evaluate(focusBefore, firstId);
    await page.keyboard.press("Tab");
    if ((await page.evaluate(readFocus)).stop?.id !== firstId) return null;
  }

  // The slides may have moved on by now. A link in a slide that happens to be on show is covered all the same.
  const solved = await page.evaluate(({ all, covered }) => {
    const { byId, contains } = window.__a11yforge;
    return all.filter((id) => covered.some(({ part, frame, ids }) => {
      const [el, strip] = [byId(id), byId(part)?.parentElement ?? null];
      return ids.includes(id) || (frame !== null && el !== null && strip !== null && contains(strip, el));
    })).length;
  }, { all: present(found), covered: usable.map(({ group }) => group) });
  return fixOf(solved, affectedBy(result), {
    summary: "Keep the Tab key out of slides and menus while they are out of sight.",
    code,
    proof: [
      `Added this script to the page in a real browser and pressed Tab from ${start} again: it went past ${plural(first.group.ids.length, "control")} that nobody can see, to ${next}.`,
      "Moved a hidden part into view: Tab could reach it again.",
    ],
  });
}

// ----------------------------------------------- focus behind something else

/** Runs inside the page: the part that scrolls when focus goes to this control, and where it is. Null for the page itself. */
function scrollerOf(id: number): { id: number | null; top: number; bottom: number } {
  const tools = window.__a11yforge;
  const parentOf = (node: Element): Element | null => node.parentElement ?? (node.getRootNode() as Partial<ShadowRoot>).host ?? null;
  const ofRoot = getComputedStyle(document.documentElement).overflowY;
  for (let node = parentOf(tools.byId(id) ?? document.body); node !== null && node !== document.documentElement; node = parentOf(node)) {
    // What the body says about scrolling is about the whole page, unless the page has its own say.
    if (node === document.body && ofRoot === "visible") break;
    if (!/auto|scroll/.test(getComputedStyle(node).overflowY) || node.scrollHeight <= node.clientHeight) continue;
    const { top, bottom } = node.getBoundingClientRect();
    return { id: tools.idOf(node), top, bottom };
  }
  return { id: null, top: 0, bottom: window.innerHeight };
}

/** Lets the page scroll further, so that a bar does not lie over the control with focus. */
async function uncover({ ctx, result }: Attempt): Promise<Fix | null> {
  // Boxes about cookies and the like only come up for someone who was never here, and often a moment later.
  const { page, ids } = await freshTab(ctx, affectedElements(result), ctx.arrival === null);
  const covers = result.evidence.map(({ data }) => (data["cover"] as Cover).selector);
  await page.waitForFunction((selectors) => selectors.every((selector) => {
    const el = window.__a11yforge.find(selector);
    return el !== null && window.__a11yforge.isRendered(el);
  }), [...new Set(covers)], { timeout: 4000 }).catch(() => undefined);
  const wanted = result.evidence.flatMap(({ data }, index) => {
    const { room } = data["cover"] as Cover;
    const id = ids[index] ?? null;
    return id === null || room === null ? [] : [{ id, room, isWayBack: data["isWayBack"] === true }];
  });
  if (wanted.length === 0) return null;

  const RING_ROOM = 10;
  const padding = new Map<number | null, Map<string, number>>();
  for (const { id, room } of wanted) {
    const scroller = await page.evaluate(scrollerOf, id);
    const size = Math.ceil(room.edge === "top" ? room.size - scroller.top : room.size - ((page.viewportSize()?.height ?? scroller.bottom) - scroller.bottom)) + RING_ROOM;
    const edges = padding.get(scroller.id) ?? new Map<string, number>();
    padding.set(scroller.id, edges.set(room.edge, Math.max(size, edges.get(room.edge) ?? 0)));
  }
  /** The first and last controls may need more: where the page ends, it cannot scroll any further. */
  const stylesWith = async (atTheEnds: boolean): Promise<string> => {
    const rules: string[] = [];
    for (const [scroller, edges] of padding) {
      const selector = scroller === null ? "html" : await selectorFor(page, [scroller]);
      if (selector === null) continue;
      const [scrolled, own] = ["scroll-padding", "padding"].map((property) => [...edges].map(([edge, size]) => `${property}-${edge}: ${size}px`)) as [string[], string[]];
      rules.push(cssRule([selector], atTheEnds && scroller !== null ? [...scrolled, ...own] : scrolled, false));
      if (atTheEnds && scroller === null) rules.push(cssRule(["body"], own, false));
    }
    return rules.join("\n\n");
  };

  /** One control to show in pictures: the first that is behind something in this tab. */
  let example: number | null = null;
  let picture: Buffer | null = null;
  /** Goes past the controls again, the way the check did, and says which ones are behind something. */
  const goPast = async (isWayBack: boolean): Promise<{ passed: Set<number>; behind: Set<number> }> => {
    const left = new Set(wanted.filter((one) => one.isWayBack === isWayBack).map(({ id }) => id));
    const [passed, behind] = [new Set<number>(), new Set<number>()];
    // A box that takes the focus while it opens cuts the first try short.
    for (let tries = 0; tries < 2 && left.size > 0; tries += 1) {
      if (isWayBack) await page.evaluate(() => (window.__a11yforge.tabStops().at(-1) as HTMLElement | undefined)?.focus());
      else await startAtTop(page);
      for (let presses = 0; presses < ctx.maxTabSteps && left.size > 0 && !ctx.outOfTime(); presses += 1) {
        await page.keyboard.press(isWayBack ? "Shift+Tab" : "Tab");
        await page.waitForTimeout(20);
        const { stop } = await page.evaluate(readFocus);
        if (stop === null) break;
        passed.add(stop.id);
        if ((await page.evaluate(findCover, stop.id)) !== null) behind.add(stop.id);
        if (left.delete(stop.id) && behind.has(stop.id)) example ??= stop.id;
        if (stop.id === example && stop.box !== null) picture = await photographAround(page, stop.box);
      }
    }
    return { passed, behind };
  };
  const goBothWays = async (): Promise<{ down: Awaited<ReturnType<typeof goPast>>; back: Awaited<ReturnType<typeof goPast>> }> => ({ down: await goPast(false), back: await goPast(true) });
  const before = await goBothWays();
  const pictureBefore = picture as Buffer | null;
  const tryStyles = async (code: string): Promise<{ code: string; fixed: typeof wanted; picture: Buffer | null }> => {
    picture = null;
    await useStyles(page, code);
    const after = await goBothWays();
    const isWorse = (["down", "back"] as const).some((way) => [...after[way].behind].some((id) => before[way].passed.has(id) && !before[way].behind.has(id)));
    const fixed = wanted.filter(({ id, isWayBack }) => {
      const way = isWayBack ? "back" : "down";
      return !isWorse && before[way].behind.has(id) && after[way].passed.has(id) && !after[way].behind.has(id);
    });
    return { code, fixed, picture: fixed.some(({ id }) => id === example) ? picture : null };
  };
  const simple = await tryStyles(await stylesWith(false));
  const thorough = simple.fixed.length === wanted.length ? simple : await tryStyles(await stylesWith(true));
  const { code, fixed, picture: pictureAfter } = thorough.fixed.length > simple.fixed.length ? thorough : simple;
  if (fixed.length === 0) return null;

  const keys = [...(fixed.some(({ isWayBack }) => !isWayBack) ? ["Tab"] : []), ...(fixed.some(({ isWayBack }) => isWayBack) ? ["Shift+Tab"] : [])];
  return fixOf(fixed.length, affectedBy(result), {
    summary: "Keep room for what stays in place when the page scrolls to a control.",
    code,
    language: "css",
    proof: [`Added these styles to the page in a real browser and pressed ${keys.join(" and ")} to get to ${fixed.length === 1 ? "the control" : `the ${fixed.length} controls`} again: nothing lay over ${fixed.length === 1 ? "it" : "them"} this time.`],
    images: pictureBefore === null || pictureAfter === null || pictureBefore.equals(pictureAfter) ? null : await ctx.saveImages(pictureBefore, pictureAfter),
  });
}

const RECIPES: Record<string, (attempt: Attempt) => Promise<Fix | null>> = {
  "dialog-focus-escape": holdFocus,
  "dialog-focus-lost": holdFocus,
  "dialog-missing-name": nameDialog,
  "tab-missing-name": nameTabs,
  "tabs-not-reachable": moveBetweenTabs,
  "mouse-only-control": pressWithKeys,
  "expanded-state-wrong": announceState,
  "unreachable-control": makeReachable,
  "keyboard-trap": untrap,
  "focus-not-visible": showFocus,
  "focus-out-of-sight": skipHidden,
  "focus-covered": uncover,
};

/** Tries a fix for each problem. `unfinished` lists the kinds whose attempt broke off. */
export async function fixBehavior(ctx: BehaviorFixContext, failed: ProbeResult[]): Promise<{ fixes: Map<ProbeResult, Fix>; unfinished: string[] }> {
  const fixes = new Map<ProbeResult, Fix>();
  const unfinished: string[] = [];
  for (const result of failed) {
    const recipe = RECIPES[kindOf(result)];
    ctx.checkCancelled();
    if (recipe === undefined || ctx.outOfTime()) continue;
    try {
      const fix = await recipe({ ctx, result, failed });
      if (fix === null) continue;
      fixes.set(result, fix);
      announce(ctx, fix);
    } catch (error) {
      unfinished.push(`${kindOf(result)}: ${error instanceof Error ? error.message.split("\n")[0] : "unknown"}`);
    }
  }
  return { fixes, unfinished };
}
