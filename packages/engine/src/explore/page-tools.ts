import type { Surroundings } from "@a11yforge/shared";

/**
 * Helpers that run inside the tested page.
 *
 * Every check needs the same answers: which element is this, what is it
 * called, can anyone see it. They are answered here once, installed into each
 * document before the page's own scripts run, and read by every probe through
 * `window.__a11yforge`.
 */

export interface MeasuredBox {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Scroll position when measured: boxes from another position do not line up. */
  scrollY: number;
}

/** One element, described for people (label) and for developers (selector). */
export interface ElementFacts {
  id: number;
  selector: string;
  role: string;
  name: string;
  /** For example `button "Menu"`. */
  label: string;
  /** Opening tag as written in the live page. */
  html: string;
  around: Surroundings;
  box: MeasuredBox | null;
}

export interface PageTools {
  /** A number for an element that stays the same while this document is open. */
  idOf: (el: Element) => number;
  byId: (id: number) => Element | null;
  /** A selector that matches exactly this element. ` >>> ` steps into a shadow root or an embedded page. */
  selectorOf: (el: Element) => string;
  find: (selector: string) => Element | null;
  roleOf: (el: Element) => string;
  nameOf: (el: Element) => string;
  /** The name an author gave with aria-label, aria-labelledby or title. */
  explicitNameOf: (el: Element) => string;
  /** All words in it, with a space wherever the page shows one. Words in `except`, a selector, are left out. */
  textOf: (node: Node, except?: string) => string;
  isRendered: (el: Element) => boolean;
  contains: (outer: Element, inner: Element) => boolean;
  openingTag: (el: Element) => string;
  /** A tag as written in HTML, but with pictures that are written into the page itself cut short. */
  tagOf: (name: string, attributes: Record<string, string>) => string;
  attributesOf: (el: Element) => Record<string, string>;
  /** What helps to find the element in the source code when its own tag says little. */
  aroundOf: (el: Element) => Surroundings;
  /** Where the part of an element that is on show is. Null when nothing of it is, like a slide that has moved on. */
  boxOf: (el: Element) => MeasuredBox | null;
  /** What is on top at a spot on the screen, looking inside open shadow roots. */
  hitAt: (x: number, y: number) => Element | null;
  /** Scrolls the page, and everything around the element, until it is in the middle. `scrollBack` undoes that. */
  bringIntoView: (el: Element) => void;
  scrollBack: () => void;
  describe: (el: Element) => ElementFacts;
  /** The focused element, looking inside open shadow roots. */
  activeElement: () => Element | null;
  /** Everything Tab should reach, in document order. */
  tabStops: () => Element[];
  /** Like querySelectorAll, looking inside open shadow roots. */
  queryAll: (selector: string) => Element[];
  /** Dialogs a visitor can see right now, topmost last. */
  openDialogs: () => Element[];
  isModal: (dialog: Element) => boolean;
  /** Whether an automated rule is wrong about this element. */
  isFalseAlarm: (rule: string, el: Element) => boolean;
}

declare global {
  interface Window {
    __a11yforge: PageTools;
  }
}

