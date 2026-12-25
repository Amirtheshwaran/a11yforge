import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dedent, diffOf } from "./lib/code-diff.ts";

const changed = (parts) => parts.filter(({ kind }) => kind === "changed").map(({ text }) => text);
const textOf = (parts) => parts.map(({ text }) => text).join("");

describe("what changed in a piece of code", () => {
  it("marks an added attribute, and nothing else", () => {
    const { before, after } = diffOf('<img class="product" src="/mug.svg">', '<img class="product" src="/mug.svg" alt="Everyday Ceramic Mug">');
    assert.deepEqual(changed(before), []);
    assert.deepEqual(changed(after), ['alt="Everyday Ceramic Mug"']);
    assert.equal(textOf(before), '<img class="product" src="/mug.svg">');
    assert.equal(textOf(after), '<img class="product" src="/mug.svg" alt="Everyday Ceramic Mug">');
  });

  it("marks whole values, not the letters that differ", () => {
    const styles = diffOf(".fine-print { color: #999; }", ".fine-print { color: #796; }");
    assert.deepEqual([changed(styles.before), changed(styles.after)], [["#999"], ["#796"]]);
    const order = diffOf('<input tabindex="1" name="from">', '<input tabindex="0" name="from">');
    assert.deepEqual([changed(order.before), changed(order.after)], [['tabindex="1"'], ['tabindex="0"']]);
  });

  it("marks a removed attribute", () => {
    const { before, after } = diffOf('<input tabindex="4" name="time">', '<input name="time">');
    assert.deepEqual([changed(before), changed(after)], [['tabindex="4"'], []]);
  });

  it("treats a new rule as all new", () => {
    const { before, after } = diffOf("", "a:focus-visible { outline: 2px solid; }");
    assert.deepEqual(before, []);
    assert.deepEqual(changed(after), ["a:focus-visible { outline: 2px solid; }"]);
  });

  it("leaves out the middle of a long stretch that stays the same", () => {
    const long = `<html class="${"feature ".repeat(60)}">`;
    const { before, after } = diffOf(long, long.replace(/>$/, ' lang="en">'));
    assert.deepEqual(changed(after), ['lang="en"']);
    for (const parts of [before, after]) {
      assert.ok(textOf(parts).length < 200, `${textOf(parts).length} characters`);
      assert.ok(parts.some(({ kind }) => kind === "cut"));
      assert.ok(textOf(parts).startsWith('<html class="feature'));
      assert.ok(textOf(parts).endsWith(">"));
    }
  });

  it("marks an added line without the space around it", () => {
    const { after } = diffOf("<button\n  class=\"a\"\n>", "<button\n  class=\"a\"\n  aria-label=\"Less\"\n>");
    assert.deepEqual(after.filter(({ kind }) => kind === "changed").map(({ text }) => text), ["aria-label=\"Less\""]);
    assert.equal(after.map(({ text }) => text).join(""), "<button\n  class=\"a\"\n  aria-label=\"Less\"\n>");
  });

  it("moves code that starts in the middle of a file to the left", () => {
    assert.equal(dedent("<button\n              type=\"button\"\n              {...rest}\n            >"), "<button\n  type=\"button\"\n  {...rest}\n>");
    assert.equal(dedent("\t<a\n\t\thref=\"/\">"), "\t<a\nhref=\"/\">");
    assert.equal(dedent("<img>"), "<img>");
    assert.equal(dedent(".a {\n  color: red;\n\n}"), ".a {\n  color: red;\n\n}");
  });
});
