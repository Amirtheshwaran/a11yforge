import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { changeBetween, changeTag, elementsIn, tagsIn, type SourceElement, type Tag } from "./markup.js";

const first = (source: string): Tag => {
  const [tag] = tagsIn(source);
  assert.ok(tag !== undefined, `no tag in ${source}`);
  return tag;
};
const values = (source: string): Record<string, string | null> => Object.fromEntries(first(source).attributes.map(({ name, value }) => [name, value]));

describe("reading tags from any kind of source file", () => {
  it("reads HTML", () => {
    assert.deepEqual(values(`<input id="q" type='text' required value=hello>`), { id: "q", type: "text", required: "", value: "hello" });
    });

  it("reads JSX under the names that HTML uses", () => {
    const source = `return <button
      type="button"
      className="minus"
      tabIndex={0}
      onClick={() => setCount((count) => (count > 1 ? count - 1 : 1))}
      aria-label={label}
    >`;
    assert.deepEqual(values(source), { type: "button", class: "minus", tabindex: "0", onclick: null, "aria-label": null });
    assert.equal(source.slice(first(source).start, first(source).end), source.slice(source.indexOf("<button")));
    assert.deepEqual(values(`<label htmlFor={"email"} className={'field'}>`), { for: "email", class: "field" });
  });

  it("knows which words a value made by code may contain", () => {
    const [attribute] = first("<a className={cx(\"card\", active && 'card-active', `size-${size}`)}>").attributes;
    assert.equal(attribute?.value, null);
    assert.deepEqual(attribute?.hints, ["card", "card-active"]);
  });

  it("notices attributes that come from somewhere else", () => {
    assert.equal(first("<button {...props} type=\"button\">").open, true);
    assert.equal(first("<button v-bind=\"$attrs\">").open, true);
    assert.equal(first("<button type=\"button\">").open, false);
  });

  it("reads Vue, Svelte, Angular and server templates", () => {
    assert.deepEqual(values(`<img :src="logo" alt="Shop" @click="go">`), { src: null, alt: "Shop" });
    assert.deepEqual(values(`<img {src} on:click={go} class="a">`), { src: null, class: "a" });
    assert.deepEqual(values(`<input [value]="name" [attr.aria-label]="hint" (input)="set()" id="n">`), { value: null, "aria-label": null, id: "n" });
    assert.deepEqual(values(`<a href="{{ url }}" class="nav <?= $x ?>" {% if on %}data-on{% endif %} id="home">`), { href: null, class: null, "data-on": "", id: "home" });
    assert.deepEqual(values(`<a href="<%= root_path %>" title="Home">`), { href: null, title: "Home" });
  });

  it("does not take comparisons, types and comments for tags", () => {
    assert.deepEqual(tagsIn("if (a <b && c> d) { const m = new Map<string, number>(); }").filter(({ attributes }) => attributes.length > 1), []);
    assert.deepEqual(tagsIn("<!-- <button class=\"old\"> -->{/* <img class=\"old\"> */}<p>").map(({ name }) => name), ["p"]);
  });
});

