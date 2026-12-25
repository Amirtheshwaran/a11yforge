import type { Page } from "playwright";
import { wordsForRule, type Fix, type FixEdit } from "@a11yforge/shared";
import { announcementsOf, withAnnouncement } from "./announced.js";
import { contrastRatio, nearestPassingColor } from "./color.js";
import { installFixTools, type FailingNode, type Proposal } from "./in-page.js";
import { guessLanguage } from "./language.js";
import { StyleReader, type StyleSource } from "./style-source.js";
import type { MeasuredBox } from "../page-tools.js";
import type { ProbeContext } from "../probes/types.js";

/**
 * Fixes for what the automated rules report.
 *
 * All fixes for a page are made in the open page, and every rule runs again. A
 * change that does not help, or that causes a new problem, is taken back and
 * the rules run once more. Only what passes in the end is reported.
 */

export interface FixContext {
  page: Page;
  /** Fixes only what is in this open dialog. The rest of the page must still not get worse. */
  within?: number;
  /** How many elements the check found, by rule. The page may have changed since then. */
  found: ReadonlyMap<string, number>;
  say: ProbeContext["say"];
  /** Saves a before and after picture, and returns their names. */
  saveImages: (before: Buffer, after: Buffer) => Promise<Fix["images"]>;
  checkCancelled: () => void;
  outOfTime: () => boolean;
}

const keyOf = (node: { rule: string; id: number }): string => `${node.rule}:${node.id}`;
/** Rules about the page as a whole, where one element's change shows up on another. */
const isAboutPage = (rule: string): boolean => /^landmark|^region$|^heading|has-heading/.test(rule);

interface StyleChange {
  rule: string;
  ids: number[];
  selector: string;
  /** What it was, for example "color: var(--muted)". */
  was: string;
  /** False when `source` is a wider rule that this one only adds to. */
  replaces: boolean;
  declaration: string;
  important: boolean;
  source: StyleSource | null;
  /** Limited to the failing elements, instead of changing the page's own rule. */
  narrow: boolean;
}

function cssOf(change: StyleChange): string {
  const media = change.source?.media ?? "";
  const rule = `${change.selector} {\n  ${change.declaration}${change.important ? " !important" : ""};\n}`;
  return media === "" || change.narrow ? rule : `@media ${media} {\n${rule.replace(/^/gm, "  ")}\n}`;
}

interface Contrast { fgColor: string; bgColor: string; contrastRatio: number; expectedContrastRatio: string }

function contrastOf(node: FailingNode): Contrast | null {
  const data = node.data.find((entry): entry is Contrast => typeof (entry as Contrast | null)?.fgColor === "string" && typeof (entry as Contrast).bgColor === "string");
  return data === undefined || !/^#[0-9a-f]{6}$/i.test(data.fgColor) || !/^#[0-9a-f]{6}$/i.test(data.bgColor) ? null : data;
}

const failingNow = (page: Page): Promise<FailingNode[]> => page.evaluate(() => window.__a11yforgeFixes.failing());
const selectorFor = (page: Page, ids: number[]): Promise<string | null> => page.evaluate((list) => window.__a11yforgeFixes.selectorFor(list), ids);

/** Runs inside the page: replaces the styles that the fixes add. */
function setFixStyles(css: string): void {
  const holder = window as unknown as { __a11yforgeStyles?: CSSStyleSheet };
  if (holder.__a11yforgeStyles === undefined) {
    holder.__a11yforgeStyles = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, holder.__a11yforgeStyles];
  }
  holder.__a11yforgeStyles.replaceSync(css);
}

const neededFor = (members: Contrast[]): number => Math.max(...members.map((contrast) => parseFloat(contrast.expectedContrastRatio) || 4.5));
const backgroundsOf = (members: Contrast[]): string[] => [...new Set(members.map((contrast) => contrast.bgColor))];

