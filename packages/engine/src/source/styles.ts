import { blankOut } from "./markup.js";

/** Style rules in a stylesheet, or in the style blocks of a page or component. */

/** Whether it is `!important` is not part of the value, so that changing the value keeps it. */
export interface Declaration { property: string; value: string; start: number; end: number }
export interface StyleRule {
  /** The whole selector, also when the rule is written inside another. */
  selectors: string[];
  nested: boolean;
  declarations: Declaration[];
  start: number;
  end: number;
}

/** What a build adds to selectors so that styles stay within their component. */
const SCOPES = /\[(?:data-v-[\w-]+|data-astro-cid-[\w-]+|_ng(?:content|host)[\w-]*)(?:="")?\]|:where\(\.astro-[\w-]+\)|\.(?:svelte|astro)-[\w-]+/g;
/** The name that a class had before CSS modules renamed it, or the name itself. */
export const ownClassName = (name: string): string => /^[^_].*?_(.+?)__[\w-]{5,}$/.exec(name)?.[1] ?? /^_(.+)_[\w-]{5,}_\d+$/.exec(name)?.[1] ?? name;

function normal(selector: string): string {
  return selector.replace(SCOPES, "").replace(/\.([\w-]+)/g, (_, name: string) => `.${ownClassName(name)}`)
    .replace(/\s+/g, " ").replace(/\s*([>+~,()[\]=])\s*/g, "$1").replace(/['"]/g, "").trim();
}
const partsOf = (selector: string): string[] => selector.split(/,(?![^(]*\))/).map(normal).filter((part) => part !== "");

/** Whether a rule on the page can come from this one. The page may name only those of its selectors that matched. */
export function isSameRule(onPage: string, { selectors }: StyleRule): boolean {
  const parts = partsOf(onPage);
  return parts.length > 0 && parts.every((part) => selectors.includes(part));
}
/** Whether a selector says more than which tags it is for. */
export const isSpecific = (selector: string): boolean => partsOf(selector).every((part) => /[.#[]/.test(part));

function rgbOf(value: string): string | null {
  const hex = /^#([\da-f]{3,8})$/i.exec(value)?.[1];
  const channel = (text: string): number => (text.endsWith("%") ? (parseFloat(text) * 255) / 100 : parseFloat(text));
  if (hex !== undefined) {
    const full = (hex.length < 6 ? hex.replace(/./g, "$&$&") : hex).padEnd(8, "f");
    return full.length === 8 ? [0, 2, 4, 6].map((at) => parseInt(full.slice(at, at + 2), 16)).join() : null;
  }
  const [, model, body = ""] = /^(rgb|hsl)a?\(([^()]*)\)$/i.exec(value) ?? [];
  const [a = "", b = "", c = "", alpha = "1"] = body.split(/[\s,/]+/).filter((part) => part !== "");
  if (model === undefined || c === "") return null;
  const opacity = Math.round((alpha.endsWith("%") ? parseFloat(alpha) / 100 : parseFloat(alpha)) * 255);
  if (model.toLowerCase() === "rgb") return [...[a, b, c].map((part) => Math.round(channel(part))), opacity].join();
  const [hue, saturation, lightness] = [parseFloat(a), parseFloat(b) / 100, parseFloat(c) / 100];
  const light = (n: number): number => {
    const k = (n + hue / 30) % 12;
    return Math.round((lightness - saturation * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return [light(0), light(8), light(4), opacity].join();
}

const plain = (value: string): string => rgbOf(value.trim()) ?? value.toLowerCase().replace(/\s+/g, " ").replace(/\s*([,()!/])\s*/g, "$1").trim();
export const sameValue = (a: string, b: string): boolean => plain(a) === plain(b);

/** Only what is inside the style blocks, at the same place. */
function styleBlocks(source: string): string {
  const pieces: string[] = [];
  for (let at = 0, start = source.indexOf("<style"); start >= 0; start = source.indexOf("<style", at)) {
    const from = source.indexOf(">", start) + 1;
    const end = source.indexOf("</style", from);
    if (from === 0 || end < 0) break;
    pieces.push(" ".repeat(from - at), source.slice(from, end));
    at = end;
  }
  return pieces.join("");
}

const MAX_SELECTORS = 50;
const MAX_NESTING = 10;
/** `.card { &__title {} .note {} }` is about `.card__title` and `.card .note`. */
const inside = (outer: string[], own: string[]): string[] => (outer.length === 0 ? own
  : outer.flatMap((parent) => own.map((part) => normal(part.includes("&") ? part.replaceAll("&", parent) : `${parent} ${part}`)))).slice(0, MAX_SELECTORS);

export function rulesIn(source: string, isStylesheet: boolean): StyleRule[] {
  let code = blankOut(isStylesheet ? source : styleBlocks(source), /\/\*/g, () => "*/");
  code = blankOut(code, /(?<=^|\s)\/\/(?=[^\n]*\n)/g, () => "\n");

  const rules: StyleRule[] = [];
  const open: (StyleRule & { isRule: boolean })[] = [];
  let from = 0;
  const declare = (end: number): void => {
    const match = /^(\s*)([\w-]+)(\s*:\s*)([^{}]+?)(?:\s*!important)?\s*$/i.exec(code.slice(from, end));
    if (match === null) return;
    const [, space = "", property = "", colon = "", value = ""] = match;
    const start = from + space.length + property.length + colon.length;
    open.at(-1)?.declarations.push({ property: property.toLowerCase(), value, start, end: start + value.length });
  };
  for (let i = 0; i < code.length; i += 1) {
    const char = code[i];
    if (char === '"' || char === "'") {
      const close = code.indexOf(char, i + 1);
      if (close > 0 && !code.slice(i, close).includes("\n")) i = close;
    } else if (char === "#" && code[i + 1] === "{") {
      i = Math.max(i, code.indexOf("}", i)); // A value put into a selector by Sass.
    } else if (char === "{") {
      const selector = code.slice(from, i);
      const isRule = selector.trim() !== "" && !selector.trim().startsWith("@");
      const outer = open.at(-1)?.selectors ?? [];
      open.push({
        selectors: open.length > MAX_NESTING ? [] : isRule ? inside(outer, partsOf(selector).slice(0, MAX_SELECTORS)) : outer, isRule, nested: open.length > 0, declarations: [],
        start: from + (selector.length - selector.trimStart().length), end: 0,
      });
      from = i + 1;
    } else if (char === ";") { declare(i); from = i + 1; }
    else if (char === "}") {
      declare(i);
      const { isRule, ...rule } = open.pop() ?? { isRule: false };
      if (isRule) rules.push({ ...(rule as StyleRule), end: i + 1 });
      from = i + 1;
    }
  }
  return rules;
}
