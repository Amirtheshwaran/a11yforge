import type { AxeResults, NodeResult } from "axe-core";
import type { FixEdit } from "@a11yforge/shared";

/**
 * Fix helpers that run inside the tested page, through `window.__a11yforgeFixes`.
 *
 * They propose changes for elements the automated rules reported, make those
 * changes in the open page, and can take each one back. Words for names are
 * only ever taken from the page itself; where they are a guess, that is recorded.
 */

/** An element that fails a rule, with what the rule measured. */
export interface FailingNode {
  rule: string;
  id: number;
  data: unknown[];
}

export interface AttributeChange {
  id: number;
  /** New attribute values. Null removes the attribute. */
  set: Record<string, string | null>;
}

export interface Proposal {
  rule: string;
  /** The failing element this is for. */
  id: number;
  changes: AttributeChange[];
  words: FixEdit["words"];
  /** The new text color, for a color written on the element itself. */
  color?: string;
}

export interface FixTools {
  failing: () => Promise<FailingNode[]>;
  propose: (failing: FailingNode[], language: string | null) => Proposal[];
  apply: (proposal: Proposal) => void;
  /** Takes a proposal back. */
  revert: (proposal: Proposal) => void;
  /** How the change reads in the page's code. */
  show: (proposal: Proposal) => Omit<FixEdit, "heard">[];
  /** A short CSS selector that matches these elements and no others, or null. */
  selectorFor: (ids: number[]) => string | null;
  /** The same, but may also match elements of the same kind elsewhere. */
  looseSelectorFor: (ids: number[]) => string;
  /** The nearest element up the page that has a color written on it, and how far up it is. */
  ownColorOf: (id: number) => { id: number; level: number; attribute: "style" | "color" } | null;
  recolor: (id: number, attribute: "style" | "color", color: string) => AttributeChange;
  /** Which of these changes is closest to an element that got a new problem. */
  nearest: (id: number, candidates: number[]) => number[];
}

declare global {
  interface Window {
    __a11yforgeFixes: FixTools;
  }
}

