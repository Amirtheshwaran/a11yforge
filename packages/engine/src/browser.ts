import { chromium, type Browser, type LaunchOptions } from "playwright";

/** What someone sees who has just set up A11yForge and missed one step. */
export class MissingBrowserError extends Error {
  constructor(cause: unknown) {
    super("The browser that A11yForge works with is not installed yet. Run this once in the A11yForge folder, and try again: pnpm --filter @a11yforge/engine exec playwright install chromium", { cause });
    this.name = "MissingBrowserError";
  }
}

export async function openBrowser(options?: LaunchOptions): Promise<Browser> {
  try {
    return await chromium.launch(options);
  } catch (error) {
    if (error instanceof Error && error.message.includes("Executable doesn't exist")) throw new MissingBrowserError(error);
    throw error;
  }
}
