/** Finds the color closest to the original that people can read. */

type Triple = [number, number, number];

const channels = (hex: string): Triple => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as Triple;
const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const fromLinear = (value: number): number => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

function luminance(hex: string): number {
  const [red, green, blue] = channels(hex).map(toLinear) as Triple;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG contrast ratio of two #rrggbb colors, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 1000) / 1000;
}

// OKLab keeps the hue steady while only the lightness changes.
function toOklab(hex: string): Triple {
  const [red, green, blue] = channels(hex).map(toLinear) as Triple;
  const long = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const medium = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const short = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  return [
    0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short,
    1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short,
    0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short,
  ];
}

function fromOklab([lightness, a, b]: Triple): Triple {
  const long = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ];
}

/** The color at this lightness, with only as much saturation as a screen can show. */
function atLightness([, a, b]: Triple, lightness: number): string {
  let rgb: Triple = [lightness, lightness, lightness];
  for (let saturation = 1; saturation >= 0; saturation -= 0.05) {
    rgb = fromOklab([lightness, a * saturation, b * saturation]);
    if (rgb.every((value) => value >= -0.001 && value <= 1.001)) break;
  }
  return `#${rgb.map((value) => Math.round(Math.min(1, Math.max(0, fromLinear(Math.max(0, value)))) * 255).toString(16).padStart(2, "0")).join("")}`;
}

export function nearestPassingColor(color: string, backgrounds: string[], needed: number): string {
  const worst = (candidate: string): number => Math.min(...backgrounds.map((background) => contrastRatio(candidate, background)));
  if (worst(color) >= needed) return color;
  const lab = toOklab(color);
  for (let step = 0.004; step <= 1; step += 0.004) {
    for (const lightness of [lab[0] - step, lab[0] + step]) {
      if (lightness < 0 || lightness > 1) continue;
      const candidate = atLightness(lab, lightness);
      if (worst(candidate) >= needed + 0.02) return candidate;
    }
  }
  return worst("#000000") >= worst("#ffffff") ? "#000000" : "#ffffff";
}
