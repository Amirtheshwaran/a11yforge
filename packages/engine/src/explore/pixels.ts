import { inflateSync } from "node:zlib";

/** Compares pictures of the same screen, to tell what changed and where. */

export interface Pixels {
  width: number;
  height: number;
  /** Bytes per row. */
  stride: number;
  data: Buffer;
}

/** Reads the PNG files that the browser writes: 8 bits per channel, with or without transparency, not interlaced. */
export function decodePng(png: Buffer): Pixels {
  let [width, height, channels] = [0, 0, 0];
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)];
      channels = body[8] === 8 && body[12] === 0 ? { 2: 3, 6: 4 }[body[9] ?? 0] ?? 0 : 0;
    } else if (type === "IDAT") parts.push(body);
    at += 12 + length;
  }
  if (channels === 0) throw new Error("This is not a picture that the browser took.");
  const packed = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const from = y * (stride + 1);
    const filter = packed[from] ?? 0;
    const row = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x < channels ? 0 : data[row + x - channels] ?? 0;
      const up = y === 0 ? 0 : data[row - stride + x] ?? 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const corner = x < channels || y === 0 ? 0 : data[row - stride + x - channels] ?? 0;
        const [toLeft, toUp, toCorner] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
        guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
      }
      data[row + x] = (packed[from + 1 + x] ?? 0) + guess;
    }
  }
  return { width, height, stride, data };
}

const TILE = 16;

/** The squares of the screen that differ, as "column,row". `area` is the part of the screen that both pictures show. */
export function changedTiles(a: Pixels, b: Pixels, area: { x: number; y: number } = { x: 0, y: 0 }): Set<string> {
  const changed = new Set<string>();
  const wide = TILE * (a.stride / a.width);
  for (let y = 0; y < a.height; y += 1) {
    const row = y * a.stride;
    if (a.data.compare(b.data, row, row + a.stride, row, row + a.stride) === 0) continue;
    for (let x = 0; x < a.stride; x += wide) {
      const end = row + Math.min(x + wide, a.stride);
      if (a.data.compare(b.data, row + x, end, row + x, end) !== 0) changed.add(`${area.x / TILE + x / wide},${area.y / TILE + Math.floor(y / TILE)}`);
    }
  }
  return changed;
}

/** The squares around a box on screen, with some room for an outline or a shadow. */
export function tilesAround(box: { x: number; y: number; width: number; height: number }, room = 32): Set<string> {
  const tiles = new Set<string>();
  for (let x = Math.floor((box.x - room) / TILE); x <= (box.x + box.width + room) / TILE; x += 1) {
    for (let y = Math.floor((box.y - room) / TILE); y <= (box.y + box.height + room) / TILE; y += 1) tiles.add(`${x},${y}`);
  }
  return tiles;
}

/** Whether squares lie all around others, like a frame. */
export function isAround(frame: Iterable<string>, inner: Set<string>): boolean {
  const range = (tiles: Iterable<string>, side: 0 | 1): [number, number] => {
    const numbers = [...tiles].map((tile) => Number(tile.split(",")[side]));
    return [Math.min(...numbers), Math.max(...numbers)];
  };
  return inner.size > 0 && ([0, 1] as const).every((side) => {
    const [[from, to], [first, last]] = [range(frame, side), range(inner, side)];
    return from <= first && to >= last;
  });
}

/** The part of the screen that these squares and their neighbors are in. Null when they are out of sight. */
export function areaOf(tiles: Set<string>, screen: { width: number; height: number }): { x: number; y: number; width: number; height: number } | null {
  const [columns, rows] = [0, 1].map((side) => [...tiles].map((tile) => Number(tile.split(",")[side]))) as [number[], number[]];
  const from = (numbers: number[]): number => Math.max(0, (Math.min(...numbers) - 1) * TILE);
  const [x, y] = [from(columns), from(rows)];
  const width = Math.min(screen.width, (Math.max(...columns) + 2) * TILE) - x;
  const height = Math.min(screen.height, (Math.max(...rows) + 2) * TILE) - y;
  return tiles.size === 0 || width <= 0 || height <= 0 ? null : { x, y, width, height };
}

/** These squares and the ones that touch them. */
export function withNeighbors(tiles: Set<string>): Set<string> {
  const grown = new Set<string>();
  for (const tile of tiles) {
    const [x = 0, y = 0] = tile.split(",").map(Number);
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) grown.add(`${x + dx},${y + dy}`);
  }
  return grown;
}
