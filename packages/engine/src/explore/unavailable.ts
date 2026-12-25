/** Whether the browser wants to save what is there, instead of showing it. */
export function isDownload(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Download is starting");
}

/** Why no page came at all, from what the browser says about it. */
export function whyNotOpened(error: unknown, url: string, isPartial = false): string {
  const reason = error instanceof Error ? error.message : "";
  if (isPartial) return `${url} did not finish loading in time, so it was not checked.`;
  if (error instanceof Error && error.name === "TimeoutError") return `${url} took too long to open. Try again later.`;
  if (reason.includes("ERR_CONNECTION_REFUSED")) return `Nothing answers at ${url}. Check the address, and whether the site is running.`;
  if (reason.includes("ERR_CERT_")) return `Browsers do not trust the security certificate of ${new URL(url).host}, so ${url} was not opened. Try again when the certificate is valid.`;
  if (reason.includes("ERR_TOO_MANY_REDIRECTS")) return `${url} keeps sending the browser somewhere else, so no page opened.`;
  if (isDownload(error)) return `${url} is a file to download, not a web page.`;
  return `${url} did not open. The site may be down, or it may turn away automated browsers.`;
}

/**
 * The same address without encryption, for a site that may not have any. People
 * rarely type which one it is, and a site on their own computer often has none.
 */
export function withoutEncryption(error: unknown, url: string): string | null {
  const didAnswer = isDownload(error) || (error instanceof Error && /ERR_CERT_|ERR_TOO_MANY_REDIRECTS/.test(error.message));
  return url.startsWith("https:") && !didAnswer ? url.replace(/^https:/, "http:") : null;
}

/** Why a page that answered with an error could not be checked, in words for the person who asked. */
export function whyUnavailable(status: number, url: string): string {
  if (status === 401) return `${url} asks for a user name and password, and this check does not sign in.`;
  if (status === 403) return `The site did not let our browser open ${url} (error 403). Some sites turn away automated browsers.`;
  if (status === 404 || status === 410) return `There is no page at ${url} (error ${status}).`;
  if (status === 429) return `The site gets too many visits from here to show ${url} (error 429). Try again later.`;
  if (status >= 500) return `The site has a problem of its own: ${url} answers with error ${status}. Try again later.`;
  return `${url} answers with error ${status}, so there was nothing to check.`;
}

const REFUSALS = [
  /you(?:'ve| have) been blocked|(?:access|request)(?: to this page)?(?: has been| was)? (?:blocked|denied|unsuccessful)/i,
  /(?<!\bi(?:'m| am) )not a (?:ro)?bot\b|you(?:'re| are| were) (?:a )?(?:human|(?:ro)?bot)\b|are you (?:a )?(?:human|(?:ro)?bot)\b/i,
  /unusual traffic|checking your browser|pardon our interruption/i,
];

/**
 * What a page says that turns automated browsers away, although it answers as
 * if all was well. Null for every other page. Such pages say little more than
 * that, and ask for one thing at most.
 */
export function refusalIn({ title, text, fields }: { title: string; text: string; fields: number }): string | null {
  if (text.length > 1000 || fields > 1) return null;
  const sentences = [...text.split(/\n|(?<=[.!?])\s/), title].map((sentence) => sentence.trim());
  return sentences.find((sentence) => REFUSALS.some((refusal) => refusal.test(sentence.replaceAll("\u2019", "'")))) ?? null;
}

/** What `refusalIn` needs to know. Runs inside the page. */
export function snapshotFewWords(): { title: string; text: string; fields: number } {
  const fields = document.querySelectorAll('input:not([type="hidden"], [type="checkbox"], [type="submit"], [type="button"]), select, textarea').length;
  return { title: document.title, text: document.body.innerText.trim(), fields };
}
