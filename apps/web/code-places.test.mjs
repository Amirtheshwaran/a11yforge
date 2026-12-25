import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ExplorationRunSchema, SourceReportSchema } from "@a11yforge/shared";
import { codeHeadlineOf, commandFor, guessesIn, inCodeOf, patchNameOf, placeNoteOf } from "./lib/code-places.ts";
import { fixListOf } from "./lib/fix-list.ts";
import { problemsOf } from "./lib/problems.ts";

/** What the results page says about the site's own code. */

const place = (overrides = {}) => ({ file: "src/a.html", line: 3, url: null, code: "<img>", changed: "<img alt=\"\">", note: "", sure: true, words: null, ...overrides });
const report = (problems, overrides = {}) => SourceReportSchema.parse({
  repository: "owner/shop", revision: "abcdef1234", files: 10, complete: true, patch: "--- a/src/a.html\n",
  problems: problems.map(([problem, places, missing = 0]) => ({ problem, places, missing })), ...overrides,
});
const titleOf = (...problems) => codeHeadlineOf(report(problems)).title;
const textOf = (...problems) => codeHeadlineOf(report(problems)).text;

describe("the site's own code", () => {
  it("says how many of the problems are in it", () => {
    assert.equal(titleOf(["image-alt", [place()]]), "The problem is in this code.");
    assert.equal(titleOf(["image-alt", [place()]], ["label", [place()], 2]), "Both problems are in this code.");
    assert.equal(titleOf(["a", [place()]], ["b", [place()]], ["c", [place()]]), "All 3 problems are in this code.");
    assert.equal(titleOf(["a", [place()]], ["b", [], 1], ["c", [place()]]), "2 of 3 problems are in this code.");
    assert.equal(titleOf(["a", [], 1], ["b", [], 1]), "These problems are not in this code.");
  });

  it("says how much of the work is done", () => {
    const byHand = place({ changed: null });
    assert.equal(textOf(["a", [place(), place()]]), "2 changes are ready to use.");
    assert.equal(textOf(["a", [place(), byHand]]), "1 change is ready to use. 1 place has to be changed by hand.");
    assert.equal(textOf(["a", [byHand, byHand]]), "2 places have to be changed by hand.");
    assert.match(textOf(["a", [], 1]), /Is it the code of the site that was checked\?/);
  });

  it("lists the words that are guesses, once for each line", () => {
    const words = { text: "Less", from: "its class name in the code (less)", guessed: true };
    const found = guessesIn(report([["a", [place({ words }), place({ words }), place({ words, changed: null }), place({ words: { ...words, guessed: false } })]]]));
    assert.deepEqual(found.map(({ line, words: { text } }) => [line, text]), [[3, "Less"]]);
  });

  it("says why a place has to be changed by hand", () => {
    const scripted = { fix: { language: "js", code: "x()", byOthers: false } };
    const plain = { fix: null };
    assert.match(placeNoteOf(place({ changed: null }), scripted), /script/);
    assert.match(placeNoteOf(place({ changed: null }), plain), /person has to decide/);
    assert.equal(placeNoteOf(place({ changed: null, note: "Because." }), scripted), "Because.");
    assert.equal(placeNoteOf(place(), plain), "");
    assert.match(placeNoteOf(place({ sure: false }), plain), /may be another place/);
  });

  it("gives a command that is safe to copy, whatever the address is", () => {
    const run = (entryUrl) => ({ target: { entryUrl } });
    assert.equal(commandFor(run("https://shop.test/a?b=1&c=2")), 'pnpm explore -- --url "https://shop.test/a?b=1&c=2" --source path/to/the/code');
    const said = execFileSync("bash", ["-c", commandFor(run('https://shop.test/$(id)?q=`id`&r="$HOME"\\!')).replace("pnpm explore --", "printf '%s\\n'")], { encoding: "utf8" });
    assert.deepEqual(said.trim().split("\n"), ["--url", "https://shop.test/%24(id)?q=%60id%60&r=%22%24HOME%22%5C%21", "--source", "path/to/the/code"]);
  });

  it("names the file after the site", () => {
    assert.equal(patchNameOf({ target: { entryUrl: "https://shop.test/a" } }), "accessibility-fixes-shop.test.patch");
  });
});

describe("the example that ships with the app", () => {
  const read = (name) => JSON.parse(readFileSync(new URL(`../../demo/scans/example/${name}.json`, import.meta.url), "utf8"));
  const run = ExplorationRunSchema.parse(read("exploration"));
  const source = SourceReportSchema.parse(read("source"));
  const problems = problemsOf(run);

  it("has every problem of its scan in the code", () => {
    for (const problem of problems) assert.ok((inCodeOf(source, problem)?.places.length ?? 0) > 0, problem.title);
    assert.equal(codeHeadlineOf(source).title, `All ${problems.length} problems are in this code.`);
  });

  it("quotes lines that are really there", () => {
    for (const { file, line, code } of source.problems.flatMap(({ places }) => places)) {
      const text = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").split("\n").slice(line - 1).join(" ").replace(/\s+/g, " ");
      const [start] = code.replace(/\s+/g, " ").split("…");
      assert.ok(text.trimStart().startsWith(start.trim().slice(0, 40)), `${file}:${line} ${code}`);
    }
  });

  it("puts the lines into the downloadable list", () => {
    const text = fixListOf(run, problems, source);
    assert.match(text, /In the code of Amirtheshwaran\/a11yforge/);
    assert.match(text, /\*\*In the code:\*\* `fixtures\/broken-shop\/src\/App\.tsx:\d+`/);
    assert.doesNotMatch(fixListOf(run, problems), /In the code/);
  });
});
