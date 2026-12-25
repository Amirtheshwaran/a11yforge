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

/** Collect raw hrefs (resolved to absolute URLs) from the live page. */
export function snapshotAbsoluteLinks(): string[] {
  const MAX_LINKS_RETURNED = 500;
  const hrefs = Array.from(document.querySelectorAll("a[href]"))
    .map((anchor) => anchor.getAttribute("href") ?? "")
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

/**
 * Keep only navigable same-origin http(s) page targets: drops mailto/tel/
 * javascript (never absolute http URLs by here), cross-origin links, and
 * file-download links. Pure string/URL work — no browser assumptions.
 */
export function filterNavigableSameOriginLinks(hrefs: string[], origin: string): string[] {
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
    if (parsed.origin !== origin) continue;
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
