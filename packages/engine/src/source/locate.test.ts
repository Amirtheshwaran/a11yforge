import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Surroundings } from "@a11yforge/shared";
import { locateProblems, type LocatedProblem, type WantedProblem } from "./locate.js";

type Around = Partial<Surroundings>;
type Edit = [before: string, after: string, around?: string | Around];
const around = (given: string | Around = ""): Surroundings => ({ text: "", before: "", after: "", inside: [], ...(typeof given === "string" ? { text: given } : given) });
const finding = (problem: string, edits: Edit[], rest: Partial<WantedProblem> = {}): WantedProblem => ({
  problem, pageUrl: "https://shop.test/", edits: edits.map(([before, after, given]) => ({ before, after, around: before.startsWith("<") ? around(given) : null, words: null })), elements: [], ...rest,
});
const locate = (entries: Record<string, string>, wanted: WantedProblem[]): { problems: LocatedProblem[]; patch: string } => locateProblems(new Map(Object.entries(entries)), wanted);
const where = ({ problems }: { problems: LocatedProblem[] }): string[] => problems.flatMap(({ places }) => places.map(({ file, line, changed }) => `${file}:${line}${changed === null ? "" : " changed"}`));

const APP = `import "./styles.css";
export default function App() {
  return (
    <main>
      <img className="product-image" src="/product.svg" />
      <div className="row">
        <button
          type="button"
          className="quantity-decrement"
          onClick={() => less()}
        >
          <Minus />
        </button>
        <button type="button" className="quantity-increment" aria-label="Increase quantity"><Plus /></button>
      </div>
      <p className="fine-print">Shipping is calculated at checkout.</p>
      <a href="/shipping" id="shipping-info">Shipping info</a> <a href="/help">Help</a>
    </main>
  );
}
`;
const minus: Edit = [`<button type="button" class="quantity-decrement">`, `<button type="button" class="quantity-decrement" aria-label="Decrease quantity">`];

