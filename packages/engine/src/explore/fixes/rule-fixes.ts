import type { Page } from "playwright";
import type { Fix, FixEdit } from "@a11yforge/shared";
import { contrastRatio, nearestPassingColor } from "./color.js";
import { installFixTools, type FailingNode, type Proposal } from "./in-page.js";
import { guessLanguage } from "./language.js";
import { StyleReader, type StyleSource } from "./style-source.js";

/**
 * Fixes for what the automated rules report.
 *
 * All fixes for a page are made in the open page, and every rule runs again. A
 * change that does not help, or that causes a new problem, is taken back and
 * the rules run once more. Only what passes in the end is reported.
 */

export interface FixContext {
  page: Page;
  /** Saves a before and after picture, and returns their names. */
  saveImages: (before: Buffer, after: Buffer) => Promise<Fix["images"]>;
  checkCancelled: () => void;
  outOfTime: () => boolean;
}

export interface RuleFixes {
  /** By rule id. */
  fixes: Map<string, Fix>;
  /** How many elements failed any rule, without and with the fixes. */
  before: number;
  after: number;
}

const SUMMARIES: Record<string, string> = {
  "image-alt": "Describe each picture in its alt text.",
  "input-image-alt": "Describe the picture button in its alt text.",
  "area-alt": "Give each clickable part of the picture an alt text.",
  "image-redundant-alt": "Leave the alt text empty, because the words next to the picture already say it.",
  "button-name": "Give the button a name that a screen reader can say.",
  "link-name": "Give the link a name that says where it goes.",
  label: "Connect each field to its label.",
  "select-name": "Connect each drop-down to its label.",
  "aria-input-field-name": "Connect each field to its label.",
  "aria-dialog-name": "Name the dialog after its own heading.",
  "html-has-lang": "Say which language the page is written in.",
  "html-lang-valid": "Use a language code that exists.",
  "document-title": "Give the page a title.",
  "frame-title": "Give the embedded page a title.",
  "meta-viewport": "Let people zoom in.",
  "meta-viewport-large": "Let people zoom in as far as they need.",
  tabindex: "Let Tab follow the order of the page.",
  "scrollable-region-focusable": "Let Tab reach the area that scrolls, so arrow keys can scroll it.",
  "aria-hidden-focus": "Keep Tab out of content that is hidden from screen readers.",
  "link-in-text-block": "Underline links inside text, so color is not the only sign.",
  "label-content-name-mismatch": "Start the name with the words people see.",
  "autocomplete-valid": "Use an autofill value that browsers understand.",
  "landmark-one-main": "Mark the main content, so people can jump straight to it.",
  "page-has-heading-one": "Make the page's main title a level 1 heading.",
  "heading-order": "Use the next heading level, without skipping one.",
};
const summaryFor = (rule: string): string => SUMMARIES[rule]
  ?? (/^aria-|role/.test(rule) ? "Remove the ARIA code that does not apply here." : /-name$|-alt$/.test(rule) ? "Give it a name that a screen reader can say." : "Change the code as shown.");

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

/** A close-up of one element with some of its surroundings. */
export async function closeUp(page: Page, id: number): Promise<Buffer | null> {
  const box = await page.evaluate((elementId) => {
    const tools = window.__a11yforge;
    const el = tools.byId(elementId);
    el?.scrollIntoView({ block: "center", behavior: "instant" });
    return el === null ? null : tools.boxOf(el);
  }, id);
  if (box === null) return null;
  const width = Math.min(box.viewportWidth, Math.max(box.width + 80, 420));
  const height = Math.min(box.viewportHeight, Math.max(box.height + 60, 130), 360);
  const x = Math.max(0, Math.min(box.x - (width - Math.min(box.width, width)) / 2, box.viewportWidth - width));
  const y = Math.max(0, Math.min(box.y - (height - Math.min(box.height, height)) / 2, box.viewportHeight - height));
  return page.screenshot({ clip: { x, y, width, height }, animations: "disabled", caret: "hide", timeout: 5000 }).catch(() => null);
}

const MAX_EDITS = 25;
const MAX_ROUNDS = 4;

