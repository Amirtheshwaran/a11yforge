import type { Page } from "playwright";
import { PageSurfaceSchema, type PageSurface } from "@a11yforge/shared";

/**
 * What a page offers to test: how many controls, dialogs, tabs and expandable
 * sections it has. Read from the live page without pressing anything.
 */

/** Runs inside the page. */
function readPageSurface(): Pick<PageSurface, "title" | "headings" | "linkCount" | "buttonCount" | "dialogCount" | "tabCount" | "disclosureCount" | "keyboardOrderSize"> {
  const tools = window.__a11yforge;
  const count = (selector: string): number => tools.queryAll(selector).length;
  return {
    title: document.title.trim().slice(0, 200),
    headings: tools.queryAll("h1, h2, h3, h4, h5, h6").slice(0, 100).map((el) => ({ level: Number(el.localName.slice(1)), name: tools.textOf(el) })),
    linkCount: count("a[href]"),
    buttonCount: count('button, input[type="button"], input[type="submit"], [role="button"]'),
    dialogCount: tools.openDialogs().length,
    tabCount: count('[role="tablist"] [role="tab"]'),
    disclosureCount: count("[aria-expanded]"),
    keyboardOrderSize: tools.tabStops().length,
  };
}

/**
 * Collect raw hrefs (resolved to absolute URLs) from the live page. Those in
 * its menu and content come first, because they say best what the site is
 * about. Notices about cookies and the like are usually outside of both. The
 * same page in other languages comes last.
 */
export function snapshotAbsoluteLinks(): string[] {
  const MAX_LINKS_RETURNED = 500;
  const languageOf = (tag: string | null): string => (tag ?? "").toLowerCase().split("-")[0] ?? "";
  const pageLanguage = languageOf(document.documentElement.getAttribute("lang"));
  const placeOf = (link: Element): number => {
    const language = languageOf(link.getAttribute("hreflang"));
    if (language !== "" && pageLanguage !== "" && language !== pageLanguage) return 2;
    return link.closest('header, nav, main, [role="banner"], [role="navigation"], [role="main"]') === null ? 1 : 0;
  };
  const hrefs = Array.from(document.querySelectorAll("a[href]"))
    .map((anchor) => ({ href: anchor.getAttribute("href") ?? "", place: placeOf(anchor) }))
    .sort((one, other) => one.place - other.place)
    .map(({ href }) => href)
    .filter((href) => href !== "" && !href.startsWith("#"));
  const absolute: string[] = [];
  for (const href of hrefs.slice(0, MAX_LINKS_RETURNED)) {
    try {
      absolute.push(new URL(href, document.baseURI).toString());
    } catch {
      /* skip unresolvable hrefs — they are not navigable targets */
    }
  }
  return [...new Set(absolute)];
}

const DOWNLOAD_EXTENSIONS = [
  ".pdf", ".zip", ".tar", ".gz", ".rar", ".7z", ".exe", ".dmg",
  ".pkg", ".msi", ".apk", ".csv", ".xls", ".xlsx", ".doc", ".docx",
  ".ppt", ".pptx", ".mp3", ".mp4", ".avi", ".mov", ".wmv", ".ogg",
  ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".woff", ".woff2",
];

const siteOf = ({ host }: URL): string => host.replace(/^www\./, "");
const pathOf = ({ pathname, search }: URL): string => `${pathname.replace(/\/$/, "")}${search}`;

/** Whether two addresses belong to one site, with or without www, with http or https. */
export function isSameSite(one: string, other: string): boolean {
  return siteOf(new URL(one)) === siteOf(new URL(other));
}

/** Whether two addresses are the same page, written in different ways. */
export function isSamePage(one: string, other: string): boolean {
  return isSameSite(one, other) && pathOf(new URL(one)) === pathOf(new URL(other));
}

/**
 * Keep only http(s) pages of the given site: drops mailto/tel/javascript,
 * links to other sites, and links to files. Pure string/URL work — no browser
 * assumptions.
 */
export function filterNavigableSameSiteLinks(hrefs: string[], site: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const href of hrefs) {
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    if (!isSameSite(href, site)) continue;
    const path = parsed.pathname.toLowerCase();
    if (DOWNLOAD_EXTENSIONS.some((ext) => path.endsWith(ext))) continue;
    parsed.hash = "";
    const normalized = parsed.toString();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

/** Wait for a stable, usable page: loaded document plus settled content. */
export async function waitForStablePage(
  page: Page,
  navigationTimeoutMs: number,
): Promise<void> {
  await page.waitForLoadState("domcontentloaded", { timeout: navigationTimeoutMs });
  await page.waitForFunction(() => document.readyState === "complete", null, {
    timeout: navigationTimeoutMs,
  }).catch(() => {
    /* slow pages still get scanned — readiness is best-effort */
  });
  await page.waitForTimeout(750);
}

export async function collectPageSurface(page: Page, pageUrl: string, finalUrl: string): Promise<PageSurface> {
  return PageSurfaceSchema.parse({ pageUrl, finalUrl, ...(await page.evaluate(readPageSurface)) });
}