/** New colors, each where the old one is written: in a style rule, or on an element itself. */
async function proposeColors(page: Page, reader: StyleReader | null, nodes: FailingNode[]): Promise<{ styles: StyleChange[]; attributes: Proposal[] }> {
  const measured = nodes.flatMap((node) => {
    const contrast = contrastOf(node);
    return contrast === null ? [] : [{ id: node.id, contrast }];
  });
  const kinds = await page.evaluate((ids) => ids.map((id) => {
    const el = window.__a11yforge.byId(id);
    const parent = el?.parentElement ?? null;
    return {
      kind: `${el?.localName}.${el?.getAttribute("class")} in ${parent?.localName}.${parent?.getAttribute("class")}`,
      own: window.__a11yforgeFixes.ownColorOf(id),
    };
  }), measured.map(({ id }) => id));
  // Elements of one kind get their color from one rule, so ask once per kind.
  const sources = new Map<string, StyleSource | null>();
  const groups = new Map<string, { source: StyleSource | null; own: (typeof kinds)[number]["own"]; members: typeof measured }>();
  for (const [index, entry] of measured.entries()) {
    const { kind: name = "", own = null } = kinds[index] ?? {};
    const kind = `${name} ${entry.contrast.fgColor} ${own?.level}`;
    if (!sources.has(kind)) sources.set(kind, sources.size >= 40 || reader === null ? null : await reader.find(entry.id, ["color"], { inherit: true }).catch(() => null));
    const source = sources.get(kind) ?? null;
    // Whatever is written closest to the text decides its color.
    const isOwn = own !== null && (source === null || own.level < source.level);
    const group = isOwn ? `own ${own.id}` : source === null ? kind : `${source.selector} ${source.media}`;
    const known = groups.get(group);
    if (known === undefined) groups.set(group, { source: isOwn ? null : source, own: isOwn ? own : null, members: [entry] });
    else known.members.push(entry);
  }
  const styles: StyleChange[] = [];
  const attributes: Proposal[] = [];
  for (const { source, own, members } of groups.values()) {
    const ids = members.map(({ id }) => id);
    const [first] = members;
    if (first === undefined) continue;
    const contrasts = members.map(({ contrast }) => contrast);
    const color = nearestPassingColor(first.contrast.fgColor.toLowerCase(), backgroundsOf(contrasts), neededFor(contrasts));
    if (own !== null) {
      const change = await page.evaluate((input) => window.__a11yforgeFixes.recolor(input.id, input.attribute, input.color), { ...own, color });
      attributes.push({ rule: "color-contrast", id: first.id, changes: [change], words: null, color });
      continue;
    }
    const selector = source?.selector ?? await selectorFor(page, ids);
    if (selector === null) continue;
    styles.push({
      rule: "color-contrast", ids, selector, was: source?.declaration ?? `color: ${first.contrast.fgColor}`, declaration: `color: ${color}`,
      important: source?.important ?? true, source, narrow: source === null, replaces: source !== null,
    });
  }
  return { styles, attributes };
}

/** Tries again for elements a color change did not help, using what was measured this time. */
async function retryColors(page: Page, change: StyleChange, stuck: FailingNode[]): Promise<StyleChange[]> {
  const ids = stuck.map((node) => node.id);
  const rest = { ...change, ids: change.ids.filter((id) => !ids.includes(id)) };
  const kept = rest.ids.length > 0 ? [rest] : [];
  const measured = stuck.flatMap((node) => contrastOf(node) ?? []);
  const [first] = measured;
  const selector = await selectorFor(page, ids);
  if (selector === null || first === undefined || change.narrow) return kept;
  const color = change.declaration.replace("color: ", "");
  const needed = neededFor(measured);
  // When the new color arrived but looks weaker, transparency is involved: aim higher.
  const arrived = first.fgColor.toLowerCase() !== change.was.replace("color: ", "").toLowerCase() && contrastRatio(first.fgColor, first.bgColor) !== contrastRatio(color, first.bgColor);
  const target = arrived ? Math.min(15, (needed * needed) / Math.max(1, first.contrastRatio) * 1.1) : needed;
  return [...kept, {
    ...change, ids, selector, narrow: true, important: true, replaces: false,
    declaration: `color: ${nearestPassingColor(color, backgroundsOf(measured), target)}`,
  }];
}