export async function fixRules(ctx: FixContext): Promise<RuleFixes> {
  const { page } = ctx;
  await page.evaluate(installFixTools);
  const baseline = await failingNow(page);
  const nothing = { fixes: new Map<string, Fix>(), before: baseline.length, after: baseline.length };
  if (baseline.length === 0) return nothing;
  const known = new Set(baseline.map(keyOf));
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
  if (proposals.length === 0 && styles.length === 0) return nothing;

  // Names and labels must not change how the page looks. A page that moves by
  // itself cannot be compared, so nothing is claimed about it.
  const first = await look(page).catch(() => null);
  await page.waitForTimeout(150);
  const second = first === null ? null : await look(page).catch(() => null);
  const makeChanges = (list: Proposal[]): Promise<void> => page.evaluate((all) => {
    for (const proposal of all) window.__a11yforgeFixes.apply(proposal);
  }, list);
  await makeChanges(silent);
  const looksTheSame = first !== null && second !== null && first.equals(second) && first.equals((await look(page).catch(() => null)) ?? Buffer.alloc(0));

  const closeUps = new Map<string, { id: number; before: Buffer }>();
  for (const rule of new Set([...styles, ...visible].map((change) => change.rule))) {
    const biggest = styles.filter((style) => style.rule === rule).sort((a, b) => b.ids.length - a.ids.length)[0];
    const id = biggest?.ids[0] ?? visible.find((proposal) => proposal.rule === rule)?.id;
    const picture = id === undefined ? null : await closeUp(page, id);
    if (id !== undefined && picture !== null) closeUps.set(rule, { id, before: picture });
  }
  const drawStyles = (): Promise<void> => page.evaluate(setFixStyles, styles.map(cssOf).join("\n"));
  const takeBack = (list: Proposal[]): Promise<void> => page.evaluate((all) => {
    for (const proposal of all) window.__a11yforgeFixes.revert(proposal);
  }, list);
  await makeChanges(visible);
  await drawStyles();

  let now = await failingNow(page);
  let settled = false;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    ctx.checkCancelled();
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
    for (const node of now.filter((entry) => !known.has(keyOf(entry)))) {
      const matching = await page.evaluate(({ id, selectors }) => {
        const el = window.__a11yforge.byId(id);
        return selectors.map((selector) => el?.closest(selector) != null);
      }, { id: node.id, selectors: styles.map((style) => style.selector) });
      const guilty = styles.filter((_, index) => matching[index]);
      if (guilty.length > 0 && !isAboutPage(node.rule)) {
        stylesChanged = true;
        const narrowed = await Promise.all(guilty.map(async (style): Promise<StyleChange[]> => {
          const selector = style.narrow ? null : await selectorFor(page, style.ids);
          return selector === null ? [] : [{ ...style, selector, narrow: true, important: true, replaces: false }];
        }));
        styles = [...styles.filter((style) => !guilty.includes(style)), ...narrowed.flat()];
        continue;
      }
      const candidates = proposals.filter((proposal) => !useless.has(proposal) && (!isAboutPage(node.rule) || isAboutPage(proposal.rule)));
      const near = isAboutPage(node.rule) ? null : new Set(await page.evaluate(({ id, ids }) => window.__a11yforgeFixes.nearest(id, ids), { id: node.id, ids: candidates.flatMap(({ changes }) => changes.map(({ id }) => id)) }));
      const suspects = candidates.filter((proposal) => near === null || proposal.changes.some(({ id }) => near.has(id)));
      for (const suspect of suspects) useless.add(suspect);
      if (suspects.length === 0) unexplained.push(node);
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
  if (!settled) return nothing;

  const left = new Set(now.map(keyOf));
  // An element that left the page by itself was not fixed.
  const present = new Set(await page.evaluate((ids) => ids.filter((id) => window.__a11yforge.byId(id) !== null), baseline.map((node) => node.id)));
  const fixes = new Map<string, Fix>();
  for (const rule of new Set(baseline.map((node) => node.rule))) {
    const own = proposals.filter((proposal) => proposal.rule === rule);
    const ownStyles = styles.filter((style) => style.rule === rule);
    const all = nodesOf(rule);
    const total = all.length;
    const fixed = all.filter((node) => present.has(node.id) && !left.has(keyOf(node))).length;
    if (fixed === 0) continue;
    const again = `ran the same check again: ${fixed === total ? (total === 1 ? "it passes now" : `all ${total} elements pass now`) : `${fixed} of ${total} elements pass now`}.`;
    if (own.length === 0 && ownStyles.length === 0) {
      fixes.set(rule, {
        status: fixed === total ? "proven" : "partial", summary: fixed === total ? "Nothing more to do here: the other fixes for this page solve this too." : "The other fixes for this page solve part of this. The rest needs a person.",
        edits: [], code: "", language: "css", cause: "", fixed, total, images: null,
        proof: [`Made the other changes on the page in a real browser and ${again}`],
      });
      continue;
    }
    const shown = await page.evaluate((list) => list.flatMap((proposal) => window.__a11yforgeFixes.show(proposal)), own.slice(0, MAX_EDITS));
    const edits: FixEdit[] = [
      ...new Map(shown.map((edit) => [`${edit.selector} ${edit.after}`, edit])).values(),
      ...ownStyles.map((style) => ({
        selector: style.selector, before: style.replaces ? `${style.selector} { ${style.was}; }` : "", after: `${style.selector} { ${style.declaration}; }`, words: null,
      })),
    ].slice(0, MAX_EDITS);
    const source = ownStyles.find((style) => style.source !== null)?.source ?? null;
    fixes.set(rule, {
      status: fixed === total ? "proven" : "partial",
      summary: rule === "color-contrast" ? colorSummary(ownStyles, own, all) : summaryFor(rule),
      edits,
      code: ownStyles.map(cssOf).join("\n\n"),
      language: "css",
      cause: source === null ? "" : rule === "color-contrast"
        ? `The color comes from "${source.selector} { ${source.declaration}; }" in ${source.where}.`
        : `The underline is removed by "${source.selector} { ${source.declaration}; }" in ${source.where}.`,
      fixed,
      total,
      proof: [
        `Made this change on the page in a real browser and ${again}`,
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
  return { fixes, before: baseline.length, after: baseline.filter((node) => left.has(keyOf(node))).length };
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
