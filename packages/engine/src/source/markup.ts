/**
 * Opening tags in a source file, whatever it is written in: HTML, JSX, Vue,
 * Svelte, Angular or a server template. No parser of any framework is needed,
 * because an opening tag looks nearly the same in all of them.
 */

export interface Attribute {
  /** As HTML calls it: `class`, not `className`. */
  name: string;
  /** Null when code makes it. */
  value: string | null;
  /** Words such code may use. */
  hints: string[];
  /** Code makes it, but always the same: a name from a stylesheet. */
  constant?: boolean;
  start: number;
  end: number;
}

export interface Tag {
  name: string;
  attributes: Attribute[];
  /** Gets more attributes from somewhere else, as in `{...props}`. */
  open: boolean;
  selfClosing: boolean;
  start: number;
  end: number;
  /** Where the last thing inside the tag starts. */
  last: number;
}

export interface SourceElement extends Tag {
  /** The first words inside it, without spaces, and with FROM_CODE for what code puts there. Null when it is not clear where it ends. */
  text: string | null;
  /** The words just before and after it, in the same way. */
  before: string;
  after: string;
  parent: SourceElement | null;
}

/** Words that are not in the source: from data, or from another component. */
export const FROM_CODE = "\u0000";
export const FROM_COMPONENT = "\u0001";
export const isComponent = (name: string): boolean => /^[A-Z]|[.-]/.test(name);
const MAX_TAG = 5000;
const MAX_TEXT = 1000;
const MAX_AROUND = 60;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#x27": "'" };
const decode = (text: string): string => text.replace(/&(#?\w+);/g, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole);

/** Spaces in place of everything between these marks, so that what is left stays where it was. */
export function blankOut(source: string, opening: RegExp, closingOf: (opening: string) => string): string {
  const never = new Set<string>();
  let [text, at] = ["", 0];
  for (const match of source.matchAll(opening)) {
    const closing = closingOf(match[0]);
    if (match.index < at || never.has(closing)) continue;
    const end = source.indexOf(closing, match.index + match[0].length);
    if (end < 0) { never.add(closing); continue; }
    text += source.slice(at, match.index) + source.slice(match.index, end + closing.length).replace(/[^\n]/g, " ");
    at = end + closing.length;
  }
  return text + source.slice(at);
}
const withoutComments = (source: string): string => blankOut(source, /<!--|\{\s*\/\*|^[ \t]*\/\*|^[ \t]*\/\/(?=[^\n]*\n)/gm, (mark) => (mark === "<!--" ? "-->" : mark.startsWith("{") ? "*/}" : mark.endsWith("//") ? "\n" : "*/"));

const MAX_NESTING = 20;

/** The end of the braces that start here, or -1. */
function endOfBraces(source: string, start: number, nesting = 0): number {
  let depth = 0;
  for (let i = start; i < source.length && i < start + MAX_TAG; i += 1) {
    const char = source[i];
    if (char === "{") depth += 1;
    else if (char === "}") { if ((depth -= 1) === 0) return i + 1; }
    else if (char === "`") i = endOfTemplate(source, i, nesting) - 1;
    // An apostrophe in text is not the start of a string: strings end on their own line.
    else if (char === '"' || char === "'") i = (/^(["'])(?:\\.|(?!\1)[^\\\n])*\1/.exec(source.slice(i, i + MAX_TAG))?.[0].length ?? 1) + i - 1;
    if (i < start) return -1;
  }
  return -1;
}

function endOfTemplate(source: string, start: number, nesting: number): number {
  if (nesting > MAX_NESTING) return -1;
  for (let i = start + 1; i < source.length && i < start + MAX_TAG; i += 1) {
    if (source[i] === "\\") i += 1;
    else if (source[i] === "`") return i + 1;
    else if (source.startsWith("${", i)) {
      const end = endOfBraces(source, i + 1, nesting + 1);
      if (end < 0) return -1;
      i = end - 1;
    }
  }
  return -1;
}

const words = (text: string): string[] => text.replace(/\$\{[^}]*\}|\{\{.*?\}\}|\{%.*?%\}|<\?.*?(\?>|$)|<%.*?%>|\{[^}]*\}/gs, FROM_CODE).split(/\s+/).filter((word) => word !== "" && !word.includes(FROM_CODE));

function valueOf(raw: string, bound: boolean): Pick<Attribute, "value" | "hints"> {
  const braces = raw.startsWith("{") && raw.endsWith("}");
  const inner = braces || /^["']/.test(raw) ? raw.slice(1, -1) : raw;
  if (braces || bound) {
    const literal = /^\s*(?:(["'`])((?:(?!\1)[^\\$])*)\1|(-?\d+|true|false))\s*$/.exec(inner);
    if (literal !== null) return { value: literal[2] ?? literal[3] ?? "", hints: [] };
    return { value: null, hints: (inner.match(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g) ?? []).flatMap((text) => words(text.slice(1, -1))) };
  }
  return /\{|<\?|<%|\$\{/.test(inner) ? { value: null, hints: words(inner) } : { value: decode(inner), hints: [] };
}

const BEHAVIOR = /^(?:[@(*#]|on:|v-(?!bind)|class:|style:|use:|let:|in:|out:|animate:|transition:)/;

function attributeOf(raw: string, value: string | null, start: number, end: number): Attribute | null {
  if (BEHAVIOR.test(raw)) return null;
  const bound = /^\[(?:attr\.)?(.+)\]$/.exec(raw) ?? /^(?::|v-bind:|bind:)(.+)$/.exec(raw);
  const name = (bound?.[1] ?? raw).split(".")[0]?.toLowerCase() ?? "";
  const inStyles = name.startsWith("class") && value !== null ? /^[{"']\s*\$?(?:styles?|classes|css|s)(?:\.([\w$]+)|\[["']([\w-]+)["']\])\s*[}"']$/.exec(value) : null;
  return {
    name: name === "classname" ? "class" : name === "htmlfor" ? "for" : name, start, end,
    ...(value === null ? { value: "", hints: [] } : inStyles === null ? valueOf(value, bound !== null) : { value: null, hints: [inStyles[1] ?? inStyles[2] ?? ""], constant: true }),
  };
}

const NAME = /[@:#*]?[\w$][\w$.:-]*|\[[^\]\s]+\]|\([^)\s]+\)/y;
const VALUE = /\s*=\s*(?:"[^"]*"|'[^']*'|(?=\{)|[^\s"'=<>`{]+)/y;
/** Code of a template language, which can stand anywhere: how it starts and ends. */
const CHUNKS: Record<string, string> = { "{%": "%}", "{{": "}}", "<?": "?>", "<%": "%>" };

function tagAt(source: string, start: number, name: string): Tag | null {
  const tag = { name, attributes: [] as Attribute[], open: false, start, last: start };
  let i = start + 1 + name.length;
  // A value can be a whole picture, so its length does not count.
  let limit = start + MAX_TAG;
  const at = (pattern: RegExp): string | null => { pattern.lastIndex = i; return pattern.exec(source)?.[0] ?? null; };
  while (i < source.length && i < limit) {
    if (/\s/.test(source[i] ?? "")) { i += 1; continue; }
    if (source[i] === ">") return { ...tag, selfClosing: false, end: i + 1 };
    if (source.startsWith("/>", i)) return { ...tag, selfClosing: true, end: i + 2 };
    const from = i;
    const closing = CHUNKS[source.slice(i, i + 2)];
    const length = closing === undefined ? -1 : source.slice(i, i + MAX_TAG).indexOf(closing, 2);
    if (length >= 0) { i += length + 2; continue; }
    tag.last = from;
    if (source[i] === "{") {
      const end = endOfBraces(source, i);
      if (end < 0) return null;
      const inner = source.slice(i + 1, end - 1).trim();
      if (inner.startsWith("...")) tag.open = true;
      else if (/^[\w$]+$/.test(inner)) tag.attributes.push({ name: inner.toLowerCase(), value: null, hints: [], start: from, end });
      i = end;
      continue;
    }
    const raw = at(NAME);
    if (raw === null) return null;
    i += raw.length;
    let value = at(VALUE);
    if (value !== null) {
      i += value.length;
      limit += value.length;
      value = value.replace(/^\s*=\s*/, "");
      if (value === "") {
        const end = endOfBraces(source, i);
        if (end < 0) return null;
        value = source.slice(i, end);
        i = end;
      }
    }
    if (raw === "v-bind") { tag.open = true; continue; }
    const attribute = attributeOf(raw, value, from, i);
    if (attribute !== null) tag.attributes.push(attribute);
  }
  return null;
}

const tagsInCode = (code: string): Tag[] => [...code.matchAll(/<([A-Za-z][\w.:-]*)/g)].flatMap((match) => tagAt(code, match.index, match[1] ?? "") ?? []);

export const tagsIn = (source: string): Tag[] => tagsInCode(withoutComments(source));

/** How far up an end tag looks for its start. */
const MAX_DEPTH = 200;
const PLAIN = /[^\s<{}&"'`]+/y;
const STRING = /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/y;
const END_TAG = /<\/([\w.:-]*)\s*>/y;
const ENTITY = /&#?\w{1,10};/y;

/** Every tag, with the words in and around it. In a script, whatever is outside of any tag is code. */
export function elementsIn(source: string, isScript: boolean): SourceElement[] {
  const code = withoutComments(source);
  const elements = tagsInCode(code).map((tag): SourceElement => ({ ...tag, text: "", before: "", after: "", parent: null }));
  const ended = new Set(Array.from(code.matchAll(/<\/([\w.:-]*)\s*>/g), (match) => match[1]));
  interface Mark { element: SourceElement; from: number; to: number }
  const marks: Mark[] = [];
  /** The elements that are open here, and the braces. These have no mark, and belong to the element around them. */
  const open: { element: SourceElement | null; mark: Mark | null }[] = [];
  let [words, next, i] = ["", 0, 0];

  const at = (pattern: RegExp): RegExpExecArray | null => { pattern.lastIndex = i; return pattern.exec(code); };
  const missing = new Set<string>();
  /** Where this comes next, or -1. What is not there is looked for only once. */
  const findNext = (text: string): number => {
    const found = missing.has(text) ? -1 : code.indexOf(text, i + 2);
    if (found < 0) missing.add(text);
    return found;
  };
  const begin = (element: SourceElement, wasSkipped: boolean): void => {
    const isOutside = isScript && open.length === 0;
    if (isOutside && words !== "" && !words.endsWith(FROM_CODE)) words += FROM_CODE;
    element.parent = open.at(-1)?.element ?? null;
    const mark = { element, from: words.length, to: words.length };
    marks.push(mark);
    // What a component gets where it is used, and what one may add here.
    if (/^(?:slot|ng-content)$/.test(element.name)) words += FROM_CODE;
    else if (element.selfClosing && isComponent(element.name)) words += FROM_COMPONENT;
    if (element.selfClosing || VOID.has(element.name.toLowerCase())) return;
    // `useState<string>` is a type. Without an end tag, as for a list item in old HTML, it is not clear what is inside.
    const isType = isOutside && /[\w$)\]]/.test(code[element.start - 1] ?? "");
    if (wasSkipped || isType || !ended.has(element.name)) element.text = null;
    else open.push({ element, mark });
  };
  const end = (name: string): void => {
    for (let index = open.length - 1; index >= Math.max(0, open.length - MAX_DEPTH); index -= 1) {
      const { element, mark } = open[index] ?? {};
      if (mark == null || element?.name !== name) continue;
      mark.to = words.length;
      // What was left open inside it has no end of its own.
      for (const inner of open.splice(index).slice(1)) if (inner.mark !== null) inner.mark.element.text = null;
      return;
    }
  };

  while (i < code.length) {
    // Tags inside something that was skipped, such as the value of an attribute.
    for (let skipped = elements[next]; skipped !== undefined && skipped.start < i; skipped = elements[next += 1]) begin(skipped, true);
    const element = elements[next];
    if (element?.start === i) {
      begin(element, false);
      next += 1;
      i = element.end;
      if (/^(?:script|style)$/i.test(element.name) && !element.selfClosing) i = Math.max(i, findNext(`</${element.name}`));
      continue;
    }
    const inBraces = open.at(-1)?.mark === null;
    const isCode = inBraces || (isScript && open.length === 0);
    const plain = at(PLAIN)?.[0];
    if (plain !== undefined) {
      if (!isCode) words += plain;
      i += plain.length;
      continue;
    }
    const char = code[i] ?? "";
    const endTag = char === "<" ? at(END_TAG) : null;
    if (endTag !== null) {
      end(endTag[1] ?? "");
      i += endTag[0].length;
      continue;
    }
    const closing = CHUNKS[code.slice(i, i + 2)];
    const chunkEnd = closing === undefined ? -1 : findNext(closing);
    if (chunkEnd >= 0) {
      if (!isCode) words += FROM_CODE;
      i = chunkEnd + 2;
      continue;
    }
    let length = 1;
    if (char === "{" && open.length > 0) {
      if (!isCode) words += FROM_CODE;
      open.push({ element: open.at(-1)?.element ?? null, mark: null });
    } else if (char === "}" && inBraces) open.pop();
    else if (isCode) {
      const text = `"'\``.includes(char) && code[i - 1] !== "\\" ? at(STRING)?.[0].length ?? 1 : 1;
      if ((element?.start ?? Infinity) >= i + text) length = text; // Otherwise there are tags in this string.
    } else if (char === "&") {
      const entity = at(ENTITY)?.[0] ?? char;
      words += decode(entity).trim();
      length = entity.length;
    } else words += char.trim();
    i += length;
  }

  for (const { mark } of open) if (mark !== null) mark.element.text = null;
  for (const { element, from, to } of marks) {
    element.before = words.slice(Math.max(0, from - MAX_AROUND), from);
    if (element.text === null) continue;
    element.text = words.slice(from, Math.min(to, from + MAX_TEXT));
    element.after = words.slice(to, to + MAX_AROUND);
  }
  return elements;
}

const IN_JSX: Record<string, string> = {
  class: "className", for: "htmlFor", tabindex: "tabIndex", autocomplete: "autoComplete", maxlength: "maxLength", readonly: "readOnly",
  colspan: "colSpan", rowspan: "rowSpan", srcset: "srcSet", datetime: "dateTime", crossorigin: "crossOrigin", contenteditable: "contentEditable",
};
const isJsx = (file: string, source: string): boolean => /\.(jsx|tsx|mdx)$/.test(file) || (/\.[cm]?[jt]s$/.test(file) && /\bclassName=|from ["']react["']/.test(source));

/** What has to change about a tag: the new value of each attribute, or null to take it away. */
export type TagChange = Record<string, string | null>;

export function changeBetween(before: string, after: string): TagChange {
  const [was] = tagsIn(before);
  const [is] = tagsIn(after);
  if (was === undefined || is === undefined || was.name !== is.name) return {};
  const valueIn = ({ attributes }: Tag, name: string): string | null => attributes.find((attribute) => attribute.name === name)?.value ?? null;
  return Object.fromEntries([...was.attributes, ...is.attributes].map(({ name }) => [name, valueIn(is, name)] as const).filter(([name, value]) => value !== valueIn(was, name)));
}

/** The source tag with a change written into it, or null when a person has to do that because the value comes from code. */
export function changeTag(source: string, tag: Tag, change: TagChange, file: string): string | null {
  const jsx = isJsx(file, source);
  const edits: { start: number; end: number; text: string }[] = [];
  let added = "";
  const lineStart = source.lastIndexOf("\n", tag.last - 1) + 1;
  const indent = source.slice(lineStart, tag.last);
  const separator = lineStart > tag.start && /^\s*$/.test(indent) ? `\n${indent}` : " ";
  for (const [name, value] of Object.entries(change)) {
    const present = tag.attributes.find((attribute) => attribute.name === name);
    if (present !== undefined && present.value === null) return null;
    if (value === null) {
      if (present === undefined) return null;
      const gap = /\s*$/.exec(source.slice(tag.start, present.start))?.[0].length ?? 0;
      edits.push({ start: present.start - gap, end: present.end, text: "" });
      continue;
    }
    if (/[{}]/.test(value) && !jsx) return null;
    const written = `${jsx ? (IN_JSX[name] ?? name) : name}=${jsx && name === "tabindex" ? `{${value}}` : `"${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`}`;
    if (present === undefined) added += `${separator}${written}`;
    else edits.push({ start: present.start, end: present.end, text: written });
  }
  if (added !== "") {
    const end = tag.start + source.slice(tag.start, tag.end - (tag.selfClosing ? 2 : 1)).trimEnd().length;
    edits.push({ start: end, end, text: added });
  }
  if (edits.length === 0) return null;
  return edits.sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start - tag.start) + edit.text + text.slice(edit.end - tag.start), source.slice(tag.start, tag.end));
}