describe("finding an element of the page in the source", () => {
  it("names the exact line, and writes the tested change into it", () => {
    const report = locate({ "src/App.tsx": APP }, [finding("button-name", [minus])]);
    assert.deepEqual(where(report), ["src/App.tsx:7 changed"]);
    assert.match(report.problems[0]?.places[0]?.changed ?? "", /onClick=\{\(\) => less\(\)\}\n {10}aria-label="Decrease quantity"\n/);
  });

  it("is not led astray by files that only talk about the element", () => {
    const entries = {
      "data/scan.json": JSON.stringify({ html: minus[0], again: minus[0] }), "README.md": "The `quantity-decrement` button.",
      "src/App.test.tsx": `<button type="button" className="quantity-decrement">`, "src/App.tsx": APP,
    };
    assert.deepEqual(where(locate(entries, [finding("button-name", [minus])])), ["src/App.tsx:7 changed"]);
  });

  it("tells similar elements apart by what makes them different", () => {
    const link: Edit = [`<a href="/help">`, `<a href="/help" title="Help">`, "Help"];
    assert.deepEqual(where(locate({ "a.tsx": APP }, [finding("link", [link])])), ["a.tsx:17 changed"]);
    const byText: Edit = ["<h4>", "<h4 aria-level=\"2\">", "Opening hours"];
    const page = "<h4>Prices</h4>\n<h4>Opening\n  hours</h4>\n<h4>Contact</h4>\n";
    assert.deepEqual(where(locate({ "index.html": page }, [finding("heading-order", [byText])])), ["index.html:2 changed"]);
  });

  it("finds an element behind a component, but leaves one with borrowed attributes to a person", () => {
    const logo: Edit = [`<img src="/_next/image?url=%2Fimg%2Flogo.png&amp;w=64" width="64" height="20">`, `<img src="/_next/image?url=%2Fimg%2Flogo.png&amp;w=64" width="64" height="20" alt="Shop">`];
    assert.deepEqual(where(locate({ "Nav.jsx": `<Image src="/img/logo.png" width={64} height={20} />\n<Image src="/img/mug.png" />` }, [finding("image-alt", [logo])])), ["Nav.jsx:1 changed"]);
    const report = locate({ "Button.jsx": "export const Button = (props) => <button className=\"btn\" {...props} />;" }, [finding("button-name", [[`<button class="btn">`, `<button class="btn" aria-label="Search">`]])]);
    assert.deepEqual(where(report), ["Button.jsx:1"]);
    assert.match(report.problems[0]?.places[0]?.note ?? "", /every/i);
    assert.equal(report.patch, "");
  });

  it("offers a choice of a few that look the same, without changing any", () => {
    const pages = { "a.html": `<img src="spacer.gif">`, "b.html": `<img src="spacer.gif">` };
    const [problem] = locate(pages, [finding("image-alt", [[`<img src="spacer.gif">`, `<img src="spacer.gif" alt="">`]])]).problems;
    assert.deepEqual([problem?.places.length, problem?.places.every(({ changed, sure }) => changed === null && !sure)], [2, true]);
  });

  it("knows an element that has nothing of its own by what is around it", () => {
    const page = `<div class="example"><h4>Button that works</h4>\n<button>OK</button></div>\n<div class="example"><h4>Button with no text</h4>\n<button></button>\n<p>End</p></div>\n<div class="example"><h4>Last one</h4>\n<button></button></div>`;
    const empty = (before: string, after: string): Edit => ["<button>", "<button aria-label=\"Close\">", { before, after, inside: [`<div class="example">`] }];
    assert.deepEqual(where(locate({ "a.html": page }, [finding("button-name", [empty("Button with no text\n", "\nEnd\n")])])), ["a.html:4 changed"]);
    assert.deepEqual(where(locate({ "a.html": page }, [finding("button-name", [empty("Last one\n", "")])])), ["a.html:7 changed"]);
    assert.deepEqual(where(locate({ "a.html": page }, [finding("button-name", [empty("Nothing like it\n", "at all")])])), []);
  });

  it("finds a tag that code fills in by what it is in, but is not sure", () => {
    const template = `<div class="unit one-fifth"><aside>{% for part in parts %}<h4>{{ part.title }}</h4>{% endfor %}</aside></div>`;
    const heading: Edit = ["<h4>", "<h4 aria-level=\"3\">", { text: "Getting started", inside: [`<div class="unit one-fifth">`] }];
    const [problem] = locate({ "docs.html": template }, [finding("heading-order", [heading])]).problems;
    assert.deepEqual(problem?.places.map(({ line, sure, changed }) => [line, sure, changed]), [[1, false, null]]);
  });

  it("changes a button with an icon in it, but not one that gets its content from where it is used", () => {
    const menu: Edit = [`<button class="menu">`, `<button class="menu" aria-label="Menu">`, { before: "Shop", after: "News" }];
    assert.deepEqual(where(locate({ "Nav.tsx": `<b>Shop</b><button className="menu"><MenuIcon /></button><b>News</b>` }, [finding("button-name", [menu])])), ["Nav.tsx:1 changed"]);
    assert.deepEqual(where(locate({ "Menu.vue": `<button class="menu"><slot /></button>` }, [finding("button-name", [menu])])), ["Menu.vue:1"]);
  });

  it("does not take a few letters for proof", () => {
    const token: Edit = [`<span style="color: #888;">`, `<span style="color: #666;">`, "{"];
    assert.deepEqual(where(locate({ "slots.md": "<span v-pre>{</span>" }, [finding("color-contrast", [token])])), []);
  });

  it("looks among tests only when it is nowhere else", () => {
    const button = `<button type="button" className="quantity-decrement"></button>`;
    assert.deepEqual(where(locate({ "src/App.test.tsx": button, "tests/a.tsx": button, "src/App.tsx": APP }, [finding("button-name", [minus])])), ["src/App.tsx:7 changed"]);
    assert.deepEqual(where(locate({ "tests/page.html": `<button type="button" class="quantity-decrement"></button>` }, [finding("button-name", [minus])])), ["tests/page.html:1 changed"]);
  });

  it("prefers the file that other parts of the page come from", () => {
    const image: Edit = [`<img class="product-image" src="/product.svg">`, `<img class="product-image" src="/product.svg" alt="Ceramic mug">`];
    const entries = { "a-copy.ts": "const page = `<img className=\"product-image\" src=\"/product.svg\" />`;", "src/App.tsx": APP };
    assert.deepEqual(where(locate(entries, [finding("image-alt", [image]), finding("button-name", [minus])])), ["src/App.tsx:5 changed", "src/App.tsx:7 changed"]);
    const elsewhere = finding("button-name", [minus], { pageUrl: "https://shop.test/other" });
    assert.deepEqual(where(locate(entries, [finding("image-alt", [image]), elsewhere])), ["a-copy.ts:1", "src/App.tsx:5", "src/App.tsx:7 changed"]);
  });

  it("changes nothing when only half of a change was found", () => {
    const [label, field]: Edit[] = [[`<div class="caption">`, `<div class="caption" id="email-label">`, "Email"], [`<input id="email">`, `<input id="email" aria-labelledby="email-label">`]];
    const both = locate({ "a.html": `<div class="caption">Email</div>\n<input id="email">` }, [finding("label", [label!, field!])]);
    assert.deepEqual(where(both), ["a.html:1 changed", "a.html:2 changed"]);
    const half = locate({ "a.html": `<input id="email">` }, [finding("label", [label!, field!])]);
    assert.deepEqual(where(half), ["a.html:1"]);
    assert.match(half.problems[0]?.places[0]?.note ?? "", /email-label/);
    assert.equal(half.patch, "");
  });

  it("says that it found nothing rather than guess", () => {
    const vague = finding("button-name", [[`<button type="button">`, `<button type="button" aria-label="Menu">`]]);
    const gone = finding("image-alt", [[`<img src="/banner.jpg" class="hero">`, `<img src="/banner.jpg" class="hero" alt="Sale">`]]);
    const report = locate({ "src/App.tsx": APP }, [vague, gone]);
    assert.deepEqual(report.problems.map(({ problem, places, missing }) => [problem, places.length, missing]), [["button-name", 0, 1], ["image-alt", 0, 1]]);
    assert.equal(report.patch, "");
  });
});