/** Runs inside the page, so it must not use anything outside its own body. */
export function installPageTools(): void {
  if (window.__a11yforge !== undefined) return;

  const ids = new WeakMap<Element, number>();
  const elements = new Map<number, WeakRef<Element>>();
  let nextId = 1;

  const clean = (text: string | null | undefined, max = 160): string => {
    const flat = (text ?? "").replace(/\s+/g, " ").trim();
    return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
  };

  const parentOf = (el: Element): Element | null => {
    if (el.parentElement !== null) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };

  const idOf = (el: Element): number => {
    const known = ids.get(el);
    if (known !== undefined) return known;
    const id = nextId;
    nextId += 1;
    ids.set(el, id);
    elements.set(id, new WeakRef(el));
    return id;
  };

  const byId = (id: number): Element | null => {
    const el = elements.get(id)?.deref() ?? null;
    return el !== null && el.isConnected ? el : null;
  };

  // Ids such as ":r5:" or "radix-14" change on every load, so they cannot
  // point a developer, or a second tab, at the same element.
  const looksGenerated = (id: string): boolean => /[:«»]|\d{3,}|[0-9a-f]{8,}|(^|[-_])r?\d+$/i.test(id);

  const selectorOf = (el: Element): string => {
    const root = el.getRootNode() as Document | ShadowRoot;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node !== null) {
      const { id } = node;
      if (id !== "" && !looksGenerated(id)) {
        const byIdSelector = `#${CSS.escape(id)}`;
        if (root.querySelectorAll(byIdSelector).length === 1) {
          parts.unshift(byIdSelector);
          break;
        }
      }
      const tag = CSS.escape(node.localName);
      const parent: Element | null = node.parentElement;
      if (parent === null || node === document.body || node === document.head) {
        // Inside a shadow root the top elements have no parent element.
        const peers: Element[] = Array.from(root.children).filter((peer) => peer.localName === node?.localName);
        parts.unshift(peers.length > 1 ? `${tag}:nth-of-type(${peers.indexOf(node) + 1})` : tag);
        break;
      }
      const same = Array.from(parent.children).filter((child) => child.localName === node?.localName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
      node = parent;
    }
    const inner = parts.join(" > ");
    const outer = "host" in root ? root.host : root === document ? null : root.defaultView?.frameElement ?? null;
    return outer === null ? inner : `${selectorOf(outer)} >>> ${inner}`;
  };

  const find = (selector: string): Element | null => {
    let scope: Document | ShadowRoot | null = document;
    let el: Element | null = null;
    for (const part of selector.split(" >>> ")) {
      if (scope === null) return null;
      try {
        el = scope.querySelector(part);
      } catch {
        return null;
      }
      scope = el?.shadowRoot ?? (el?.localName === "iframe" ? (el as HTMLIFrameElement).contentDocument : null);
    }
    return el;
  };

  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0] ?? "";
    if (explicit !== "" && explicit !== "none" && explicit !== "presentation") return explicit;
    const tag = el.localName;
    if (tag === "input") {
      const type = (el as HTMLInputElement).type;
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      if (["checkbox", "radio"].includes(type)) return type;
      return type === "range" ? "slider" : "field";
    }
    if (tag === "a" || tag === "area") return el.hasAttribute("href") ? "link" : tag;
    const roles: Record<string, string> = {
      button: "button", summary: "button", select: "drop-down", textarea: "field", img: "image", svg: "image",
      dialog: "dialog", nav: "navigation", iframe: "embedded page", video: "video", audio: "audio",
    };
    return roles[tag] ?? (/^h[1-6]$/.test(tag) ? "heading" : tag);
  };

  const referenced = (el: Element, attribute: string): string => {
    const root = el.getRootNode() as Document | ShadowRoot;
    return (el.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean)
      .map((id) => root.getElementById(id))
      .map((other) => clean(other?.getAttribute("aria-label") || other?.textContent || other?.getAttribute("alt") || other?.getAttribute("title"))).filter(Boolean).join(" ");
  };

  const explicitNameOf = (el: Element): string =>
    clean(referenced(el, "aria-labelledby") || el.getAttribute("aria-label") || el.getAttribute("title"));

  /** Words a screen reader would find inside an element, image descriptions included. */
  const contentOf = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    return elementContent(node as Element);
  };

  const elementContent = (node: Element): string => {
    if (node.getAttribute("aria-hidden") === "true" || ["script", "style", "noscript", "template"].includes(node.localName)) return "";
    if (!node.checkVisibility({ visibilityProperty: true })) return "";
    const label = node.getAttribute("aria-label");
    if (label !== null && label.trim() !== "") return label;
    if (node.localName === "img") return (node as HTMLImageElement).alt;
    if (node.localName === "svg") return node.querySelector("title")?.textContent ?? "";
    const inside = Array.from((node.shadowRoot ?? node).childNodes).map(contentOf).join("");
    return isApart(node) ? ` ${inside} ` : inside;
  };

  /** Words in one line of text belong together: `<b>S</b>ave` is one word. Those in boxes of their own do not. */
  const isApart = (el: Element): boolean => el.localName === "br" || !["inline", "contents"].includes(getComputedStyle(el).display);

  const textOf = (node: Node, except = ""): string => {
    const parts: string[] = [];
    const read = (inner: Node): void => {
      if (except !== "" && inner instanceof Element && inner.matches(except)) return;
      if (inner instanceof Text) parts.push(inner.data);
      const apart = inner instanceof Element && inner !== node && isApart(inner);
      if (apart) parts.push(" ");
      inner.childNodes.forEach(read);
      if (apart) parts.push(" ");
    };
    read(node);
    return clean(parts.join(""));
  };

  const nameOf = (el: Element): string => {
    const given = clean(referenced(el, "aria-labelledby") || el.getAttribute("aria-label"));
    if (given !== "") return given;
    if (["input", "select", "textarea"].includes(el.localName)) {
      const field = el as HTMLInputElement;
      const labels = clean(Array.from(field.labels ?? []).map((label) => {
        const copy = label.cloneNode(true) as Element;
        for (const control of Array.from(copy.querySelectorAll("input, select, textarea"))) control.remove();
        return copy.textContent;
      }).join(" "));
      const own = ["button", "submit", "reset"].includes(field.type)
        ? field.value || (field.type === "submit" ? "Submit" : field.type === "reset" ? "Reset" : "")
        : field.type === "image" ? field.alt : "";
      return labels || clean(own) || clean(el.getAttribute("title")) || clean(el.getAttribute("placeholder"));
    }
    if (el.localName === "img") return clean((el as HTMLImageElement).alt) || clean(el.getAttribute("title"));
    // Screen readers never take the name of these from what is inside them.
    const holdsContent = ["dialog", "alertdialog", "navigation", "main", "region", "form", "table", "list", "tablist", "group", "radiogroup", "menu", "listbox", "embedded page"];
    if (holdsContent.includes(roleOf(el))) return clean(el.getAttribute("title"));
    return clean(contentOf(el)) || clean(el.getAttribute("title"));
  };

  const rectOf = (el: Element): DOMRect | null => {
    const own = el.getBoundingClientRect();
    if (own.width > 0 && own.height > 0) return own;
    // A link around floated or absolutely placed content has no area of its own.
    for (const child of Array.from(el.querySelectorAll("*")).slice(0, 60)) {
      const rect = child.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && child.checkVisibility({ visibilityProperty: true })) return rect;
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    return text.width > 0 && text.height > 0 ? text : null;
  };

  const isRendered = (el: Element): boolean => el.checkVisibility({ visibilityProperty: true }) && rectOf(el) !== null;

  const boxOf = (el: Element): MeasuredBox | null => {
    const rect = rectOf(el);
    if (rect === null) return null;
    let { left, top, right, bottom } = rect;
    const cutOff = (frame: Pick<DOMRect, "left" | "top" | "right" | "bottom">, style: Pick<CSSStyleDeclaration, "overflowX" | "overflowY">): void => {
      if (style.overflowX !== "visible") [left, right] = [Math.max(left, frame.left), Math.min(right, frame.right)];
      if (style.overflowY !== "visible") [top, bottom] = [Math.max(top, frame.top), Math.min(bottom, frame.bottom)];
    };
    for (let inner: Element | null = el; inner !== null;) {
      const { body, documentElement } = inner.ownerDocument;
      const view: Window | null = inner.ownerDocument.defaultView;
      let { position } = getComputedStyle(inner);
      for (let node = parentOf(inner); node !== null && node !== body && node !== documentElement; node = parentOf(node)) {
        const style = getComputedStyle(node);
        const holdsAll = [style.transform, style.perspective, style.filter].some((value) => value !== "none") || /transform|perspective|filter/.test(style.willChange);
        // What has a place of its own is only cut off by the boxes that it is placed in.
        if (!holdsAll && (position === "fixed" || (position === "absolute" && style.position === "static"))) continue;
        if (!["inline", "contents"].includes(style.display)) cutOff(node.getBoundingClientRect(), style);
        ({ position } = style);
      }
      const frame: Element | null = view === null || view === window ? null : view.frameElement;
      if (view !== null && frame !== null) {
        cutOff({ left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight }, { overflowX: "hidden", overflowY: "hidden" });
        const { x, y } = frame.getBoundingClientRect();
        [left, right, top, bottom] = [left + x + frame.clientLeft, right + x + frame.clientLeft, top + y + frame.clientTop, bottom + y + frame.clientTop];
      }
      inner = frame;
    }
    return right - left < Math.min(1, rect.width) || bottom - top < Math.min(1, rect.height) ? null : {
      x: left, y: top, width: right - left, height: bottom - top,
      viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, scrollY: window.scrollY,
    };
  };

  /** How far everything was scrolled before `bringIntoView` moved it. */
  const scrolledFrom = new Map<Element, { left: number; top: number }>();
  const bringIntoView = (el: Element): void => {
    for (let node: Element | null = el; node !== null; node = parentOf(node) ?? node.ownerDocument.defaultView?.frameElement ?? null) {
      if (!scrolledFrom.has(node)) scrolledFrom.set(node, { left: node.scrollLeft, top: node.scrollTop });
    }
    el.scrollIntoView({ block: "center", behavior: "instant" });
  };
  const scrollBack = (): void => {
    for (const [node, { left, top }] of scrolledFrom) if (node.scrollLeft !== left || node.scrollTop !== top) node.scrollTo({ left, top, behavior: "instant" });
    scrolledFrom.clear();
  };

  const attributesOf = (el: Element): Record<string, string> =>
    // Taking a picture leaves an empty style attribute behind.
    Object.fromEntries(Array.from(el.attributes, ({ name, value }) => [name, value] as const).filter(([name, value]) => name !== "style" || value !== ""));

  const tagOf = (name: string, attributes: Record<string, string>): string => {
    const shown = (value: string): string => (value.startsWith("data:") && value.length > 100 ? `${value.slice(0, 50)}…` : value).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    return `<${name}${Object.entries(attributes).map(([key, value]) => ` ${key}="${shown(value)}"`).join("")}>`;
  };
  const openingTag = (el: Element): string => tagOf(el.localName, attributesOf(el));

  const aroundOf = (el: Element): Surroundings => {
    const isRead = (node: Node): boolean => !["script", "style", "noscript", "template", "title"].includes(node.parentElement?.localName ?? "") && (node as Text).data.trim() !== "";
    const walker = document.createTreeWalker(el.getRootNode(), NodeFilter.SHOW_TEXT, (node) => (isRead(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
    const wordsFrom = (start: Node, step: "previousNode" | "nextNode", limit: number, isWanted: (node: Node) => boolean = () => true): string => {
      walker.currentNode = start;
      let found = "";
      for (let node = walker[step](); node !== null && found.length <= limit && isWanted(node); node = walker[step]()) {
        const text = (node as Text).data;
        found = step === "nextNode" ? `${found} ${text}` : `${text} ${found}`;
        found = found.replace(/\s+/g, " ").trim();
      }
      return found;
    };
    let last: Node = el;
    while (last.lastChild !== null) last = last.lastChild;
    const text = wordsFrom(el, "nextNode", 120, (node) => el.contains(node));
    const inside: string[] = [];
    for (let node = parentOf(el); node !== null && inside.length < 4; node = parentOf(node)) {
      const own = Object.fromEntries(["id", "class"].flatMap((name) => {
        const value = clean(node?.getAttribute(name), 400);
        return value === "" ? [] : [[name, value]];
      }));
      if (Object.keys(own).length > 0 && !["html", "body"].includes(node.localName)) inside.push(tagOf(node.localName, own));
    }
    return { text: text.length > 120 ? null : text, before: wordsFrom(el, "previousNode", 60).slice(-60), after: wordsFrom(last, "nextNode", 60).slice(0, 60), inside };
  };

  const describe = (el: Element): ElementFacts => {
    const role = roleOf(el);
    const structural = ["html", "head", "body", "main"].includes(el.localName);
    const name = structural ? "" : clean(nameOf(el), 80);
    const needsName = ["button", "link", "field", "drop-down", "checkbox", "radio", "switch", "slider", "tab", "dialog", "alertdialog", "combobox", "image"].includes(role);
    return {
      id: idOf(el), selector: selectorOf(el), role, name,
      label: name !== "" ? `${role} "${name}"` : needsName ? `unnamed ${role}` : role,
      html: clean(openingTag(el), 2000), around: aroundOf(el), box: boxOf(el),
    };
  };

  const contains = (outer: Element, inner: Element): boolean => {
    for (let node: Element | null = inner; node !== null; node = parentOf(node)) if (node === outer) return true;
    return false;
  };

  const activeElement = (): Element | null => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement != null) active = active.shadowRoot.activeElement;
    return active === document.body || active === document.documentElement ? null : active;
  };

  const queryAll = (selector: string): Element[] => {
    const found: Element[] = [];
    const visit = (scope: Document | ShadowRoot): void => {
      for (const el of Array.from(scope.querySelectorAll("*"))) {
        if (el.matches(selector)) found.push(el);
        if (el.shadowRoot !== null) visit(el.shadowRoot);
      }
    };
    visit(document);
    return found;
  };

  const tabStops = (): Element[] => {
    const radioGroups = new Set<string>();
    const found = queryAll(
      'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, audio[controls], video[controls], [tabindex], [contenteditable=""], [contenteditable="true"]',
    ).filter((el) => {
      if (!(el instanceof HTMLElement || el instanceof SVGElement) || el.tabIndex < 0) return false;
      if (el.matches(":disabled") || el.closest("[inert]") !== null || !isRendered(el)) return false;
      if (el.localName === "summary" && el.parentElement?.localName !== "details") return false;
      if (el instanceof HTMLInputElement && el.type === "radio" && el.name !== "") {
        // The browser gives a whole radio group a single stop.
        const group = `${el.form === null ? "" : idOf(el.form)}/${el.name}`;
        if (radioGroups.has(group)) return false;
        radioGroups.add(group);
      }
      return true;
    });
    // Everything behind an open native modal dialog is out of reach by design.
    const modal = queryAll("dialog").filter((dialog) => dialog.matches(":modal")).at(-1);
    return modal === undefined ? found : found.filter((el) => contains(modal, el));
  };

  const hitAt = (x: number, y: number): Element | null => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot != null) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (inner === null || inner === hit) break;
      hit = inner;
    }
    return hit;
  };

  /** Whether a visitor who clicks the middle of this element would hit it. */
  const isOnTop = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    const x = Math.min(Math.max(rect.x + rect.width / 2, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(rect.y + rect.height / 2, 0), window.innerHeight - 1);
    const hit = hitAt(x, y);
    return hit !== null && contains(el, hit);
  };

  // Closed dialogs often stay in the page, transparent or behind it.
  const openDialogs = (): Element[] => queryAll('[role="dialog"], [role="alertdialog"], dialog[open]').filter((el) =>
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && isRendered(el)
    && el.closest('[aria-hidden="true"], [inert]') === null && isOnTop(el));

  const isModal = (dialog: Element): boolean =>
    dialog.getAttribute("aria-modal") === "true" || (dialog.localName === "dialog" && dialog.matches(":modal"));

  const isFalseAlarm = (rule: string, el: Element): boolean => {
    if (rule !== "label-content-name-mismatch" || el.querySelector("kbd") === null) return false;
    // "Search Ctrl K": the keys are a hint, and not what the button is called.
    const plain = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
    return plain(nameOf(el)).includes(plain(textOf(el, "kbd")));
  };

  Object.defineProperty(window, "__a11yforge", {
    value: {
      idOf, byId, selectorOf, find, roleOf, nameOf, explicitNameOf, textOf,
      isRendered, contains, openingTag, tagOf, attributesOf, aroundOf, boxOf, hitAt, bringIntoView, scrollBack, describe, activeElement, tabStops, queryAll, openDialogs, isModal, isFalseAlarm,
    } satisfies PageTools,
    enumerable: false,
  });
}