/** Runs inside the page, so it must not use anything outside its own body. */
export function installFixTools(): void {
  if (window.__a11yforgeFixes !== undefined) return;
  const tools = window.__a11yforge;
  type Words = NonNullable<FixEdit["words"]>;

  // ---------------------------------------------------------------- words

  const GENERIC = new Set(("btn button buttons icon icons ico img image images pic picture photo photos link links nav item items wrapper wrap container inner outer primary "
    + "secondary tertiary default large small lg sm md xs xl active js ui svg png jpg jpeg gif webp the a an col row flex grid block element component trigger action control "
    + "widget fa fas far fab fal bi mdi ri glyphicon sprite bg background thumb thumbnail scaled copy final new v1 v2 1x 2x 3x dsc screenshot untitled product test main "
    + "content section box card field input text form group label value empty none null true false example sample demo foo bar solid outline outlined filled rounded round left right top bottom base data root app page index html htm php aspx id name").split(" "));

  /** What common icons stand for. */
  const ICONS: Record<string, string> = {
    bars: "Menu", hamburger: "Menu", menu: "Menu", navicon: "Menu", toggler: "Menu", times: "Close", xmark: "Close", close: "Close", x: "Close", dismiss: "Close", cross: "Close",
    search: "Search", magnifier: "Search", "magnifying-glass": "Search", cart: "Cart", "shopping-cart": "Cart", basket: "Basket", bag: "Shopping bag", user: "Account", account: "Account",
    profile: "Profile", person: "Account", heart: "Add to favorites", favorite: "Add to favorites", wishlist: "Wish list", star: "Add to favorites", bookmark: "Bookmark",
    prev: "Previous", previous: "Previous", "chevron-left": "Previous", "arrow-left": "Previous", "angle-left": "Previous", next: "Next", "chevron-right": "Next", "arrow-right": "Next",
    "angle-right": "Next", "chevron-down": "Show more", "arrow-down": "Show more", "arrow-up": "Back to top", "back-to-top": "Back to top", "scroll-to-top": "Back to top", "scroll-top": "Back to top", "to-top": "Back to top", "go-top": "Back to top", "chevron-up": "Show less", trash: "Delete", delete: "Delete", remove: "Remove", bin: "Delete",
    pencil: "Edit", pen: "Edit", edit: "Edit", plus: "Add", add: "Add", gear: "Settings", cog: "Settings", settings: "Settings", bell: "Notifications", envelope: "Email", mail: "Email",
    email: "Email", phone: "Call", location: "Location", "map-marker": "Location", play: "Play", pause: "Pause", mute: "Mute", volume: "Volume", share: "Share", download: "Download",
    upload: "Upload", print: "Print", printer: "Print", home: "Home", house: "Home", info: "Information", question: "Help", help: "Help", globe: "Language", language: "Language",
    calendar: "Calendar", filter: "Filter", sort: "Sort", refresh: "Refresh", copy: "Copy", eye: "Show", lock: "Lock", logout: "Log out", login: "Log in", sun: "Light mode", moon: "Dark mode",
    facebook: "Facebook", twitter: "Twitter", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", github: "GitHub", tiktok: "TikTok", whatsapp: "WhatsApp", pinterest: "Pinterest",
    datepicker: "Choose a date", offcanvas: "Menu", back: "Back", forward: "Forward", expand: "Expand", collapse: "Collapse", zoom: "Zoom", fullscreen: "Full screen", chat: "Chat",
    message: "Messages", messages: "Messages", comment: "Comments", comments: "Comments", microphone: "Microphone", camera: "Camera", "thumbs-up": "Like", "thumbs-down": "Dislike",
    ellipsis: "More options", kebab: "More options", dots: "More options", more: "More options", telegram: "Telegram", discord: "Discord", rss: "RSS feed", google: "Google", apple: "Apple", slack: "Slack", reddit: "Reddit", mastodon: "Mastodon", threads: "Threads", vimeo: "Vimeo",
  };

  const words = (text: string, from: string, guessed: boolean): Words | null => {
    const flat = text.replace(/\s+/g, " ").trim().replace(/[\s:*]+$/, "").trim();
    return /\p{L}/u.test(flat) && flat.length <= 120 ? { text: flat, from, guessed } : null;
  };

  /** Turns "volume-increment" into "Increase volume". Empty when nothing meaningful is left. */
  const humanize = (raw: string): string => {
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch { /* keep it as written */ }
    const parts = decoded.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u)
      .filter((part) => !/\d{3,}|^(?=.*\d)[0-9a-f]{6,}$/.test(part)).map((part) => part.replace(/\d+$/, ""))
      .filter((part) => part.length > 1 && !GENERIC.has(part));
    const step = parts.findIndex((part) => /^(decrement|decrease|minus|increment|increase|plus)$/.test(part));
    if (step >= 0) {
      const [verb] = parts.splice(step, 1);
      parts.unshift(/^(dec|min)/.test(verb ?? "") ? "decrease" : "increase");
    }
    const text = parts.join(" ");
    return parts.length === 0 || parts.length > 6 || text.length < 3 || text === "logo" ? "" : text.charAt(0).toUpperCase() + text.slice(1);
  };

  /** Words from an id or class name. "mwAtg" or "btn-x1" are not words. */
  const wordsFromCode = (raw: string, from: string): Words | null => {
    const text = humanize(raw);
    const parts = text.toLowerCase().split(" ");
    const isWords = parts.every((part) => part.length > 2 || /^(to|of|my|in|on|up|go|id)$/.test(part)) && parts.some((part) => part.length > 3);
    return isWords ? words(text, from, true) : null;
  };

  const iconMeaning = (token: string): string | null => {
    const bare = token.toLowerCase().replace(/^(fa[bslrd]?|bi|mdi|ri|lucide|glyphicon|icon|ico|feather|ti|la|ion|i)[-_]+/, "").replace(/[-_]+(icon|btn|button|line|fill|solid|outline|toggle|link|\d+)$/, "");
    if (Object.hasOwn(ICONS, bare)) return ICONS[bare] ?? null;
    const part = bare.split(/[-_]+/).find((piece) => piece.length > 1 && Object.hasOwn(ICONS, piece));
    return part === undefined ? null : ICONS[part] ?? null;
  };

  const ACTION = /^(add|remove|delete|edit|share|print|play|pause|close|open|show|hide|view|clear|reset|back|go|scroll|buy|book|send|save|sort) \S/i;

  /** Class names that describe an icon, or a control that is nothing but an icon. */
  const wordsFromIcon = (el: Element): Words | null => {
    // "add-to-cart" says more than the "add" in it.
    for (const name of [...Array.from(el.classList), el.id]) {
      const text = humanize(name.replace(/[-_]+(toggle|toggler|link|popup)$/i, ""));
      if (ACTION.test(text)) return words(text, `its ${name === el.id ? "id" : "class name"} in the code (${name.slice(0, 40)})`, true);
    }
    const parts = [el, ...Array.from(el.querySelectorAll("i, span, svg, use, img, path")).slice(0, 12)];
    for (const part of parts) {
      const link = part.getAttribute("href") ?? part.getAttribute("xlink:href") ?? "";
      const tokens = [
        ...(part.localName === "use" ? [link.split("#").at(-1) ?? ""] : []),
        part.getAttribute("data-icon") ?? "", part.getAttribute("data-lucide") ?? "", part.getAttribute("data-feather") ?? "",
        ...Array.from(part.classList).filter((name) => name.length > 1),
        // Icon fonts write the icon's name as hidden text.
        ...(part !== el && part.children.length === 0 && /material|symbol/i.test(part.className.toString()) ? [part.textContent ?? ""] : []),
        ...(part === el ? [part.id] : []),
      ];
      for (const token of tokens) {
        const meaning = token === "" ? null : iconMeaning(token);
        const whose = part !== el ? "the icon's name" : token === el.id ? "its id" : "its class name";
        if (meaning !== null) return words(meaning, `${whose} in the code (${token.trim().slice(0, 40)})`, true);
      }
    }
    return null;
  };

  const wordsFromFile = (src: string): Words | null => {
    if (src === "" || src.startsWith("data:") || src.startsWith("blob:")) return null;
    const file = src.split(/[?#]/)[0]?.split("/").at(-1) ?? "";
    const meaning = iconMeaning(file.replace(/\.[a-z0-9]+$/i, ""));
    return words(meaning ?? humanize(file.replace(/\.[a-z0-9]{2,5}$/i, "")), `the file name (${file.slice(0, 60)})`, true);
  };

  const isHome = (url: URL): boolean => url.host === location.host && /^\/(index\.\w+)?$/.test(url.pathname) && url.search === "";

  const wordsFromAddress = (el: Element): Words | null => {
    const href = el.getAttribute("href") ?? "";
    if (/^mailto:/i.test(href)) return words(`Email ${href.slice(7).split("?")[0]}`, "the address it opens", false);
    if (/^tel:/i.test(href)) return words(`Call ${href.slice(4)}`, "the number it calls", false);
    let url: URL;
    try {
      url = new URL(href, document.baseURI);
    } catch {
      return null;
    }
    if (!url.protocol.startsWith("http")) return null;
    if (url.hash !== "" && url.href.split("#")[0] === location.href.split("#")[0]) {
      if (/^#(top|page-?top)$/i.test(url.hash)) return words("Back to top", "the address it opens", false);
      const target = tools.find(`#${CSS.escape(decodeURIComponent(url.hash.slice(1)))}`);
      const heading = target?.matches("h1, h2, h3, h4, h5, h6") === true ? target : target?.querySelector("h1, h2, h3, h4, h5, h6") ?? null;
      return heading === null ? null : words(tools.textOf(heading), "the place it jumps to", true);
    }
    if (href === "" || href.startsWith("#")) return null;
    const from = `the address it opens (${url.host === location.host ? url.pathname : url.host})`;
    if (url.host !== location.host) {
      const site = url.host.replace(/^www\./, "").split(".")[0] ?? "";
      return words(ICONS[site] ?? site.charAt(0).toUpperCase() + site.slice(1), from, true);
    }
    if (isHome(url)) return words("Home", from, true);
    return words(humanize((url.pathname.split("/").filter(Boolean).at(-1) ?? "").replace(/\.[a-z0-9]{2,5}$/i, "")), from, true);
  };

  /** What the same picture is called elsewhere on the page. */
  const wordsFromTwin = (img: Element): Words | null => {
    const twin = Array.from(document.querySelectorAll("img[alt]")).find((other) => other !== img && other.getAttribute("src") === img.getAttribute("src") && other.getAttribute("alt") !== "");
    return twin === undefined ? null : words(twin.getAttribute("alt") ?? "", "the same picture elsewhere on the page", false);
  };

  /** Words for a button or link that has none. */
  const wordsForControl = (el: Element): Words | null => {
    for (const attribute of ["title", "data-tooltip", "data-title", "data-original-title", "data-bs-original-title", "data-tippy-content"]) {
      const found = words(el.getAttribute(attribute) ?? "", "its tooltip", false);
      if (found !== null) return found;
    }
    if (el.localName === "a") {
      const { href } = el as HTMLAnchorElement;
      const twin = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]")).find((other) => other !== el && other.href === href && tools.nameOf(other) !== "");
      const found = twin === undefined ? null : words(tools.nameOf(twin), "another link to the same place", false);
      if (found !== null) return found;
    }
    for (const attribute of ["data-text", "data-label", "data-caption", "data-name"]) {
      const text = el.getAttribute(attribute) ?? "";
      if (/\p{L}{3}/u.test(text) && /\s|^\p{Lu}/u.test(text)) return words(text, `its ${attribute} attribute`, true);
    }
    const image = el.querySelector("img");
    const twin = image === null ? null : wordsFromTwin(image);
    if (twin !== null) return twin;
    // A logo that leads to the front page is better named by where it goes than by its file.
    const goesHome = el.localName === "a" && URL.canParse((el as HTMLAnchorElement).href) && isHome(new URL((el as HTMLAnchorElement).href));
    return wordsFromIcon(el)
      ?? (goesHome ? wordsFromAddress(el) : null)
      ?? (image === null ? null : wordsFromFile((image as HTMLImageElement).currentSrc || image.getAttribute("src") || ""))
      ?? (el.localName === "a" ? wordsFromAddress(el) : null)
      ?? wordsFromCode(el.getAttribute("data-testid") ?? el.id, "its id in the code")
      ?? (el.classList.length === 1 ? wordsFromCode(el.className.toString(), `its class name in the code (${el.className.toString()})`) : null)
      ?? ((el as HTMLButtonElement).type === "submit" && (el as HTMLButtonElement).form != null
        ? words((el as HTMLButtonElement).form?.querySelector('[type="search"], [name="q"], [name="search"]') == null ? "Submit" : "Search", "the form it sends", true) : null);
  };

  /** The words for a picture; empty text means it only repeats what is next to it. */
  const altFor = (img: Element): { alt: string; words: Words | null } | null => {
    const control = img.closest("a[href], button, [role='button'], [role='link']");
    if (control !== null) {
      if (tools.nameOf(control) !== "") return { alt: "", words: null };
      const found = wordsForControl(control);
      return found === null ? null : { alt: found.text, words: found };
    }
    const box = img.getBoundingClientRect();
    if (box.width <= 3 || box.height <= 3) return { alt: "", words: null };
    const src = img.getAttribute("src") ?? "";
    const file = src.startsWith("data:") ? "" : (src.split(/[?#]/)[0]?.split("/").at(-1) ?? "").toLowerCase();
    const silent = (from: string): { alt: string; words: Words } => ({ alt: "", words: { text: "", from, guessed: true } });
    if (/(^|[^a-z])(border|spacer|blank|pixel|transparent|shadow|corner|divider|separator|bullet|background|gradient|pattern|decoration|decorative)s?([^a-z]|$)/.test(file)) {
      return silent(`the file name (${file.slice(0, 60)}), which sounds like decoration`);
    }
    if (box.width <= 12 || box.height <= 12) return silent("its size, which is too small to show anything");
    const caption = img.closest("figure")?.querySelector("figcaption") ?? null;
    let heading: Element | null = null;
    // A heading in the same card describes the picture; the page's own title does not.
    for (let node = img.parentElement, level = 0; node !== null && !["main", "body"].includes(node.localName) && level < 4; node = node.parentElement, level += 1) {
      if (node.querySelectorAll("img").length > 1 || node.querySelector("h1") !== null) break;
      const headings = node.querySelectorAll("h2, h3, h4, h5, h6");
      if (headings.length === 1) heading = headings[0] ?? null;
      if (headings.length > 0) break;
    }
    const hints = `${src} ${img.className} ${img.id}`;
    const title = document.querySelectorAll("h1").length === 1 && /product|hero|cover|featured|recipe/i.test(hints) ? document.querySelector("h1") : null;
    const found = wordsFromTwin(img)
      ?? words(img.getAttribute("title") ?? "", "its tooltip", false)
      ?? (caption === null ? null : words(tools.textOf(caption), "its caption", true))
      ?? (heading === null ? null : words(tools.textOf(heading), "the heading next to it", true))
      ?? (title === null ? null : words(tools.textOf(title), "the page's title", true))
      ?? wordsFromFile((img as HTMLImageElement).currentSrc || src);
    return found === null ? null : { alt: found.text, words: found };
  };

  const FIELDS = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), select, textarea, [role="textbox"], [role="combobox"], [role="searchbox"], [role="listbox"], [role="spinbutton"], [role="slider"]';

  interface Visible {
    text: string;
    /** Null when the words have no element of their own. */
    element: Element | null;
    guessed: boolean;
  }
  /** A label that is there, but belongs to no field. */
  const isLoose = (label: Element): boolean => label.localName === "label" && (label as HTMLLabelElement).control === null && /\p{L}/u.test(tools.textOf(label));

  const isVisibleText = (text: Text): boolean => {
    const parent = text.parentElement;
    return parent !== null && (text.data.match(/\p{L}/gu)?.length ?? 0) >= 2 && parent.checkVisibility({ visibilityProperty: true })
      && parent.closest("button, a, option, script, style, noscript, textarea") === null;
  };

  /** In a row of fields with words between them, the words for this one. Null when that is not clear. */
  const labelInRow = (field: Element, row: Element): Element | Text | null => {
    const all: (Element | Text)[] = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node instanceof Element ? node.matches(FIELDS) || isLoose(node) : isVisibleText(node as Text)) all.push(node as Element | Text);
    }
    const isField = (item: Element | Text | undefined): boolean => item instanceof Element && item.matches(FIELDS);
    const pick = (items: (Element | Text)[]): Element | Text | null => {
      const order = items.map((item) => (isField(item) ? "f" : "t")).join("");
      const at = items.indexOf(field);
      const isChoice = ["checkbox", "radio"].includes((field as HTMLInputElement).type);
      if (/^(tf)+$/.test(order)) return items[at - 1] ?? null;
      // "Which size?" comes before the first answer.
      return /^(ft)+$/.test(order) || (isChoice && /^t(ft)+$/.test(order)) ? items[at + 1] ?? null : null;
    };
    return pick(all.filter((item) => item instanceof Element)) ?? pick(all.filter((item) => isField(item) || item instanceof Text));
  };

  const visibleLabelOf = (field: Element): Visible | null => {
    const visible = (found: Element | Text, guessed: boolean): Visible | null => {
      const element = found instanceof Element ? found : found.parentElement;
      const own = element === null || element.querySelector(FIELDS) !== null ? null : element;
      const text = own === null ? found.textContent ?? "" : tools.textOf(own);
      return text.trim().length > 80 ? null : { text, element: own, guessed };
    };
    for (let node = field.parentElement, level = 0; node !== null && node !== document.body && level < 5; node = node.parentElement, level += 1) {
      if (node.querySelectorAll(FIELDS).length > 1) {
        const found = labelInRow(field, node);
        return found === null ? null : visible(found, found instanceof Text);
      }
      const loose = Array.from(node.querySelectorAll("label")).filter(isLoose);
      if (loose.length === 1 && loose[0] !== undefined) return visible(loose[0], false);
      const texts: Text[] = [];
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) if (isVisibleText(walker.currentNode as Text) && !field.contains(walker.currentNode)) texts.push(walker.currentNode as Text);
      const before = texts.filter((text) => (field.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_PRECEDING) !== 0).at(-1);
      const choice = ["checkbox", "radio"].includes((field as HTMLInputElement).type);
      const text = choice ? texts.find((entry) => entry !== before) ?? before : before;
      if (text !== undefined) return visible(text, false);
    }
    return null;
  };

  const newId = (text: string): string => {
    const slug = text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "label";
    let id = `${slug}-label`;
    for (let n = 2; document.getElementById(id) !== null; n += 1) id = `${slug}-label-${n}`;
    return id;
  };

  // ------------------------------------------------------------- proposals

  const areaOf = (el: Element): number => {
    const { width, height } = el.getBoundingClientRect();
    return width * height;
  };

  const mainContent = (): Element | null => {
    const named = Array.from(document.querySelectorAll('#main, #content, #main-content, #maincontent, #primary, [id$="-content"], .main, .main-content, .content, article'))
      .filter((el) => tools.isRendered(el) && el.closest("header, footer, nav, aside") === null);
    const best = named.sort((a, b) => areaOf(b) - areaOf(a))[0];
    if (best !== undefined && (best.textContent ?? "").trim().length > (document.body.textContent ?? "").trim().length * 0.3) return best;
    // Otherwise go down to the block that holds most of the text, but not all of it.
    const textIn = (el: Element): number => (el instanceof HTMLElement ? el.innerText : "").trim().length;
    const whole = textIn(document.body);
    let node: Element = document.body;
    for (;;) {
      const size = textIn(node);
      const inner: Element | undefined = Array.from(node.children).find((child) =>
        ["div", "section", "article", "center"].includes(child.localName) && tools.isRendered(child) && textIn(child) > size * 0.7);
      if (inner === undefined) return null;
      node = inner;
      if (textIn(node) < whole * 0.97) return node;
    }
  };

  /** Every aria- attribute the rule complains about, as long as the element has it. */
  const namedAttributes = (el: Element, data: unknown[]): string[] =>
    [...new Set((JSON.stringify(data) ?? "").match(/aria-[a-z]+/g) ?? [])].filter((name) => el.hasAttribute(name));

  const label = (el: Element, found: Words | null): Omit<Proposal, "rule" | "id"> | null =>
    found === null ? null : { changes: [{ id: tools.idOf(el), set: { "aria-label": found.text } }], words: found };
  const set = (el: Element, attributes: Record<string, string | null>, from: Words | null = null): Omit<Proposal, "rule" | "id"> =>
    ({ changes: [{ id: tools.idOf(el), set: attributes }], words: from });

  const nameControl = (el: Element): Omit<Proposal, "rule" | "id"> | null => {
    // A link or button that is only a picture is named by describing the picture.
    const image = el.querySelector("img:not([alt]), img[alt='']");
    const found = wordsForControl(el);
    return image !== null && found !== null && (el.textContent ?? "").trim() === "" ? set(image, { alt: found.text }, found) : label(el, found);
  };

  const describePicture = (el: Element): Omit<Proposal, "rule" | "id"> | null => {
    const found = altFor(el);
    return found === null ? null : set(el, { alt: found.alt }, found.words);
  };

  /** "Choose a country" as the first option of a drop-down says what it is for. */
  const wordsFromPrompt = (el: Element): Words | null => {
    const [first, second] = el.localName === "select" ? Array.from((el as HTMLSelectElement).options) : [];
    if (first === undefined) return null;
    // A list that counts from zero starts with an answer, unless its words ask for one.
    const asks = /^\W*(please\b|choose\b|select\b|pick\b)|^\s*[-–—]|(…|\.\.\.|:)\s*$/i.test(first.text);
    const isPrompt = first.disabled || ["", "#"].includes(first.value) || (["0", "-1"].includes(first.value) && asks) || (!first.hasAttribute("value") && second?.hasAttribute("value") === true);
    const text = first.text.replace(/^[^\p{L}]+|[^\p{L})]+$/gu, "").replace(/^(please )?(choose|select|pick)\b( (a|an|your|the|one|from))*\s*/i, "");
    return isPrompt && text.length > 2 ? words(text.charAt(0).toUpperCase() + text.slice(1), "its first option", true) : null;
  };

  const nameField = (el: Element): Omit<Proposal, "rule" | "id"> | null => {
    const visible = visibleLabelOf(el);
    const seen = visible === null ? null : words(visible.text, "the words next to it", visible.guessed);
    if (visible !== null && seen !== null) {
      if (visible.element === null) return label(el, seen);
      if (isLoose(visible.element)) {
        const id = el.id || newId(seen.text).replace(/-label/, "-field");
        return { changes: [{ id: tools.idOf(visible.element), set: { for: id } }, ...(el.id === "" ? [{ id: tools.idOf(el), set: { id } }] : [])], words: seen };
      }
      const id = visible.element.id || newId(seen.text);
      return { changes: [...(visible.element.id === "" ? [{ id: tools.idOf(visible.element), set: { id } }] : []), { id: tools.idOf(el), set: { "aria-labelledby": id } }], words: seen };
    }
    const { form } = el as HTMLInputElement;
    const buttons = form == null || form.querySelectorAll(FIELDS).length !== 1 ? [] : Array.from(form.querySelectorAll("button, input[type='submit']")).map((button) => tools.nameOf(button));
    const type = el.getAttribute("type") ?? "";
    const name = el.getAttribute("name") ?? "";
    const value = el.getAttribute("value") ?? "";
    // Answers to one question share a name, which says nothing about any of them.
    const isAnswer = type === "radio" || (type === "checkbox" && name !== "" && document.getElementsByName(name).length > 1);
    return label(el, wordsFromPrompt(el) ?? words(buttons.length === 1 ? buttons[0] ?? "" : "", "the button next to it", true)
      ?? (isAnswer ? words(humanize(value), `its value in the code (${value})`, true) : words(humanize(name), `its name in the code (${name})`, true))
      ?? words(humanize(el.id), `its id in the code (${el.id})`, true)
      ?? words(["email", "search", "password", "date", "time"].includes(type) ? type.charAt(0).toUpperCase() + type.slice(1) : type === "tel" ? "Phone number" : "", "its type", true));
  };

  const headings = (): Element[] => Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6, [role='heading']"))
    .filter((el) => el.checkVisibility() && el.closest('[aria-hidden="true"]') === null);
  const levelOf = (el: Element): number => Number(el.getAttribute("aria-level") ?? (/^h[1-6]$/.test(el.localName) ? el.localName.slice(1) : 2));

  const propose = (failing: FailingNode[], language: string | null): Proposal[] => {
    const byRule = (rule: string, el: Element, data: unknown[]): (Omit<Proposal, "rule" | "id"> | null)[] => {
      switch (rule) {
        case "image-alt": case "image-redundant-alt":
          return [rule === "image-alt" ? describePicture(el) : set(el, { alt: "" })];
        case "button-name": case "link-name": case "aria-command-name": case "summary-name": case "aria-toggle-field-name": case "aria-tab-name":
          return [nameControl(el)];
        case "input-button-name": return [set(el, { value: "Submit" }, words("Submit", "its type", true))];
        case "input-image-alt": case "area-alt": {
          const found = wordsForControl(el) ?? wordsFromFile(el.getAttribute("src") ?? "") ?? wordsFromAddress(el);
          return [found === null ? null : set(el, { alt: found.text }, found)];
        }
        case "svg-img-alt": case "role-img-alt": return [label(el, wordsFromIcon(el) ?? words(humanize(el.id), "its id in the code", true))];
        case "label": case "select-name": case "aria-input-field-name": return [nameField(el)];
        case "aria-dialog-name": {
          const heading = el.querySelector("h1, h2, h3, h4, h5, h6, [role='heading']");
          const found = heading === null ? null : words(tools.textOf(heading), "its own heading", false);
          if (heading === null || found === null) return [null];
          const id = heading.id || newId(found.text).replace(/-label/, "-title");
          return [{ changes: [...(heading.id === "" ? [{ id: tools.idOf(heading), set: { id } }] : []), { id: tools.idOf(el), set: { "aria-labelledby": id } }], words: found }];
        }
        case "html-has-lang": case "html-lang-valid": case "html-xml-lang-mismatch":
          return [language === null ? null : set(el, { lang: language, ...(el.hasAttribute("xml:lang") ? { "xml:lang": language } : {}) }, words(language, "the language the text is written in", false))];
        case "valid-lang": return [set(el, { lang: null })];
        case "document-title": {
          const heading = document.querySelector("h1, h2");
          const found = words(document.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "", "the title it uses when shared", false)
            ?? (heading === null ? null : words(tools.textOf(heading), "its first heading", false));
          return [found === null ? null : set(document.documentElement, { "#title": found.text }, found)];
        }
        case "frame-title": case "frame-title-unique": {
          let host = "";
          try {
            host = new URL((el as HTMLIFrameElement).src, document.baseURI).host.replace(/^www\./, "");
          } catch { /* an iframe without an address */ }
          const kinds: [RegExp, string][] = [[/youtu/, "YouTube video"], [/vimeo/, "Vimeo video"], [/google\.[a-z.]+\/maps|maps\.google/, "Map"], [/spotify/, "Spotify player"], [/soundcloud/, "SoundCloud player"], [/calendly/, "Calendar"], [/recaptcha/, "reCAPTCHA"]];
          const inside = (el as HTMLIFrameElement).contentDocument?.title ?? "";
          const kind = kinds.find(([pattern]) => pattern.test((el as HTMLIFrameElement).src))?.[1] ?? "";
          const found = words(inside, "the title of the page inside it", false) ?? words(kind, `the site it shows (${host})`, true)
            ?? words(humanize(el.getAttribute("name") || el.id), "its name in the code", true) ?? words(host && `Content from ${host}`, "the site it shows", true);
          return [found === null ? null : set(el, { title: found.text }, found)];
        }
        case "meta-viewport": case "meta-viewport-large": {
          const content = (el.getAttribute("content") ?? "").split(/[,;]/).map((part) => part.trim()).filter((part) => part !== "" && !/^(user-scalable|maximum-scale|minimum-scale)\s*=/i.test(part));
          return [set(el, { content: content.join(", ") || "width=device-width, initial-scale=1" })];
        }
        case "tabindex": return [set(el, { tabindex: "0" })];
        case "scrollable-region-focusable": return [set(el, { tabindex: "0" })];
        case "aria-hidden-focus": {
          const inside = [el, ...Array.from(el.querySelectorAll("*"))].filter((node) => (node as HTMLElement).tabIndex >= 0 && !node.matches(":disabled"));
          return [inside.length === 0 ? null : { changes: inside.map((node) => ({ id: tools.idOf(node), set: { tabindex: "-1" } })), words: null }];
        }
        case "aria-hidden-body": return [set(el, { "aria-hidden": null })];
        case "aria-allowed-attr": case "aria-prohibited-attr": case "aria-valid-attr": case "aria-valid-attr-value": case "aria-conditional-attr": case "aria-braille-equivalent": {
          const names = namedAttributes(el, data);
          return [names.length === 0 ? null : set(el, Object.fromEntries(names.map((name) => [name, null])))];
        }
        case "aria-roles": case "aria-allowed-role": case "aria-deprecated-role": case "presentation-role-conflict": return [set(el, { role: null })];
        case "label-content-name-mismatch": {
          const text = tools.textOf(el);
          return [set(el, { "aria-label": `${text} – ${el.getAttribute("aria-label") ?? ""}` }, words(text, "the words people see on it", false))];
        }
        case "autocomplete-valid": {
          const type = el.getAttribute("type") ?? "";
          const value = type === "email" ? "email" : type === "tel" ? "tel" : null;
          return [set(el, { autocomplete: value })];
        }
        case "listitem": {
          const parent = el.parentElement;
          return [parent !== null && Array.from(parent.children).every((child) => child.localName === "li") ? set(parent, { role: "list" }) : null];
        }
        case "landmark-one-main": {
          const main = mainContent();
          return [main === null ? null : set(main, { role: "main" })];
        }
        case "page-has-heading-one": {
          const first = headings()[0];
          if (first !== undefined && /^h[1-6]$/.test(first.localName)) return [set(first, { "aria-level": "1" })];
          return [null];
        }
        case "heading-order": {
          // Move this heading, and those that belong under it, up by the levels it skips.
          const all = headings();
          const at = all.indexOf(el);
          const previous = all[at - 1];
          if (at < 1 || previous === undefined) return [null];
          const shift = levelOf(el) - (levelOf(previous) + 1);
          if (shift <= 0) return [null];
          const group: Element[] = [];
          for (const heading of all.slice(at)) {
            if (levelOf(heading) <= levelOf(previous)) break;
            group.push(heading);
          }
          const moved = group.map((heading) => ({ heading, level: Math.max(levelOf(previous) + 1, levelOf(heading) - shift) })).filter(({ heading, level }) => level !== levelOf(heading));
          return [{ changes: moved.map(({ heading, level }) => ({ id: tools.idOf(heading), set: { "aria-level": String(level) } })), words: null }];
        }
        default: return [null];
      }
    };
    return failing.flatMap(({ rule, id, data }) => {
      const el = tools.byId(id);
      if (el === null) return [];
      return byRule(rule, el, data).flatMap((proposal) => (proposal === null ? [] : [{ rule, id, ...proposal }]));
    });
  };

  // ------------------------------------------------------ making the changes

  /** The attributes of every element as they were before the first change. */
  const originals = new Map<number, Record<string, string>>();
  let originalTitle: string | null = null;

  const original = (id: number): Record<string, string> | null => {
    const el = tools.byId(id);
    const known = originals.get(id) ?? (el === null ? null : tools.attributesOf(el));
    if (known !== null) originals.set(id, known);
    return known;
  };

  const change = (el: Element, name: string, value: string | null): void => {
    if (value === null) el.removeAttribute(name);
    // A strict content security policy refuses a style attribute, but not this.
    else if (name === "style") (el as HTMLElement).style.cssText = value;
    else el.setAttribute(name, value);
  };

  const apply = ({ changes }: Proposal): void => {
    for (const { id, set: attributes } of changes) {
      const el = tools.byId(id);
      if (el === null) continue;
      original(id);
      for (const [name, value] of Object.entries(attributes)) {
        if (name === "#title") {
          originalTitle ??= document.title;
          document.title = value ?? "";
        } else change(el, name, value);
      }
    }
  };

  const revert = ({ changes }: Proposal): void => {
    for (const { id, set: attributes } of changes) {
      const el = tools.byId(id);
      const before = originals.get(id);
      if (el === null || before === undefined) continue;
      for (const name of Object.keys(attributes)) {
        if (name === "#title") document.title = originalTitle ?? "";
        else change(el, name, before[name] ?? null);
      }
    }
  };

  const show = ({ changes, words: added }: Proposal): Omit<FixEdit, "heard">[] => changes.flatMap(({ id, set: attributes }, index): Omit<FixEdit, "heard">[] => {
    const el = tools.byId(id);
    const before = original(id);
    if (el === null || before === null) return [];
    const last = index === changes.length - 1;
    if (attributes["#title"] !== undefined) return [{ selector: "title", before: `<title>${originalTitle ?? ""}</title>`, after: `<title>${attributes["#title"]}</title>`, around: null, words: added }];
    const after = Object.fromEntries(Object.entries({ ...before, ...attributes }).flatMap(([name, value]) => (value === null ? [] : [[name, value]])));
    return [{ selector: tools.selectorOf(el), before: tools.tagOf(el.localName, before), after: tools.tagOf(el.localName, after), around: tools.aroundOf(el), words: last ? added : null }];
  });

  // -------------------------------------------------------------- selectors

  const usableClass = (name: string): boolean => /^[a-z][a-z0-9_-]*$/i.test(name) && !/\d{3,}|^(css|sc|jsx|svelte)-|__[a-z0-9]{5,}$|[A-Z].*[a-z].*\d/.test(name);

  const selectorFor = (ids: number[]): string | null => {
    const elements = ids.map((id) => tools.byId(id)).filter((el): el is Element => el !== null);
    const wanted = new Set(elements);
    const onlyWanted = (selector: string): boolean => Array.from(document.querySelectorAll(selector)).every((el) => wanted.has(el));
    const chosen: string[] = [];
    let left = elements;
    while (left.length > 0) {
      const [el] = left as [Element];
      const classes = Array.from(el.classList).filter(usableClass).map((name) => `.${CSS.escape(name)}`);
      const parent = el.parentElement;
      const parentClasses = parent === null ? [] : Array.from(parent.classList).filter(usableClass).map((name) => `.${CSS.escape(name)}`);
      const options = [...classes, ...classes.map((name) => `${el.localName}${name}`), ...(classes.length > 1 ? [classes.join("")] : []), ...parentClasses.map((name) => `${name} > ${el.localName}${classes[0] ?? ""}`)];
      const best = options.filter(onlyWanted).map((selector) => ({ selector, count: left.filter((other) => other.matches(selector)).length })).sort((a, b) => b.count - a.count)[0]
        ?? { selector: tools.selectorOf(el), count: 1 };
      if (best.selector.includes(" >>> ")) return null; // Styles outside a component do not reach into it.
      chosen.push(best.selector);
      if (chosen.length > 12) return null;
      left = left.filter((other) => other !== el && !other.matches(best.selector));
    }
    return chosen.join(",\n");
  };

  const looseSelectorFor = (ids: number[]): string => {
    const all = ids.flatMap((id) => {
      const el = tools.byId(id);
      if (el === null) return [];
      const holder = el.parentElement?.closest("p, li, td, dd, blockquote, figcaption") ?? null;
      let scope = "";
      for (let node = holder ?? el.parentElement; node !== null && node !== document.body && scope === ""; node = node.parentElement) {
        const name = Array.from(node.classList).find(usableClass);
        const own = name !== undefined ? `.${CSS.escape(name)}` : tools.selectorOf(node).startsWith("#") && !tools.selectorOf(node).includes(" ") ? tools.selectorOf(node) : "";
        scope = own === "" ? "" : node === holder ? own : `${own}${holder === null ? "" : ` ${holder.localName}`}`;
      }
      return [`${scope || (holder?.localName ?? "main")} ${el.localName}`];
    });
    return [...new Set(all)].join(",\n");
  };

  const nearest = (id: number, candidates: number[]): number[] => {
    const el = tools.byId(id);
    if (el === null) return [];
    const distances = candidates.map((candidate) => {
      const other = tools.byId(candidate);
      if (other === null) return Infinity;
      if (other === el) return 0;
      let steps = 1;
      for (let node = el.parentElement; node !== null; node = node.parentElement, steps += 1) if (node === other) return steps;
      steps = 1;
      for (let node = other.parentElement; node !== null; node = node.parentElement, steps += 1) if (node === el) return steps;
      return Infinity;
    });
    const closest = Math.min(...distances);
    return closest === Infinity ? [] : candidates.filter((_, index) => distances[index] === closest);
  };

  const ownColorOf: FixTools["ownColorOf"] = (id) => {
    for (let node = tools.byId(id), level = 0; node !== null; node = node.parentElement, level += 1) {
      if ((node as HTMLElement).style?.color) return { id: tools.idOf(node), level, attribute: "style" };
      if (node.localName === "font" && node.hasAttribute("color")) return { id: tools.idOf(node), level, attribute: "color" };
    }
    return null;
  };

  const recolor: FixTools["recolor"] = (id, attribute, color) => {
    if (attribute === "color") return { id, set: { color } };
    const style = tools.byId(id)?.getAttribute("style") ?? "";
    const last = Array.from(style.matchAll(/(?:^|;)\s*color\s*:\s*/gi)).at(-1);
    const start = last === undefined ? style.length : last.index + last[0].length;
    return { id, set: { style: `${style.slice(0, start)}${style.slice(start).replace(/^[^;!]*?(?=\s*(?:[;!]|$))/, color)}` } };
  };

  // ------------------------------------------------------- running the rules

  const failing = async (): Promise<FailingNode[]> => {
    const { axe } = window as unknown as { axe: { run: (context: unknown, options: Record<string, unknown>) => Promise<AxeResults> } };
    const results = await axe.run(document, { elementRef: true, resultTypes: ["violations"], timeout: 30_000, frameWaitTime: 5000 });
    return results.violations.flatMap((violation) => violation.nodes.flatMap((node: NodeResult) => {
      const el = (node as NodeResult & { element?: Element }).element ?? tools.find(node.target.flat().map(String).join(" >>> "));
      if (el == null || tools.isFalseAlarm(violation.id, el)) return [];
      return [{ rule: violation.id, id: tools.idOf(el), data: [...node.any, ...node.all, ...node.none].map((check) => (check.data ?? null) as unknown) }];
    }));
  };

  Object.defineProperty(window, "__a11yforgeFixes", {
    value: { failing, propose, apply, revert, show, selectorFor, looseSelectorFor, ownColorOf, recolor, nearest } satisfies FixTools,
    enumerable: false,
  });
}