describe("one place in the code that makes many elements", () => {
  const item = (id: number, name: string): Edit => [`<a class="vote" href="vote?id=${id}">`, `<a class="vote" href="vote?id=${id}" aria-label="${name}">`];
  const list = { "list.jsx": "{items.map((item) => <a className=\"vote\" href={`vote?id=${item.id}`}><i /></a>)}" };

  it("is changed once when the change is the same for all of them", () => {
    const report = locate(list, [finding("link-name", [item(1, "Vote"), item(2, "Vote"), item(3, "Vote")])]);
    assert.deepEqual(where(report), ["list.jsx:1 changed"]);
  });

  it("is left to a person when it may make other elements that need other words", () => {
    const search: Edit = [`<button class="icon" type="button">`, `<button class="icon" type="button" aria-label="Search">`];
    for (const source of [
      `<button className="icon" type="button">{children}</button>`,
      `<button className="icon" type="button" title={title}><Icon /></button>`,
      `<button class="icon" type="button">{{ icon }}</button>`,
    ]) {
      const report = locate({ "IconButton.jsx": source }, [finding("button-name", [search])]);
      assert.deepEqual(where(report), ["IconButton.jsx:1"], source);
      assert.match(report.problems[0]?.places[0]?.note ?? "", /more than one/);
    }
    const role: Edit = [`<ul class="list" role="lst">`, `<ul class="list">`];
    assert.deepEqual(where(locate({ "List.jsx": `<ul className="list" role="lst">{items}</ul>` }, [finding("aria-roles", [role])])), ["List.jsx:1 changed"]);
  });

  it("knows the class names that CSS modules make", () => {
    const button = (name: string): Edit => [`<button type="button" class="${name}">`, `<button type="button" class="${name}" aria-label="Less">`];
    const source = { "Cart.tsx": `<button type="button" className={styles.plus}><Plus /></button>\n<button type="button" className={styles.minus}><Minus /></button>` };
    for (const name of ["Cart_minus__x3fQ1", "_minus_1x2y3_14"]) assert.deepEqual(where(locate(source, [finding("button-name", [button(name)])])), ["Cart.tsx:2 changed"], name);
  });

  it("is left to a person when every element needs other words", () => {
    const report = locate(list, [finding("link-name", [item(1, "Vote for Mug"), item(2, "Vote for Cup")])]);
    assert.deepEqual(where(report), ["list.jsx:1"]);
    assert.match(report.problems[0]?.places[0]?.note ?? "", /different words/);
  });
});