const look = async (page: Page): Promise<Buffer> => {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  return page.screenshot({ fullPage: height <= 10_000, animations: "disabled", caret: "hide", scale: "css", timeout: 8000 });
};

/** A close-up of one element with some of its surroundings. Null when it cannot be seen. */
export async function closeUp(page: Page, id: number): Promise<Buffer | null> {
  const box = await page.evaluate((elementId) => {
    const tools = window.__a11yforge;
    const el = tools.byId(elementId);
    if (el === null) return null;
    tools.bringIntoView(el);
    return tools.boxOf(el);
  }, id);
  const picture = box === null ? null : await photographAround(page, box);
  await page.evaluate(() => window.__a11yforge.scrollBack());
  return picture;
}

export async function photographAround(page: Page, box: MeasuredBox): Promise<Buffer | null> {
  const width = Math.min(box.viewportWidth, Math.max(box.width + 80, 420));
  const height = Math.min(box.viewportHeight, Math.max(box.height + 60, 130), 360);
  const x = Math.max(0, Math.min(box.x - (width - Math.min(box.width, width)) / 2, box.viewportWidth - width));
  const y = Math.max(0, Math.min(box.y - (height - Math.min(box.height, height)) / 2, box.viewportHeight - height));
  return page.screenshot({ clip: { x, y, width, height }, animations: "disabled", caret: "hide", timeout: 5000 }).catch(() => null);
}

/** Tells the visitor that a fix worked. */
export function announce(ctx: Pick<ProbeContext, "say">, fix: Fix): void {
  if (fix.edits.length > 0 || fix.code !== "") ctx.say(`${fix.status === "proven" ? "Works" : "Helps"}: ${fix.summary}`, fix.images?.after);
}

const MAX_EDITS = 25;
const MAX_ROUNDS = 4;

