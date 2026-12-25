import { fixesCutShort, wordsForBehavior, wordsForRule, type ExplorationFinding, type ExplorationRun, type FixEdit, type Topic } from "@a11yforge/shared";

/**
 * What the results page, the walkthrough and the downloadable list all show:
 * each problem once, however many pages it is on, with what was tried about it.
 */

export type FixStatus = "fixed" | "partly" | "person" | "untried" | "unknown";

/** One change, and the pages it was tried on. */
export interface Change extends FixEdit {
  pages: string[];
}

export interface ProblemFix {
  summary: string;
  changes: Change[];
  /** Styles or script to add. */
  code: string;
  language: "css" | "js";
  causes: string[];
  proof: string[];
  /** Fixing the other problems solves this one too, so there is nothing to change for it. */
  byOthers: boolean;
}

export interface Problem {
  /** Stays the same between scans, so it can be used in a link. */
  id: string;
  number: number;
  /** An axe rule or a behavior check. Empty when an older scan did not say. */
  kind: string;
  topic: Topic | null;
  title: string;
  why: string;
  advice: string;
  severity: ExplorationFinding["severity"];
  wcag: string[];
  /** Recommended, but not something WCAG requires. */
  goodPractice: boolean;
  /** One for each page, the page with most of it first. */
  findings: ExplorationFinding[];
  pages: { url: string; affected: number; fixed: number }[];
  affected: number;
  fixed: number;
  status: FixStatus;
  fix: ProblemFix | null;
  /** The number of an earlier problem that is solved by the same script. */
  sameScriptAs: number | null;
}

/** The scan that ships with the app: a shop of our own, so its address says nothing to a visitor. */
const EXAMPLE = "example";
export const isExample = (run: Pick<ExplorationRun, "runId">): boolean => run.runId === EXAMPLE;

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const siteNameOf = (run: Pick<ExplorationRun, "runId" | "target">): string => (isExample(run) ? "Example: our practice shop" : hostOf(run.target.entryUrl));

export const TOPIC_NAMES: Record<Topic, string> = {
  keyboard: "Keyboard",
  names: "Names and labels",
  media: "Pictures and video",
  reading: "Reading",
  structure: "Page structure",
  code: "Screen reader code",
};

const SEVERITY = ["critical", "serious", "moderate", "minor", "info"] as const;
const rankOf = (severity: ExplorationFinding["severity"]): number => SEVERITY.indexOf(severity);
const plural = (count: number, one: string, several = `${one}s`): string => `${count} ${count === 1 ? one : several}`;
const unique = <T>(items: T[]): T[] => [...new Set(items)];

/** Scans from before fixes existed have no `problem`, but name the rule in the finding's id. */
export function kindOf(finding: Pick<ExplorationFinding, "problem" | "findingId">): string {
  return finding.problem !== "" ? finding.problem : /^page-axe-scan-(.+)-\d+$/.exec(finding.findingId)?.[1] ?? "";
}

const affectedBy = (finding: ExplorationFinding): number =>
  finding.affected > 0 ? finding.affected : Number(/failed on (\d+) element/.exec(finding.whatHappened)?.[1] ?? 1);

/** The page's address without the site, which is the same for all of them. */
export function pageNameOf(pageUrl: string): string {
  let name = pageUrl;
  try {
    const { pathname, search } = new URL(pageUrl);
    name = `${pathname}${search}`;
  } catch { /* show it as it is */ }
  return name.length > 60 ? `${name.slice(0, 59)}…` : name;
}

/** Joins the code of several pages. A rule that has to differ between pages stays with its page. */
function joinCode(findings: ExplorationFinding[]): string {
  const parts = findings.flatMap(({ fix, pageUrl }) => (fix === null || fix.code === "" ? [] : [{ pageUrl, language: fix.language, code: fix.code }]));
  if (parts.some(({ language }) => language === "js")) return unique(parts.map(({ code }) => code)).join("\n\n");
  const blocks = unique(parts.flatMap(({ code }) => code.split("\n\n")));
  const selectors = blocks.map((block) => (block.startsWith("@media") ? block.split("\n", 2).join("\n") : block.split(" {", 1)[0]));
  if (new Set(selectors).size === blocks.length) return blocks.join("\n\n");
  return parts.map(({ pageUrl, code }) => `/* On ${pageNameOf(pageUrl)} */\n${code}`).join("\n\n");
}

