import type { FixEdit, SourcePlace, SourceProblem, Surroundings } from "@a11yforge/shared";
import { isAside, isSourceFile, MARKUP, STYLES } from "./files.js";
import { changeBetween, changeTag, elementsIn, FROM_CODE, FROM_COMPONENT, isComponent, tagsIn, type Attribute, type SourceElement, type Tag, type TagChange } from "./markup.js";
import { unifiedDiff, type Replacement } from "./patch.js";
import { isSameRule, isSpecific, ownClassName, rulesIn, sameValue, type StyleRule } from "./styles.js";

/**
 * Finds the elements and style rules of a scanned page in the code they come
 * from, and writes the changes that were tested on the page into that code. It
 * compares the tag itself and what is around it, so it needs to know nothing
 * about the framework. It would rather find nothing than the wrong place, and
 * it changes only what it is sure of.
 */

export type LocatedPlace = Omit<SourcePlace, "url">;
export type LocatedProblem = Omit<SourceProblem, "places"> & { places: LocatedPlace[] };
export interface Located { problems: LocatedProblem[]; patch: string }

/** What a scan knows about the elements that have a problem on one page. */
export interface WantedProblem {
  problem: string;
  pageUrl: string;
  edits: Pick<FixEdit, "before" | "after" | "around" | "words">[];
  /** The elements themselves, for when no change can be written. */
  elements: { html: string; around: Surroundings | null }[];
}

type InFile<T> = T & { file: string };
interface Wanted { tag: Tag; around: Surroundings | null; inside: Tag[]; change: TagChange; words: FixEdit["words"]; pageUrl: string }

const MAX_ELEMENTS = 12;
/** More places than this that look the same say nothing. */
const MAX_ALIKE = 3;
/** How much a place has to look like the element to be worth showing, and to be changed. */
const LIKELY = 2;
const SURE = 3;

// ------------------------------------------------------------ comparing tags