describe("finding a style rule in the source", () => {
  const color: Edit = [".fine-print { color: #999; }", ".fine-print { color: #767676; }"];

  it("changes the value in the rule, and nothing around it", () => {
    const css = "/* .fine-print { color: #999 } */\n.lead { color: #999; }\n@media screen {\n  .fine-print {\n    font-size: 14px;\n    color: #999;\n  }\n}\n";
    const report = locate({ "src/styles.css": css }, [finding("color-contrast", [color])]);
    assert.deepEqual(where(report), ["src/styles.css:4 changed"]);
    assert.equal(report.problems[0]?.places[0]?.changed, ".fine-print {\n    font-size: 14px;\n    color: #767676;\n  }");
  });

  it("finds rules inside a page or component, however they are written", () => {
    const [before, after] = [".card > a,\n.card>b { color: RED !important; }", ".card > a,\n.card>b { color: #b00 !important; }"];
    const report = locate({ "Card.vue": "<template><a/></template>\n<style scoped>\n.card>a, .card > b{color:red !important}\n</style>" }, [finding("color-contrast", [[before, after]])]);
    assert.deepEqual(where(report), ["Card.vue:3 changed"]);
    assert.match(report.problems[0]?.places[0]?.changed ?? "", /color:#b00 !important/);
  });

  it("does not take another rule for the same tags for this one", () => {
    const links = finding("color-contrast", [["a { color: inherit; }", "a { color: #767676; }"]]);
    assert.deepEqual(where(locate({ "a.css": "a { color: var(--green); }", "b.css": "a { color: #42b883; }" }, [links])), []);
    assert.deepEqual(where(locate({ "a.css": "a { color: var(--green); }", "b.css": "a { color: inherit; }" }, [links])), ["b.css:1 changed"]);
  });

  it("knows one color in all its spellings", () => {
    for (const value of ["#999", "#999999", "#999F", "rgb(153, 153, 153)", "rgb(153 153 153 / 100%)", "rgba(153,153,153,1)", "hsl(0, 0%, 60%)", "hsl(0deg 0% 60%)"]) {
      assert.deepEqual(where(locate({ "a.css": `.fine-print { color: ${value}; }` }, [finding("color-contrast", [color])])), ["a.css:1 changed"], value);
    }
  });

  it("finds rules inside other rules, and those that a build renamed", () => {
    const rule = (selector: string): Edit => [`${selector} { color: #999; }`, `${selector} { color: #767676; }`];
    const nested = { "a.scss": ".card {\n  padding: 0;\n  .note { color: #999; }\n  &__price { color: #999; }\n  @media print { a:hover { color: #999; } }\n}" };
    assert.deepEqual(where(locate(nested, [finding("color-contrast", [rule(".card .note"), rule(".card__price"), rule(".card a:hover")])])), ["a.scss:3 changed", "a.scss:4 changed", "a.scss:5 changed"]);
    for (const [file, selector] of [["Cart.module.css", ".Cart_note__x3fQ1"], ["Cart.module.css", "._note_1x2y3_14"], ["Card.vue", ".note[data-v-7ba5bd90]"], ["Card.svelte", ".note.svelte-1a2b3c"], ["Card.astro", ".note[data-astro-cid-abc123]"]] as const) {
      const source = file.endsWith(".css") ? ".note { color: #999; }" : "<style>\n.note { color: #999; }\n</style>";
      assert.equal(where(locate({ [file]: source }, [finding("color-contrast", [rule(selector)])])).length, 1, selector);
    }
  });

  it("adds a rule after the old one when the tested change was a new rule", () => {
    const ring: Edit = [".search:focus { outline: 0; }", ".search:focus-visible { outline: 2px solid #000; box-shadow: 0 0 0 4px #fff; }"];
    const report = locate({ "a.css": ".search:focus {\n    outline: 0;\n}\n.x { color: red; }\n" }, [finding("focus-not-visible", [ring])]);
    assert.equal(report.problems[0]?.places[0]?.changed, ".search:focus {\n    outline: 0;\n}\n\n.search:focus-visible {\n    outline: 2px solid #000;\n    box-shadow: 0 0 0 4px #fff;\n}");
    const nested = locate({ "a.scss": ".bar {\n  .search:focus { outline: 0; }\n}" }, [finding("focus-not-visible", [[".bar .search:focus { outline: 0; }", ".bar .search:focus-visible { outline: 2px solid #000; }"]])]);
    assert.deepEqual(where(nested), ["a.scss:2"]);
  });

  it("shows the rule but does not touch a value that comes from a variable", () => {
    const report = locate({ "a.scss": ".fine-print { color: $muted; }" }, [finding("color-contrast", [color])]);
    assert.deepEqual(where(report), ["a.scss:1"]);
    const theme = finding("color-contrast", [[".fine-print { color: var(--muted); }", ".fine-print { color: #767676; }"]]);
    const [problem] = locate({ "a.css": ".fine-print { color: var(--muted); }" }, [theme]).problems;
    assert.deepEqual(problem?.places.map(({ changed }) => changed), [null]);
    assert.match(problem?.places[0]?.note ?? "", /--muted/);
  });

  it("shows the elements when the styles are nowhere in the source", () => {
    const text = finding("color-contrast", [[".text-gray-400 { color: #9ca3af; }", ".text-gray-400 { color: #6b7280; }"]], { elements: [{ html: `<p class="mt-2 text-gray-400">`, around: around("Sold out") }] });
    const report = locate({ "Page.jsx": "<p className=\"mt-2 text-gray-400\">Prices include tax.</p>\n<p className=\"mt-2 text-gray-400\">Sold out</p>" }, [text]);
    assert.deepEqual(where(report), ["Page.jsx:2"]);
  });
});

describe("source that is hard to read", () => {
  it("is not read forever", () => {
    const before = Date.now();
    const nasty = ["<!--", "<a b=\"", "<a {", "<a b={`${", "{/*", "<p><p", "<style>.a{", "<a {%", "/*", "\"'"].map((piece, index) => [`${index}.html`, piece.repeat(20_000)] as const);
    locate(Object.fromEntries([...nasty, ...nasty.map(([name, text]) => [name.replace("html", "css"), text] as const)]), [finding("button-name", [minus])]);
    assert.ok(Date.now() - before < 15_000, `${Date.now() - before} ms`);
  });
});

describe("the patch", () => {
  it("can be applied with git, and changes exactly what was tested", async () => {
    const root = await mkdtemp(join(tmpdir(), "a11yforge-patch-"));
    try {
      const entries = { "src/App.tsx": APP, "src/styles.css": "body { margin: 0; }\r\n.fine-print { color: #999; }", "other.html": "<p>Same</p>\n" };
      for (const [name, text] of Object.entries(entries)) {
        await mkdir(dirname(join(root, name)), { recursive: true });
        await writeFile(join(root, name), text);
      }
      const { patch } = locate(entries, [
        finding("button-name", [minus]),
        finding("image-alt", [[`<img class="product-image" src="/product.svg">`, `<img class="product-image" src="/product.svg" alt="Ceramic mug">`]]),
        finding("color-contrast", [[".fine-print { color: #999; }", ".fine-print { color: #767676; }"]]),
      ]);
      await writeFile(join(root, "fixes.patch"), patch);
      execFileSync("git", ["apply", "--check", "fixes.patch"], { cwd: root, stdio: "pipe" });
      execFileSync("git", ["apply", "fixes.patch"], { cwd: root, stdio: "pipe" });
      const app = await readFile(join(root, "src/App.tsx"), "utf8");
      assert.equal(app, APP.replace(`src="/product.svg" />`, `src="/product.svg" alt="Ceramic mug" />`).replace("onClick={() => less()}\n", "onClick={() => less()}\n          aria-label=\"Decrease quantity\"\n"));
      assert.equal(await readFile(join(root, "src/styles.css"), "utf8"), "body { margin: 0; }\r\n.fine-print { color: #767676; }");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("puts two changes to one tag together", () => {
    const image = `<img src="/a.png">`;
    const { patch, problems } = locate({ "a.html": `<div>\n${image}\n</div>\n` }, [finding("image-alt", [[image, `<img src="/a.png" alt="Mug">`]]), finding("link-name", [[image, `<img src="/a.png" alt="Mug">`]]), finding("title", [[image, `<img src="/a.png" title="A mug">`]])]);
    assert.match(patch, /^\+<img src="\/a\.png" alt="Mug" title="A mug">$/m);
    assert.equal(patch.match(/^\+[^+]/gm)?.length, 1);
    assert.equal(problems.length, 3);
  });
});
