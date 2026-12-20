/**
 * The GitHub Pages copy of the site only plays the recorded repair. It has no
 * API: the run is exported to plain files, and controls that need a server are
 * left out. See deploy/static-demo.mjs.
 */
export const STATIC_DEMO = process.env["NEXT_PUBLIC_STATIC_DEMO"] === "1";

/** Prefix for files under public/. Next adds it to links, but not to fetches or images. */
export const BASE_PATH = process.env["NEXT_PUBLIC_BASE_PATH"] ?? "";

export const RUN_LOCALLY_URL = "https://github.com/Amirtheshwaran/a11yforge#run-it";
