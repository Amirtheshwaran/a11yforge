import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** A11yForge has to pass its own checks: all text can be read, and that can be measured. */

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS_PATH = join(HERE, "app", "globals.css");

function token(css, name) {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  assert.ok(match?.[1], `token --${name} must be a 6-digit hex color`);
  return match[1];
}

function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = rgb.map((c) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const css = await readFile(CSS_PATH, "utf8");

describe("the colors", () => {
  it("can be read as text on every background: at least 4.5 to 1", () => {
    for (const text of ["ink", "ink-dim", "ink-faint", "amber", "red", "green", "spark"]) {
      for (const background of ["bg", "bg-raised", "bg-sunken", "bg-hover"]) {
        const ratio = contrast(token(css, text), token(css, background));
        assert.ok(ratio >= 4.5, `--${text} on --${background} is only ${ratio.toFixed(2)} to 1`);
      }
    }
  });

  it("have nothing behind the page that would keep a check from measuring them", () => {
    const body = /\nbody \{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(body, /background: var\(--bg\);/);
  });
});
