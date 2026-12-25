/** Why a page that answered with an error could not be checked, in words for the person who asked. */
export function whyUnavailable(status: number, url: string): string {
  if (status === 401) return `${url} asks for a user name and password, and this check does not sign in.`;
  if (status === 403) return `The site did not let our browser open ${url} (error 403). Some sites turn away automated browsers.`;
  if (status === 404 || status === 410) return `There is no page at ${url} (error ${status}).`;
  if (status === 429) return `The site gets too many visits from here to show ${url} (error 429). Try again later.`;
  if (status >= 500) return `The site has a problem of its own: ${url} answers with error ${status}. Try again later.`;
  return `${url} answers with error ${status}, so there was nothing to check.`;
}