function joinFixes(findings: ExplorationFinding[]): ProblemFix | null {
  const fixes = findings.flatMap(({ fix }) => fix ?? []);
  const [first] = fixes;
  if (first === undefined) return null;
  const changes = new Map<string, Change>();
  for (const { fix, pageUrl } of findings) {
    for (const edit of fix?.edits ?? []) {
      const key = `${edit.selector}\n${edit.before}\n${edit.after}`;
      const known = changes.get(key);
      if (known === undefined) changes.set(key, { ...edit, pages: [pageUrl] });
      else if (!known.pages.includes(pageUrl)) known.pages.push(pageUrl);
    }
  }
  const code = joinCode(findings);
  const own = fixes.find((fix) => fix.edits.length > 0 || fix.code !== "") ?? first;
  return {
    summary: own.summary,
    changes: [...changes.values()],
    code,
    language: own.language,
    causes: unique(fixes.map(({ cause }) => cause).filter((cause) => cause !== "")),
    proof: unique(own.proof),
    byOthers: changes.size === 0 && code === "",
  };
}

export function problemsOf(run: Pick<ExplorationRun, "findings" | "limitations">): Problem[] {
  const cutShort = fixesCutShort(run.limitations);
  const groups = new Map<string, ExplorationFinding[]>();
  for (const finding of run.findings) {
    if (finding.category !== "confirmed-failure" && finding.category !== "automated-finding") continue;
    const id = kindOf(finding) || finding.findingId;
    groups.set(id, [...(groups.get(id) ?? []), finding]);
  }
  const problems = [...groups].flatMap(([id, found]): Omit<Problem, "number" | "sameScriptAs">[] => {
    const findings = found.sort((a, b) => affectedBy(b) - affectedBy(a));
    const [first] = findings;
    if (first === undefined) return [];
    const kind = kindOf(first);
    const pages = findings.map((finding) => ({ url: finding.pageUrl, affected: affectedBy(finding), fixed: finding.fix?.fixed ?? 0 }));
    const affected = pages.reduce((sum, page) => sum + page.affected, 0);
    const known = findings.every(({ problem }) => problem !== "");
    const rule = first.category === "automated-finding" ? wordsForRule(kind, affected) : null;
    const proven = findings.filter(({ fix }) => fix?.status === "proven").length;
    return [{
      id, kind, findings, pages, affected,
      topic: rule?.topic ?? wordsForBehavior(kind)?.topic ?? null,
      title: rule?.title ?? first.title,
      why: first.whyItMatters,
      advice: first.advice || rule?.advice || "",
      severity: SEVERITY[Math.min(...findings.map(({ severity }) => rankOf(severity)))] ?? first.severity,
      wcag: unique(findings.flatMap(({ wcag }) => wcag)),
      goodPractice: known && findings.every(({ wcag }) => wcag.length === 0),
      fixed: pages.reduce((sum, page) => sum + page.fixed, 0),
      status: !known ? "unknown" : proven === findings.length ? "fixed" : findings.some(({ fix }) => fix !== null) ? "partly" : findings.some(({ pageUrl }) => cutShort.has(pageUrl)) ? "untried" : "person",
      fix: joinFixes(findings),
    }];
  });
  const sorted = problems.sort((a, b) => Number(a.goodPractice) - Number(b.goodPractice) || rankOf(a.severity) - rankOf(b.severity) || b.affected - a.affected);
  return sorted.map((problem, index) => {
    const first = problem.fix?.language === "js" && problem.fix.code !== "" ? sorted.findIndex(({ fix }) => fix?.code === problem.fix?.code) : index;
    return { ...problem, number: index + 1, sameScriptAs: first < index ? first + 1 : null };
  });
}

