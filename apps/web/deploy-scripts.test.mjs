import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

const FOLDER = new URL("../../deploy/", import.meta.url);

describe("the scripts in deploy/", () => {
  it("only import what is there", async () => {
    const scripts = (await readdir(FOLDER)).filter((name) => name.endsWith(".mjs"));
    let checked = 0;
    for (const script of scripts) {
      const code = await readFile(new URL(script, FOLDER), "utf8");
      for (const [, names, from] of code.matchAll(/^import \{([^}]+)\} from "(\.[^"]+)";/gm)) {
        const module = await import(new URL(from, FOLDER).href);
        for (const name of names.split(",").map((part) => part.trim().split(" as ")[0])) assert.ok(name in module, `${script}: ${name} from ${from}`);
        checked += 1;
      }
    }
    assert.ok(checked > 0);
  });
});