describe("reading what is around a tag", () => {
  const CODE = "\u0000";
  const find = (source: string, name: string, at = 0): SourceElement => {
    const element = elementsIn(source, true).filter((each) => each.name === name)[at];
    assert.ok(element !== undefined, name);
    return element;
  };

  it("gives the words inside, without spaces, and marks what code puts there", () => {
    const text = (source: string): string | null | undefined => elementsIn(source, false)[0]?.text;
    assert.equal(text("<p class=\"note\">Two  days &amp; more</p>"), "Twodays&more");
    assert.equal(text("<button class=\"x\"><span>Save</span> now</button>"), "Savenow");
    assert.equal(text("<button>{label}</button>"), CODE);
    assert.equal(text("<a href=\"/\">Hello {{ name }}, welcome</a>"), `Hello${CODE},welcome`);
    assert.equal(text("<img src=\"a.png\" /><p>Other</p>"), "");
    assert.equal(text("<li>One<li>Two"), null);
    assert.equal(text("<button class=\"x\"><TrashIcon /> now</button>"), "\u0001now", "a component may add words of its own");
    for (const slot of ["<slot />", "<slot></slot>", "<ng-content></ng-content>"]) assert.equal(text(`<button>${slot}</button>`), CODE, slot);
  });

  it("gives the words before and after, and what the tag is in", () => {
    const page = "<div class=\"card\"><h4>Button with no text</h4><p><button></button></p>That was it</div>";
    const button = find(page, "button");
    assert.deepEqual([button.before, button.after], ["Buttonwithnotext", "Thatwasit"]);
    assert.deepEqual([button.parent?.name, button.parent?.parent?.name, button.parent?.parent?.parent], ["p", "div", null]);
  });

  it("finds its way through code, types, comments and scripts", () => {
    const source = `
      import x from "y"; const [a, setA] = useState<string>("it's");
      // <b>not this</b>
      export function List({ items }: { items: Array<Item> }) {
        if (a < 3 && items.length > 2) return null;
        return <ul className="list">Before {/* <i>nor this</i> */}{items.map((item) => (<li key={item.id}>Item {item.name} <button onClick={() => { go("</li>"); }}>x</button></li>))} After</ul>;
      }
      export const Other = () => <p>Something</p>;`;
    const button = find(source, "button");
    assert.deepEqual([button.before, button.text, button.parent?.name, button.parent?.parent?.name], [`Before${CODE}Item${CODE}`, "x", "li", "ul"]);
    assert.equal(find(source, "p").before, `Before${CODE}Item${CODE}xAfter${CODE}`);
    const page = "<div><script>if (a < b) { x = '<p>'; }</script><p>Text</p></div>";
    assert.deepEqual([find(page, "p").text, find(page, "p", 1).text], [null, "Text"]);
  });
});

describe("writing a tested change into the source", () => {
  const change = (source: string, before: string, after: string, file = "App.tsx"): string | null => changeTag(source, first(source), changeBetween(before, after), file);

  it("adds an attribute at the end of a tag", () => {
    assert.equal(change(`<img className="p" src="/p.svg" />`, `<img class="p" src="/p.svg">`, `<img class="p" src="/p.svg" alt="Ceramic mug">`), `<img className="p" src="/p.svg" alt="Ceramic mug" />`);
    assert.equal(change(`<img src="s.gif">`, `<img src="s.gif">`, `<img src="s.gif" alt="">`, "index.html"), `<img src="s.gif" alt="">`);
    assert.equal(change("<h4>", "<h4>", "<h4 aria-level=\"2\">"), "<h4 aria-level=\"2\">");
  });

  it("keeps to the layout of a tag that has one attribute on each line", () => {
    const source = "<button\n        type=\"button\"\n        onClick={() => go()}\n      >";
    assert.equal(change(source, "<button type=\"button\">", "<button type=\"button\" aria-label=\"Decrease quantity\">"), "<button\n        type=\"button\"\n        onClick={() => go()}\n        aria-label=\"Decrease quantity\"\n      >");
  });

  it("uses the names that JSX wants, but only there", () => {
    assert.equal(change("<label>", "<label>", "<label for=\"email\">"), "<label htmlFor=\"email\">");
    assert.equal(change("<label>", "<label>", "<label for=\"email\">", "form.html"), "<label for=\"email\">");
    assert.equal(change("<div>", "<div>", "<div tabindex=\"0\">"), "<div tabIndex={0}>");
  });

  it("replaces and removes what the page had", () => {
    assert.equal(change("<div role=\"buton\" id=\"a\">", "<div role=\"buton\" id=\"a\">", "<div role=\"button\" id=\"a\">"), "<div role=\"button\" id=\"a\">");
    assert.equal(change("<div aria-hidden=\"true\" id=\"a\">", "<div aria-hidden=\"true\" id=\"a\">", "<div id=\"a\">"), "<div id=\"a\">");
  });

  it("leaves a value that code makes to a person", () => {
    assert.equal(change("<img alt={title} src=\"/a.png\">", "<img alt=\"\" src=\"/a.png\">", "<img alt=\"Mug\" src=\"/a.png\">"), null);
    assert.equal(change("<div role={role}>", "<div role=\"x\">", "<div>"), null);
  });

  it("writes words that contain quotes or braces so that they stay words", () => {
    assert.equal(change("<img>", "<img>", "<img alt=\"The &quot;best&quot; mug\">"), "<img alt=\"The &quot;best&quot; mug\">");
    assert.equal(change("<img>", "<img>", "<img alt=\"{x}\">", "a.svelte"), null);
  });
});