/** Where the words of a change come from, and whether a person has to check them. */
export function noteOf({ words }: Pick<FixEdit, "words">): { text: string; check: boolean } | null {
  if (words === null) return null;
  const { text, from, guessed } = words;
  if (text === "") return { text: `Left without a description, because of ${from}. Check that it really is decoration.`, check: true };
  return guessed ? { text: `Please check: "${text}" is a guess, taken from ${from}.`, check: true } : { text: `"${text}" is taken from ${from}.`, check: false };
}

/** What came of the fix, in a few words. */
export function statusTextOf({ status, fix, fixed, affected }: Problem): string {
  if (status === "unknown") return "";
  if (status === "untried") return "No fix has been tested yet.";
  if (fix === null || status === "person") return "A person has to decide.";
  if (fix.byOthers) return status === "fixed" ? "The other fixes solve this too." : `The other fixes solve ${fixed} of ${affected}.`;
  return status === "fixed" ? "Fix tested. It works." : `Fix tested. It solves ${fixed} of ${affected}.`;
}

/** What to say when fewer places are in the pictures than there are. They may be in a closed menu, or too small. */
export function unseenNote(affected: number, shown: number): string | null {
  const left = affected - shown;
  return shown === 0 || left <= 0 ? null : `${left} more ${left === 1 ? "place" : "places"} could not be shown in a picture.`;
}

/** "4 places on 2 pages: /new (3), / (1)" */
export function placesOf({ affected, pages }: Problem): string {
  const places = plural(affected, "place");
  return pages.length < 2 ? places : `${places} on ${pages.length} pages: ${pages.map((page) => `${pageNameOf(page.url)} (${page.affected})`).join(", ")}`;
}

export interface Showcase {
  problem: Problem;
  changes: Change[];
  /** What a screen reader says before and after, or else pictures of both. */
  heard: FixEdit["heard"];
  pictures: { before: string; after: string } | null;
}

/** For the home page: a problem whose fix anybody can hear, and one whose fix anybody can see. */
export function showcasesOf(problems: Problem[]): Showcase[] {
  const solved = problems.flatMap(({ fix, ...problem }) => (problem.status === "fixed" && fix !== null && fix.changes.length > 0 && fix.changes.length < 3 && fix.changes.every(({ words }) => words?.guessed !== true)
    ? [{ problem: { ...problem, fix }, changes: fix.changes }] : []));
  const heard = solved.flatMap((each) => each.changes.flatMap((change) => (change.heard === null ? [] : [{ ...each, heard: change.heard, pictures: null }])));
  const seen = solved.flatMap((each) => each.problem.findings.flatMap(({ fix }) => (fix?.images == null ? [] : [{ ...each, heard: null, pictures: fix.images }])));
  return [...heard.slice(0, 1), ...seen.slice(0, 1)];
}

/** Capturing a page or recording an inconclusive probe is not a completed check. */
export function hasCompletedChecks(run: Pick<ExplorationRun, "probeResults">): boolean {
  return run.probeResults.some(({ status }) => status === "passed" || status === "failed");
}

/** What leaves so much unchecked that "no problems" would mislead. */
const GAPS = new Set(["dialog-in-the-way", "time-budget-exceeded", "probe-error"]);

