import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyEdits, RefusedChange } from "./apply.js";

const FILES = new Map([["src/App.tsx", "const a = 1;\nconst b = 2;\nconst c = 1;\n"], ["src/other.ts", "let d;\n"]]);
const edit = (originalText: string, replacementText: string, filePath = "src/App.tsx"): Parameters<typeof applyEdits>[1][number] => ({ filePath, originalText, replacementText, reason: "Test." });

describe("changes by the model", () => {
  it("are made where the original text is, and shown as a patch", () => {
    const { files, diff } = applyEdits(FILES, [edit("b = 2", "b = 3"), edit("const c = 1;", "const c = 4;\nconst e = '$& $1';"), edit("let d;", "let d = 5;", "src/other.ts")]);
    assert.deepEqual([...files], [["src/App.tsx", "const a = 1;\nconst b = 3;\nconst c = 4;\nconst e = '$& $1';\n"], ["src/other.ts", "let d = 5;\n"]]);
    assert.equal(diff, [
      "--- a/src/App.tsx", "+++ b/src/App.tsx", "@@ -1,3 +1,4 @@", " const a = 1;", "-const b = 2;", "+const b = 3;", "-const c = 1;", "+const c = 4;", "+const e = '$& $1';",
      "--- a/src/other.ts", "+++ b/src/other.ts", "@@ -1,1 +1,1 @@", "-let d;", "+let d = 5;", "",
    ].join("\n"));
    assert.equal(FILES.get("src/other.ts"), "let d;\n");
  });

  it("are refused as a whole when one of them is not clear or not allowed", () => {
    const fine = edit("b = 2", "b = 3");
    for (const [wrong, reason] of [
      [edit("const z", "const y"), /not in src\/App\.tsx/],
      [edit("= 1;", "= 2;"), /more than once/],
      [edit("  ", "x"), /not in src\/App\.tsx/],
      [edit("const a", "const a"), /changes nothing/],
      [edit("const b = 2", "let b = 2"), /same place/],
      [edit("let d;", "let e;", "src/secret.ts"), /src\/secret\.ts, which the model was not shown/],
      [edit("let d;", "let e;", "../src/other.ts"), /was not shown/],
    ] as const) assert.throws(() => applyEdits(FILES, [fine, wrong]), (error: unknown) => error instanceof RefusedChange && reason.test(error.message), reason.source);
  });

  it("cannot switch the compiler's check off", () => {
    for (const text of ["const a = x as any;", "const a: any = 1;", "f<any>(1);", "// @ts-ignore\nconst a = 1;", "// @ts-expect-error\nconst a = 1;", "// @ts-nocheck", "/* eslint-disable */"]) {
      assert.throws(() => applyEdits(FILES, [edit("const a = 1;", text)]), /switches off/, text);
    }
    applyEdits(new Map([["a.ts", "let x: any;"]]), [{ filePath: "a.ts", originalText: "let x: any;", replacementText: "const x: any = 1;", reason: "It was there before." }]);
  });
});
