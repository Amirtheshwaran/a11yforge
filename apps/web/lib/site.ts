/**
 * The GitHub Pages copy of the site shows the finished check and the recorded
 * repair. It has no API: both are saved as plain files, and controls that need
 * a server are left out. See deploy/static-demo.mjs.
 */
export const STATIC_DEMO = process.env["NEXT_PUBLIC_STATIC_DEMO"] === "1";

export const RUN_LOCALLY_URL = "https://github.com/Amirtheshwaran/a11yforge#run-it";

/** What to set up before a model can repair the practice shop. */
export const REPAIR_GUIDE_URL = "https://github.com/Amirtheshwaran/a11yforge#ai-repair";