/** The result in one sentence, and what to know about it. */
export function headlineOf(run: Pick<ExplorationRun, "probeResults" | "limitations">, problems: Problem[]): { title: string; text: string } {
  if (!hasCompletedChecks(run)) {
    return { title: "This site could not be checked.", text: unique(run.limitations.map(({ message }) => message)).join(" ") || "The browser could not finish any check on it." };
  }
  const required = problems.filter(({ goodPractice }) => !goodPractice);
  const advice = problems.length - required.length;
  const works = required.filter(({ status }) => status === "fixed").length;
  const tried = problems.some(({ fix }) => fix !== null)
    ? "Each fix was tried on the page in our own browser, and the check that found the problem was run again. Nothing on the real site has changed."
    : "";
  if (required.length === 0) {
    const gaps = unique(run.limitations.filter(({ code }) => GAPS.has(code)).map(({ message }) => message));
    const but = gaps.length === 0 ? "" : ", but not everything could be checked";
    if (advice > 0) return { title: `No WCAG failures found${but}. ${plural(advice, "thing")} could be better.`, text: [...gaps, tried].join(" ").trim() };
    return gaps.length > 0
      ? { title: `No problems found${but}.`, text: gaps.join(" ") }
      : { title: "These checks found no problems.", text: "That is a good sign, but not a guarantee. Some problems only a person can find." };
  }
  const title = required.every(({ status }) => status === "unknown") ? `${plural(required.length, "problem")} found.`
    : works === required.length ? `${plural(works, "problem")}, and a fix that works${works === 1 ? "" : " for each"}.`
      : works === 0 ? `${plural(required.length, "problem")} to look at.`
        : `${plural(required.length, "problem")}. ${works} ${works === 1 ? "has" : "have"} a fix that works.`;
  return { title, text: [tried, advice === 0 ? "" : `${plural(advice, "more thing")} could be better.`].filter((part) => part !== "").join(" ") };
}

/** What was checked without finding anything, and what there was nothing to check for. */
export function checksOf(run: Pick<ExplorationRun, "probeResults">): { text: string; passed: boolean; pages: string[] }[] {
  const checks = new Map<string, { text: string; passed: boolean; pages: string[] }>();
  for (const { status, title, pageUrl } of run.probeResults) {
    if (status !== "passed" && status !== "not-applicable") continue;
    const check = checks.get(title) ?? { text: title, passed: status === "passed", pages: [] };
    checks.set(title, { ...check, pages: unique([...check.pages, pageUrl]) });
  }
  return [...checks.values()];
}

const SEVERAL_PAGES: Record<string, (count: number) => string> = {
  "page-unavailable": (count) => `${count} linked pages answered with an error, so there was nothing to check on them.`,
  "navigation-failed": (count) => `${count} pages could not be loaded. They may be down, or may not let automated browsers in.`,
  "redirect-blocked": (count) => `${count} pages led somewhere this scanner is not allowed to go.`,
  "capture-failed": (count) => `No picture could be taken of ${count} pages. The other checks ran as usual.`,
  "not-pressed": (count) => `Not every button and menu was tried on ${count} pages. Try the others yourself with the keyboard.`,
  "focus-not-judged": (count) => `Whether keyboard focus can be seen could not be judged everywhere on ${count} pages. Press Tab there and look yourself.`,
  "undecided-color-contrast": (count) => `The contrast of some text could not be measured on ${count} pages, because there is more than a plain color behind it. Look at it yourself.`,
  "dialog-in-the-way": (count) => `${count} pages opened with a dialog that could not be closed. What is behind it was only checked in part.`,
  "walk-ended-early": (count) => `The walk with the Tab key did not get to every control on ${count} pages. Try the others yourself.`,
  "fix-error": (count) => `Not every fix could be tried out on ${count} pages, so some problems are listed without one.`,
};

/** What could not be checked. The same thing about several pages is said once. */
export function limitsOf({ limitations, pagesVisited }: Pick<ExplorationRun, "limitations" | "pagesVisited">): { text: string; pages: string[] }[] {
  const pagesOf = (limits: ExplorationRun["limitations"]): string[] => unique(limits.map(({ pageUrl }) => pageUrl).filter((url) => url !== ""));
  const groups = new Map<string, ExplorationRun["limitations"]>();
  for (const limit of limitations) {
    const everywhere = limit.code in SEVERAL_PAGES && pagesOf(limitations.filter(({ code }) => code === limit.code)).length > 1;
    const key = everywhere ? limit.code : limit.message;
    groups.set(key, [...(groups.get(key) ?? []), limit]);
  }
  return [...groups].map(([key, limits]) => {
    const pages = pagesOf(limits);
    const together = SEVERAL_PAGES[key];
    if (together !== undefined) return { text: together(pages.length), pages };
    const text = limits[0]?.message ?? "";
    return { text, pages: pagesVisited.length > 1 && !pages.some((url) => text.includes(url)) ? pages : [] };
  });
}