/** Tries a fix for everything that fails the automated rules, and returns the ones that work, by rule id. */
export async function fixRules(ctx: FixContext): Promise<Map<string, Fix>> {
  const { page } = ctx;
  await page.evaluate(installFixTools);
  const everything = await failingNow(page);
  const inside = new Set(await page.evaluate(({ within, ids }) => {
    const tools = window.__a11yforge;
    const dialog = within === null ? null : tools.byId(within);
    return ids.filter((id) => {
      const el = tools.byId(id);
      return dialog === null || (el !== null && tools.contains(dialog, el));
    });
  }, { within: ctx.within ?? null, ids: everything.map(({ id }) => id) }));
  const baseline = everything.filter(({ id }) => inside.has(id));
  const fixes = new Map<string, Fix>();
  if (baseline.length === 0) return fixes;
  const known = new Set(everything.map(keyOf));
  const nodesOf = (rule: string): FailingNode[] => baseline.filter((node) => node.rule === rule);

  const { declared, text } = await page.evaluate(() => ({
    declared: document.querySelector('meta[property="og:locale"]')?.getAttribute("content") ?? document.querySelector('meta[http-equiv="content-language" i]')?.getAttribute("content") ?? "",
    text: document.body.innerText.slice(0, 20_000),
  }));
  const language = /^[a-z]{2,3}(?=[-_]|$)/i.exec(declared)?.[0].toLowerCase() ?? guessLanguage(text);
  const silent: Proposal[] = await page.evaluate(({ nodes, lang }) => window.__a11yforgeFixes.propose(nodes, lang), { nodes: baseline, lang: language });

  const links = nodesOf("link-in-text-block").map((node) => node.id);
  const colored = nodesOf("color-contrast");
  const reader = colored.length + links.length === 0 ? null : await StyleReader.open(page).catch(() => null);
  let styles: StyleChange[];
  let visible: Proposal[];
  try {
    ({ styles, attributes: visible } = await proposeColors(page, reader, colored));
    const [link] = links;
    if (link !== undefined) {
      const selector = await page.evaluate((ids) => window.__a11yforgeFixes.looseSelectorFor(ids), links);
      const source = await reader?.find(link, ["text-decoration", "text-decoration-line"]).catch(() => null) ?? null;
      styles.push({
        rule: "link-in-text-block", ids: links, selector, was: source?.declaration ?? "", declaration: "text-decoration: underline",
        important: source?.important === true, source, narrow: true, replaces: false,
      });
    }
  } finally {
    await reader?.close();
  }
  let proposals = [...silent, ...visible];
  if (proposals.length === 0 && styles.length === 0) return fixes;

  // Names and labels must not change how the page looks. A page that moves by
  // itself cannot be compared, so nothing is claimed about it.
  const first = await look(page).catch(() => null);
  await page.waitForTimeout(150);
  const second = first === null ? null : await look(page).catch(() => null);
  const named = [...new Set(silent.filter(({ words }) => words !== null).map(({ rule }) => rule))]
    .flatMap((rule) => silent.filter((proposal) => proposal.rule === rule).slice(0, MAX_EDITS).map(({ id }) => id));
  const heardBefore = await announcementsOf(page, named);
  const makeChanges = (list: Proposal[]): Promise<void> => page.evaluate((all) => {
    for (const proposal of all) window.__a11yforgeFixes.apply(proposal);
  }, list);
  await makeChanges(silent);
  const looksTheSame = first !== null && second !== null && first.equals(second) && first.equals((await look(page).catch(() => null)) ?? Buffer.alloc(0));

  const closeUps = new Map<string, { id: number; before: Buffer }>();
  for (const rule of new Set([...styles, ...visible].map((change) => change.rule))) {
    const biggest = styles.filter((style) => style.rule === rule).sort((a, b) => b.ids.length - a.ids.length)[0];
    // The first one that can be seen. Others may be in a closed menu, or on a slide that is not on show.
    for (const id of (biggest?.ids ?? visible.filter((proposal) => proposal.rule === rule).map((proposal) => proposal.id)).slice(0, 5)) {
      const picture = await closeUp(page, id);
      if (picture === null) continue;
      closeUps.set(rule, { id, before: picture });
      break;
    }
  }
  const drawStyles = (): Promise<void> => page.evaluate(setFixStyles, styles.map(cssOf).join("\n"));
  const takeBack = (list: Proposal[]): Promise<void> => page.evaluate((all) => {
    for (const proposal of all) window.__a11yforgeFixes.revert(proposal);
  }, list);
  await makeChanges(visible);
  await drawStyles();

  let now = await failingNow(page);
  let settled = false;
  // Without enough time to see whether they work, there are no fixes to speak of.
  for (let round = 0; round < MAX_ROUNDS && !ctx.outOfTime(); round += 1) {
    ctx.checkCancelled();
    const applied = styles; // These were on the page when the rules ran.
    const failing = new Map(now.map((node) => [keyOf(node), node]));
    const useless = new Set(proposals.filter((proposal) => failing.has(keyOf(proposal))));
    let stylesChanged = false;
    const next: StyleChange[] = [];
    for (const style of styles) {
      const stuck = style.ids.flatMap((id) => failing.get(`${style.rule}:${id}`) ?? []);
      if (stuck.length === 0) next.push(style);
      else {
        stylesChanged = true;
        if (style.rule === "color-contrast") next.push(...(await retryColors(page, style, stuck)));
      }
    }
    styles = next;
    // A color on the element that a stronger rule overrules: write a rule of its own.
    for (const proposal of useless) {
      const node = failing.get(keyOf(proposal));
      if (proposal.rule !== "color-contrast" || node === undefined) continue;
      stylesChanged = true;
      styles.push(...(await retryColors(page, { rule: "color-contrast", ids: [], selector: "", was: "", declaration: `color: ${contrastOf(node)?.fgColor}`, important: true, source: null, narrow: false, replaces: false }, [node])));
    }

    const unexplained: FailingNode[] = [];
    const surprises = now.filter((entry) => !known.has(keyOf(entry)));
    const touching = await page.evaluate(({ ids, selectors }) => ids.map((id) => {
      const el = window.__a11yforge.byId(id);
      return selectors.filter((selector) => el?.closest(selector) != null);
    }), { ids: surprises.map(({ id }) => id), selectors: applied.map(({ selector }) => selector) });
    const guilty = new Set<string>();
    for (const [index, node] of surprises.entries()) {
      const causes = isAboutPage(node.rule) ? [] : touching[index] ?? [];
      if (causes.length > 0) {
        for (const selector of causes) guilty.add(selector);
        continue;
      }
      const candidates = proposals.filter((proposal) => !useless.has(proposal) && (!isAboutPage(node.rule) || isAboutPage(proposal.rule)));
      const near = isAboutPage(node.rule) ? null : new Set(await page.evaluate(({ id, ids }) => window.__a11yforgeFixes.nearest(id, ids), { id: node.id, ids: candidates.flatMap(({ changes }) => changes.map(({ id }) => id)) }));
      const suspects = candidates.filter((proposal) => near === null || proposal.changes.some(({ id }) => near.has(id)));
      for (const suspect of suspects) useless.add(suspect);
      if (suspects.length === 0) unexplained.push(node);
    }
    if (guilty.size > 0) {
      // The rule is used in places where the old color was fine: change it only where it was not.
      stylesChanged = true;
      styles = (await Promise.all(styles.map(async (style): Promise<StyleChange[]> => {
        if (!guilty.has(style.selector)) return [style];
        const selector = style.narrow ? null : await selectorFor(page, style.ids);
        return selector === null ? [] : [{ ...style, selector, narrow: true, important: true, replaces: false }];
      }))).flat();
    }
    if (unexplained.length > 0) {
      // Nothing we changed is near it. See whether it is also there without our changes.
      await takeBack(proposals);
      await page.evaluate(setFixStyles, "");
      const without = new Set((await failingNow(page)).map(keyOf));
      for (const node of unexplained) {
        if (without.has(keyOf(node))) known.add(keyOf(node)); // The page changed by itself.
        else for (const proposal of proposals) useless.add(proposal);
      }
      await makeChanges(proposals);
      await drawStyles();
    }

    if (useless.size === 0 && !stylesChanged && now.every((node) => known.has(keyOf(node)))) {
      settled = true;
      break;
    }
    await takeBack([...useless]);
    proposals = proposals.filter((proposal) => !useless.has(proposal));
    await makeChanges(proposals); // Two changes can share an attribute.
    await drawStyles();
    now = await failingNow(page);
  }
  if (!settled) return fixes;

  const heardAfter = await announcementsOf(page, named);
  const left = new Set(now.map(keyOf));
  // An element that left the page by itself was not fixed.
  const present = new Set(await page.evaluate((ids) => ids.filter((id) => window.__a11yforge.byId(id) !== null), baseline.map((node) => node.id)));
  for (const rule of new Set(baseline.map((node) => node.rule))) {
    const own = proposals.filter((proposal) => proposal.rule === rule);
    const ownStyles = styles.filter((style) => style.rule === rule);
    const all = nodesOf(rule);
    const passing = all.filter((node) => present.has(node.id) && !left.has(keyOf(node))).length;
    if (passing === 0) continue;
    // Only what the check found counts. Nothing is known about elements that are gone by now.
    const total = ctx.found.get(rule) ?? all.length;
    const fixed = Math.max(1, Math.min(total, all.length) - (all.length - passing));
    const again = `ran the same check again: ${passing < all.length ? `${passing} of ${all.length} elements pass now` : passing === 1 ? "it passes now" : `all ${passing} elements pass now`}.`
      + (all.length === total ? "" : ` When the problem was found, there ${total === 1 ? "was" : "were"} ${total}.`);
    if (own.length === 0 && ownStyles.length === 0) {
      fixes.set(rule, {
        status: fixed === total ? "proven" : "partial", summary: fixed === total ? "Nothing more to do here: the other fixes for this page solve this too." : "The other fixes for this page solve part of this. The rest needs a person.",
        edits: [], code: "", language: "css", cause: "", fixed, total, images: null,
        proof: [`Made the other changes on the page in a real browser and ${again}`],
      });
      continue;
    }
    const shown = await page.evaluate((list) => list.map((proposal) => ({ id: proposal.id, edits: window.__a11yforgeFixes.show(proposal) })), own.slice(0, MAX_EDITS));
    const edits: FixEdit[] = [
      ...new Map(shown.flatMap(({ id, edits: changed }) => withAnnouncement(changed, heardBefore.get(id), heardAfter.get(id))).map((edit) => [`${edit.selector} ${edit.after}`, edit])).values(),
      ...ownStyles.map((style) => ({
        selector: style.selector, before: style.replaces ? `${style.selector} { ${style.was}; }` : "", after: `${style.selector} { ${style.declaration}; }`, around: null, words: null, heard: null,
      })),
    ].slice(0, MAX_EDITS);
    const source = ownStyles.find((style) => style.source !== null)?.source ?? null;
    fixes.set(rule, {
      status: fixed === total ? "proven" : "partial",
      summary: rule === "color-contrast" ? colorSummary(ownStyles, own, all) : wordsForRule(rule, total)?.advice ?? "Change the code as shown.",
      edits,
      code: ownStyles.map(cssOf).join("\n\n"),
      language: "css",
      cause: source === null ? "" : rule === "color-contrast"
        ? `The color comes from "${source.selector} { ${source.declaration}; }" in ${source.where}.`
        : `The underline is removed by "${source.selector} { ${source.declaration}; }" in ${source.where}.`,
      fixed,
      total,
      proof: [
        `Made this change ${ctx.within === undefined ? "on the page in a real browser" : "in a real browser with the dialog open"} and ${again}`,
        "Every other automated check gave the same result or a better one.",
        ...(looksTheSame && ownStyles.length === 0 && !own.some((proposal) => visible.includes(proposal)) ? ["The page looks exactly the same before and after, pixel for pixel."] : []),
      ],
      images: null,
    });
  }
  // Each picture shows one fix, not everything that changed on the page.
  for (const [rule, { id, before }] of closeUps) {
    const fix = fixes.get(rule);
    if (fix === undefined) continue;
    await page.evaluate(setFixStyles, fix.code);
    const after = await closeUp(page, id);
    if (after !== null && !after.equals(before)) fix.images = await ctx.saveImages(before, after);
  }
  for (const fix of fixes.values()) announce(ctx, fix);
  return fixes;
}

function colorSummary(styles: StyleChange[], attributes: Proposal[], nodes: FailingNode[]): string {
  const was = new Map(nodes.map((node) => [node.id, contrastOf(node)?.fgColor ?? ""]));
  const hex = (text: string): string => /#[0-9a-f]{6}/i.exec(text)?.[0] ?? "";
  const pairs = [
    ...styles.map(({ ids, declaration }) => [was.get(ids[0] ?? -1) ?? "", hex(declaration)] as const),
    ...attributes.map(({ id, color }) => [was.get(id) ?? "", color ?? ""] as const),
  ].filter(([from, to]) => from !== "" && to !== "");
  const directions = new Set(pairs.map(([from, to]) => (contrastRatio(to, "#ffffff") > contrastRatio(from, "#ffffff") ? "darker" : "lighter")));
  return directions.size === 1 ? `Use a slightly ${[...directions][0]} text color.` : "Use a text color that stands out more from its background.";
}