const NOT_COMPARED = /^(?:style|key|ref|slot|xmlns.*|on.*|data-(?:v-|astro-|svelte-|reactid|reactroot).*)$/;
const ADDRESS = /^(?:href|src|srcset|action|poster|data|formaction)$/;
const TELLING = /^(?:id|name|for|alt|title|placeholder|aria-(?!hidden|expanded|haspopup|modal|live|current|selected|checked|pressed|disabled|level)[\w-]+|data-[\w-]+)$/;
/** What common components turn into: `Link` and `router-link` make an `a`. */
const makes = (name: string): string => ({ image: "img", link: "a", navlink: "a", "router-link": "a", "nuxt-link": "a", nuxtlink: "a" })[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? name.split(".").at(-1)?.toLowerCase() ?? "";

const packed = (text: string): string => text.replace(/\s+/g, "");
const tokens = (value: string | null | undefined): string[] => (value ?? "").split(/\s+/).filter((token) => token !== "");
const valueIn = (tag: Tag, name: string): string | null => tag.attributes.find((attribute) => attribute.name === name)?.value ?? null;

/** The name of the file an address leads to, without what a build adds to it. */
function fileNameIn(address: string): string {
  let text = address;
  try { text = decodeURIComponent(address); } catch { /* Not every percent sign is an escape. */ }
  const names = text.match(/[\w@.~-]+\.(?:png|jpe?g|gif|svg|webp|avif|ico|html?|php|aspx?|pdf|mp4|webm)\b/gi);
  return (names?.at(-1) ?? "").replace(/[.-](?=\w*\d)\w{6,}(?=\.\w+$)/, "").toLowerCase();
}

const UNKNOWN = new RegExp(`[${FROM_CODE}${FROM_COMPONENT}]`);

/** The words inside. A few letters could be anywhere, so they count for little. */
function likeText(page: string | null, source: string | null): number {
  if (page === null || source === null) return 0;
  const own = packed(page);
  if (own === "") return source === "" ? 0.5 : UNKNOWN.test(source) ? 0 : -3;
  if (source === "") return -1.5;
  if (source === own) return own.length >= 12 ? 3.5 : own.length >= 4 ? 2 : 0.5;
  if (!UNKNOWN.test(source)) return -3;
  let [at, known] = [0, 0];
  for (const part of source.split(UNKNOWN)) {
    const found = own.indexOf(part, at);
    if (found < 0) return -3;
    at = found + part.length;
    known += part.length;
  }
  return known >= 12 ? 2.5 : known >= 4 ? 1.5 : 0;
}

/** The words just before, compared from their end, or just after. */
function likeNearby(page: string, source: string, isBefore: boolean): number {
  const [own, other] = [packed(page), source].map((text) => (isBefore ? [...text].reverse().join("") : text)) as [string, string];
  let same = 0;
  while (same < Math.min(own.length, other.length) && own[same] === other[same]) same += 1;
  if (same >= 4) return Math.min(3, same / 4);
  return own.length >= 8 && other.length >= 8 && !UNKNOWN.test(other.slice(0, 8)) ? -1.5 : 0;
}

/** What it is in: the nearest two with an id or class have to be around the element on the page too. */
function likeParents(page: Tag[], source: SourceElement): number {
  if (page.length === 0) return 0;
  let [score, level] = [0, 0];
  for (let { parent } = source; parent !== null && level < 2; { parent } = parent) {
    const id = valueIn(parent, "id");
    const classes = parent.attributes.filter(({ name }) => name === "class").flatMap(({ value, hints, constant }) => (value === null ? (constant === true ? hints : []) : tokens(value)));
    if (id === null && classes.length === 0) continue;
    const isAround = page.some((each) => {
      const names = tokens(valueIn(each, "class")).map(ownClassName);
      return (id !== null && valueIn(each, "id") === id) || (classes.length > 0 && classes.filter((name) => names.includes(name)).length * 2 >= classes.length);
    });
    if (isAround) score += level === 0 ? 2.5 : 1;
    else if (level === 0) return isComponent(parent.name) ? 0 : -1.5;
    level += 1;
  }
  return score;
}

/** How much a tag in the source is like an element of the page. Null when nothing says that it is that element. */
function likeness({ tag: page, around, inside }: Wanted, source: SourceElement): number | null {
  const component = source.name.toLowerCase() !== page.name.toLowerCase();
  if (component && !isComponent(source.name)) return null;
  let score = component && makes(source.name) !== page.name.toLowerCase() ? -1 : 0;
  let telling = 0;
  const add = (weight: number): void => { score += weight; if (weight >= 1) telling += weight; };
  const onPage = new Map(page.attributes.map((attribute) => [attribute.name, attribute]));

  const compareClass = ({ value, hints, constant }: Attribute): void => {
    const present = tokens(onPage.get("class")?.value);
    const own = value === null ? hints : tokens(value);
    const shared = own.filter((token) => present.includes(token) || present.some((name) => ownClassName(name) === token)).length;
    if (shared > 0) add(Math.min(6, 1 + shared));
    if (value === null && constant !== true) return;
    if (shared > 0 && shared === present.length && shared === own.length) add(1);
    score -= Math.min(3, own.length - shared);
    if (!source.open) score -= Math.min(2, (present.length - shared) * 0.5);
  };

  for (const attribute of source.attributes) {
    const { name, value } = attribute;
    if (NOT_COMPARED.test(name)) continue;
    const there = onPage.get(name)?.value ?? null;
    if (name === "class") compareClass(attribute);
    else if (value === null) score += there === null ? 0 : 0.25;
    else if (there === null) score -= component ? 0 : 1;
    else if (value.trim() === there.trim()) add(name === "id" ? 6 : TELLING.test(name) || (ADDRESS.test(name) && !/^[#/]?$/.test(value)) ? 4 : 0.5);
    else if (ADDRESS.test(name) && fileNameIn(value) !== "" && fileNameIn(value) === fileNameIn(there)) add(3);
    else score -= component ? 1 : 3;
  }
  if (!source.open && !component) {
    const inSource = new Set(source.attributes.map(({ name }) => name));
    for (const { name } of page.attributes) if (!inSource.has(name) && !NOT_COMPARED.test(name)) score -= name === "id" ? 1.5 : name === "class" ? 1 : 0.1;
  }
  if (around !== null) {
    add(likeText(around.text, source.text));
    add(likeNearby(around.before, source.before, true));
    add(likeNearby(around.after, source.after, false));
    add(likeParents(inside, source));
  }
  return telling >= LIKELY && score >= LIKELY ? score : null;
}

// ------------------------------------------------------------ changing tags

/** These say something about one element, so they must not end up on others. */
const WORDS = /^(?:alt|title|placeholder|aria-label)$/;
const IDS = /^(?:id|for|aria-(?:labelledby|describedby|controls))$/;
/** Whether one tag in the source may make elements for which these changes are wrong. */
function mayMakeOthers({ attributes, text }: SourceElement, change: TagChange, seen: number): boolean {
  const names = Object.keys(change);
  const [words, ids] = [names.some((name) => WORDS.test(name)), names.some((name) => IDS.test(name))];
  if (!words && !ids) return false;
  if (text === null || text.includes(FROM_CODE)) return true;
  const differs = attributes.some(({ name, value, constant }) => value === null && constant !== true && (name === "class" || TELLING.test(name) || ADDRESS.test(name)));
  return differs && (ids || seen < 2);
}

const idsIn = (change: TagChange): string[] => Object.entries(change).flatMap(([name, value]) => (name !== "id" && IDS.test(name) ? tokens(value) : []));
/** A label and the field that refers to it work only together. */
const belongTogether = (a: TagChange, b: TagChange): boolean => idsIn(a).includes(b["id"] ?? "") || idsIn(b).includes(a["id"] ?? "");

const lineOf = (source: string, offset: number): number => source.slice(0, offset).split("\n").length;
const keyOf = ({ file, start }: { file: string; start: number }): string => `${file}:${start}`;
const unique = <T>(items: T[]): T[] => [...new Map(items.map((item) => [JSON.stringify(item), item])).values()];

function indexOf(files: ReadonlyMap<string, string>): { tags: Map<string, InFile<SourceElement>[]>; rules: InFile<StyleRule>[] } {
  const tags = new Map<string, InFile<SourceElement>[]>();
  const rules: InFile<StyleRule>[] = [];
  for (const [file, source] of files) {
    if (!isSourceFile(file)) continue;
    for (const rule of rulesIn(source, STYLES.test(file))) rules.push({ ...rule, file });
    if (!MARKUP.test(file)) continue;
    for (const element of elementsIn(source, /\.[cm]?[jt]sx?$/i.test(file))) {
      const name = isComponent(element.name) ? "" : element.name.toLowerCase();
      const same = tags.get(name) ?? [];
      same.push(Object.assign(element, { file }));
      tags.set(name, same);
    }
  }
  return { tags, rules };
}

function wantedIn({ before, after, around, words }: WantedProblem["edits"][number], pageUrl: string): Wanted[] {
  const [tag] = tagsIn(before);
  return tag === undefined ? [] : [{ tag, around, inside: around?.inside.flatMap((html) => tagsIn(html).slice(0, 1)) ?? [], change: changeBetween(before, after), words, pageUrl }];
}
const editedIn = ({ edits, pageUrl }: WantedProblem): Wanted[] => edits.filter(({ before }) => before.startsWith("<"))
  .flatMap((edit) => wantedIn(edit, pageUrl)).filter(({ change }) => Object.keys(change).length > 0);
const elementsOf = ({ elements, pageUrl }: WantedProblem): Wanted[] => elements.slice(0, MAX_ELEMENTS).flatMap(({ html, around }) => wantedIn({ before: html, after: html, around, words: null }, pageUrl));

export function locateProblems(files: ReadonlyMap<string, string>, wanted: WantedProblem[]): Located {
  const { tags, rules } = indexOf(files);
  const sourceOf = (file: string): string => files.get(file) ?? "";
  const placeOf = (found: InFile<{ start: number; end: number }>, rest: Partial<LocatedPlace>): LocatedPlace => {
    const source = sourceOf(found.file);
    return { file: found.file, line: lineOf(source, found.start), code: source.slice(found.start, found.end), changed: null, note: "", sure: true, words: null, ...rest };
  };

  // ------------------------------------------------------ finding elements

  interface Found { tags: InFile<SourceElement>[]; score: number }
  const known = new Map<string, Found>();
  const candidatesFor = (each: Wanted): Found => {
    const { tag: { name, attributes }, around } = each;
    const key = JSON.stringify([name, attributes.map((attribute) => [attribute.name, attribute.value]), around]);
    const before = known.get(key);
    if (before !== undefined) return before;
    const all = [...(tags.get(name.toLowerCase()) ?? []), ...(tags.get("") ?? [])].flatMap((source) => {
      const score = likeness(each, source);
      return score === null ? [] : [{ source, score }];
    });
    const main = all.filter(({ source }) => !isAside(source.file));
    const scored = main.length > 0 ? main : all;
    const score = scored.reduce((highest, entry) => Math.max(highest, entry.score), 0);
    const found = { tags: scored.filter((entry) => entry.score > score - 0.01).map(({ source }) => source), score };
    known.set(key, found);
    return found;
  };
  /** Where other parts of a page were found without doubt. */
  const filesOf = new Map<string, Set<string>>();
  for (const each of wanted.flatMap((problem) => [...editedIn(problem), ...elementsOf(problem)])) {
    const { tags: [only, ...others], score } = candidatesFor(each);
    if (only !== undefined && others.length === 0 && score >= SURE) filesOf.set(each.pageUrl, (filesOf.get(each.pageUrl) ?? new Set()).add(only.file));
  }
  const find = (each: Wanted): { tags: InFile<SourceElement>[]; sure: boolean } => {
    const { tags: alike, score } = candidatesFor(each);
    const near = alike.filter(({ file }) => filesOf.get(each.pageUrl)?.has(file) === true);
    const chosen = near.length > 0 ? near : alike;
    return { tags: chosen.length > MAX_ALIKE ? [] : chosen, sure: chosen.length === 1 && score >= SURE };
  };

  // ------------------------------------------------------- writing changes

  /** Everything that is written into each tag, for whatever problem. */
  const tagChanges = new Map<string, { tag: InFile<Tag>; change: TagChange }>();
  const replacements = new Map<string, Replacement[]>();
  const replace = (file: string, replacement: Replacement): void => {
    const others = replacements.get(file) ?? [];
    if (!others.some(({ start }) => start === replacement.start)) replacements.set(file, [...others, replacement]);
  };

  /** Why a person has to make these changes to a tag, or null when they can be written. */
  function byHand(tag: InFile<SourceElement>, changes: TagChange[]): string | null {
    const [change = {}] = changes;
    if (unique(changes).length > 1) return "This one place makes several elements that need different words, so the words have to come from your data.";
    if (tag.open) return "This tag gets its attributes from wherever it is used. A change here would reach every one of those places, so make it where this one is used.";
    if (mayMakeOthers(tag, change, changes.length)) return "Code fills in this tag, so it may make more than one element. Add the words where this one is used.";
    return changeTag(sourceOf(tag.file), tag, change, tag.file) === null ? "Code decides part of this, so change it by hand." : null;
  }

  function locateTags(elements: Wanted[]): { places: LocatedPlace[]; missing: number } {
    const found = elements.map((each) => ({ ...each, ...find(each) }));
    const sure = new Map<string, { tag: InFile<SourceElement>; changes: TagChange[]; words: FixEdit["words"] }>();
    for (const { tags: [tag], sure: isSure, change, words } of found) {
      if (tag !== undefined && isSure) sure.set(keyOf(tag), { tag, words, changes: [...(sure.get(keyOf(tag))?.changes ?? []), change] });
    }
    const reasons = new Map([...sure].map(([key, { tag, changes }]) => [key, byHand(tag, changes)]));
    const notWritten = found.filter(({ tags: [tag], sure: isSure }) => tag === undefined || !isSure || reasons.get(keyOf(tag)) !== null);
    for (const [key, { changes }] of sure) {
      const partner = notWritten.find(({ change }) => changes.some((own) => own !== change && belongTogether(own, change)));
      if (partner === undefined || reasons.get(key) !== null) continue;
      reasons.set(key, partner.change["id"] == null ? "This works only together with a change to another tag, which has to be made by hand." : `This works only together with id="${partner.change["id"]}" on another tag, which has to be added by hand.`);
    }

    const places = [...sure].map(([key, { tag, changes: [change = {}, ...rest], words }]) => {
      const note = reasons.get(key) ?? null;
      if (Object.keys(change).length === 0) return placeOf(tag, {});
      if (note !== null) return placeOf(tag, { note, words: rest.length === 0 ? words : null });
      const others = tagChanges.get(key)?.change ?? {};
      tagChanges.set(key, { tag, change: { ...others, ...change, ...others } }); // What is there first wins.
      return placeOf(tag, { words, changed: changeTag(sourceOf(tag.file), tag, change, tag.file), note: isComponent(tag.name) ? `Check that ${tag.name} passes this on to the page.` : "" });
    });
    const unsure = new Map(found.filter((each) => !each.sure).flatMap((each) => each.tags.map((tag) => [keyOf(tag), tag])));
    return {
      places: [...places, ...[...unsure].filter(([key]) => !sure.has(key)).map(([, tag]) => placeOf(tag, { sure: false }))],
      missing: found.filter(({ tags: { length } }) => length === 0).length,
    };
  }

  function locateRule(before: string, after: string): LocatedPlace[] {
    const selectorOf = (rule: string): string => rule.slice(0, rule.indexOf("{")).trim();
    const [[was], [is]] = [rulesIn(before, true), rulesIn(after, true)];
    if (was === undefined || is === undefined) return [];
    const found = rules.flatMap((rule) => {
      if (!isSameRule(selectorOf(before), rule)) return [];
      const pairs = was.declarations.map((wantedValue) => ({ was: wantedValue, own: rule.declarations.filter(({ property }) => property === wantedValue.property).at(-1) }));
      const differs = pairs.filter(({ was: { value }, own }) => own === undefined || !sameValue(own.value, value));
      // The same selector with another value is another rule, unless the source only says where the value comes from.
      return differs.length === 0 || (isSpecific(selectorOf(before)) && differs.every(({ own }) => own !== undefined && /[$@(]/.test(own.value))) ? [{ rule, pairs, isExact: differs.length === 0 }] : [];
    });
    if (found.length > MAX_ALIKE) return [];
    const isNewRule = !isSameRule(selectorOf(after), was);
    return found.map(({ rule, pairs, isExact }) => {
      const source = sourceOf(rule.file);
      const variable = pairs.map(({ own }) => /--[\w-]+|[$@][\w-]+/.exec(own?.value ?? "")?.[0]).find((name) => name !== undefined);
      if (variable !== undefined) return placeOf(rule, { note: `The value comes from ${variable}, which other parts of the site may use too. Choose where to change it.` });
      if (!isExact || (isNewRule && rule.nested)) return placeOf(rule, { note: "This is written in another way here, so change it by hand." });
      const code = source.slice(rule.start, rule.end);
      if (isNewRule) {
        const margin = /[ \t]*$/.exec(source.slice(source.lastIndexOf("\n", rule.start - 1) + 1, rule.start))?.[0] ?? "";
        const indent = /\n([ \t]+)[\w-]+\s*:/.exec(code)?.[1] ?? `${margin}  `;
        const added = `\n\n${margin}${selectorOf(after)} {\n${is.declarations.map(({ property, value }) => `${indent}${property}: ${value};\n`).join("")}${margin}}`;
        replace(rule.file, { start: rule.end, end: rule.end, text: added });
        return placeOf(rule, { changed: code + added });
      }
      const edits = is.declarations.flatMap(({ property, value }) => {
        const own = pairs.find((pair) => pair.was.property === property)?.own;
        return own === undefined ? [] : [{ start: own.start, end: own.end, text: value }];
      });
      for (const edit of edits) replace(rule.file, edit);
      return placeOf(rule, { changed: edits.sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start - rule.start) + edit.text + text.slice(edit.end - rule.start), code) });
    });
  }

  const problems = [...new Set(wanted.map(({ problem }) => problem))].map((problem): LocatedProblem => {
    const own = wanted.filter((each) => each.problem === problem);
    const places = unique(own.flatMap(({ edits }) => edits)).filter(({ before }) => before !== "" && !before.startsWith("<")).flatMap(({ before, after }) => locateRule(before, after));
    const located = locateTags(unique(own.flatMap(editedIn)));
    if (places.length + located.places.length > 0) return { problem, places: [...places, ...located.places], missing: located.missing };
    // Nothing of the change is in the source, but the elements it is for may be.
    const shown = locateTags(unique(own.flatMap(elementsOf)));
    return { problem, places: shown.places, missing: shown.places.length > 0 ? shown.missing : Math.max(shown.missing, located.missing, 1) };
  });

  for (const { tag, change } of tagChanges.values()) {
    const text = changeTag(sourceOf(tag.file), tag, change, tag.file);
    if (text !== null) replace(tag.file, { start: tag.start, end: tag.end, text });
  }
  return { problems, patch: [...replacements].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, changes]) => unifiedDiff(file, sourceOf(file), changes)).join("") };
}
