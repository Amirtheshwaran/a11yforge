import type { BrowserContext, Page } from "playwright";
import { waitForStablePage } from "./surface.js";

/**
 * A second tab on the same address, for checks that have to press things.
 *
 * Once the page has loaded, the tab may only read: requests that send data,
 * and any attempt to go to another page or open a window, are refused. What a
 * press changes on screen disappears with the tab.
 */
export async function openPracticeTab(context: BrowserContext, url: string, timeoutMs: number): Promise<Page> {
  const tab = await context.newPage();
  try {
    // A pop-up's first request cannot be intercepted from here, so none may open.
    await tab.addInitScript(() => {
      window.open = () => null;
      window.print = () => undefined;
    });
    await tab.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    await waitForStablePage(tab, timeoutMs);
    await tab.route("**/*", async (route) => {
      const request = route.request();
      const sendsData = !["GET", "HEAD"].includes(request.method());
      const leavesPage = request.isNavigationRequest() && request.frame() === tab.mainFrame();
      // "aborted" keeps the current page open; other errors would replace it.
      if (sendsData || leavesPage) await route.abort("aborted").catch(() => undefined);
      else await route.fallback();
    });
    return tab;
  } catch (error) {
    await tab.close().catch(() => undefined);
    throw error;
  }
}
