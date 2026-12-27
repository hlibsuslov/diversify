import { crc32, deflateSync, inflateSync } from "node:zlib";
import glyphs from "./glyphs.json" with { type: "json" };

/**
 * The little drawing the bot's picture needs: filled shapes, text and one ready image, anti-aliased, to a PNG. Written here rather than taken from a
 * library because this process holds the vault's keys, and every image library with text is a native binary.
 */

export type Rgb = readonly [number, number, number];
export type Weight = "medium" | "bold";
/** Red, green, blue and alpha of each pixel, deflated, in base64 (scripts/mascot/telegram/card.py writes one). */
export interface Pixels {
  width: number;
  height: number;
  rgba: string;
}
type Point = readonly [number, number];
type Glyph = [advance: number, outline: string];

const FONTS = { medium: glyphs.medium as unknown as Record<string, Glyph>, bold: glyphs.bold as unknown as Record<string, Glyph> };
/** Straight pieces a curve is drawn with: letters are at most about a hundred pixels tall. */
const CURVE_STEPS = 8;
/** Cubic approximation of a quarter circle. */
const KAPPA = 0.5523;

export const hex = (color: string): Rgb => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as unknown as Rgb;

/** An outline of absolute M, L, Q, C and Z commands as closed polygons, each point through `at`. */
function polygons(outline: string, at: (x: number, y: number) => Point): Point[][] {
  const out: Point[][] = [];
  let shape: Point[] = [];
  let [x, y] = [0, 0];
  for (const [, command, args] of outline.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const n = args!.trim().split(/\s+/).map(Number);
    if (command === "Z") continue;
    if (command === "M") {
      shape = [];
      out.push(shape);
    }
    const from: Point = [x, y];
    const curve = command === "Q" || command === "C" ? [from, ...pairs(n)] : null;
    if (curve) for (let i = 1; i <= CURVE_STEPS; i++) shape.push(at(...bezier(curve, i / CURVE_STEPS)));
    else for (const p of pairs(n)) shape.push(at(...p));
    [x, y] = [n.at(-2)!, n.at(-1)!]; // every command but Z has a point
  }
  return out;
}

const pairs = (n: number[]): Point[] => Array.from({ length: n.length / 2 }, (_, i) => [n[i * 2]!, n[i * 2 + 1]!]);

function bezier(points: readonly Point[], t: number): Point {
  if (points.length === 1) return points[0]!;
  return bezier(
    points.slice(1).map((p, i) => [points[i]![0] + (p[0] - points[i]![0]) * t, points[i]![1] + (p[1] - points[i]![1]) * t]),
    t,
  );
}

export class Canvas {
  readonly width: number;
  readonly height: number;
  private rgb: Uint8Array;

  constructor(width: number, height: number, background: Rgb) {
    this.width = width;
    this.height = height;
    this.rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < this.rgb.length; i++) this.rgb[i] = background[i % 3]!;
  }

  /** Fills closed polygons; one drawn the other way round inside another is a hole. */
  private fill(shapes: Point[][], color: Rgb): void {
    const xs = shapes.flat().map((p) => p[0]);
    const ys = shapes.flat().map((p) => p[1]);
    if (xs.length === 0) return;
    const left = Math.floor(Math.min(...xs));
    const top = Math.floor(Math.min(...ys));
    const w = Math.ceil(Math.max(...xs)) - left + 2;
    const h = Math.ceil(Math.max(...ys)) - top + 1;
    // Each cell: how much the shape's cover changes there. Summed along a row it is the cover of every pixel.
    const cover = new Float32Array(w * h);
    for (const shape of shapes)
      for (let i = 0; i < shape.length; i++) {
        const [a, b] = [shape[i]!, shape[(i + 1) % shape.length]!];
        edge(cover, w, [a[0] - left, a[1] - top], [b[0] - left, b[1] - top]);
      }
    for (let row = 0; row < h; row++) {
      let sum = 0;
      for (let col = 0; col < w; col++) {
        sum += cover[row * w + col]!;
        const [x, y] = [left + col, top + row];
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
        const alpha = Math.min(1, Math.abs(sum));
        if (alpha < 0.004) continue;
        const at = (y * this.width + x) * 3;
        for (let c = 0; c < 3; c++) this.rgb[at + c] = Math.round(this.rgb[at + c]! * (1 - alpha) + color[c]! * alpha);
      }
    }
  }

  /** A rectangle with round corners, as far as its size allows. */
  rect(x: number, y: number, width: number, height: number, radius: number, color: Rgb): void {
    if (width <= 0 || height <= 0) return;
    const r = Math.min(radius, width / 2, height / 2);
    const k = r * (1 - KAPPA);
    const [x1, y1] = [x + width, y + height];
    const outline = `M${x + r} ${y}L${x1 - r} ${y}C${x1 - k} ${y} ${x1} ${y + k} ${x1} ${y + r}L${x1} ${y1 - r}C${x1} ${y1 - k} ${x1 - k} ${y1} ${x1 - r} ${y1}L${x + r} ${y1}C${x + k} ${y1} ${x} ${y1 - k} ${x} ${y1 - r}L${x} ${y + r}C${x} ${y + k} ${x + k} ${y} ${x + r} ${y}Z`;
    this.fill(
      polygons(outline, (px, py) => [px, py]),
      color,
    );
  }

  /** One line of text on its baseline; characters the font lacks are left out. Returns its width. */
  text(text: string, x: number, baseline: number, size: number, weight: Weight, color: Rgb, align: "left" | "right" = "left"): number {
    const width = textWidth(text, size, weight);
    const scale = size / glyphs.em;
    let pen = align === "right" ? x - width : x;
    for (const c of text) {
      const glyph = FONTS[weight][c];
      if (!glyph) continue;
      const origin = pen;
      this.fill(
        polygons(glyph[1], (gx, gy) => [origin + gx * scale, baseline - gy * scale]),
        color,
      );
      pen += glyph[0] * scale;
    }
    return width;
  }

  /** Ready pixels with their alpha, at their own size: whole coordinates only. */
  image(picture: Pixels, x: number, y: number): void {
    const rgba = inflateSync(Buffer.from(picture.rgba, "base64"));
    for (let row = Math.max(0, -y); row < Math.min(picture.height, this.height - y); row++)
      for (let col = Math.max(0, -x); col < Math.min(picture.width, this.width - x); col++) {
        const from = (row * picture.width + col) * 4;
        const at = ((y + row) * this.width + x + col) * 3;
        const alpha = rgba[from + 3]! / 255;
        for (let c = 0; c < 3; c++) this.rgb[at + c] = Math.round(this.rgb[at + c]! * (1 - alpha) + rgba[from + c]! * alpha);
      }
  }

  png(): Buffer {
    const stride = this.width * 3;
    const raw = Buffer.alloc((stride + 1) * this.height); // a filter byte (0: none) before each row
    for (let y = 0; y < this.height; y++) raw.set(this.rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    const header = Buffer.alloc(13);
    header.writeUInt32BE(this.width, 0);
    header.writeUInt32BE(this.height, 4);
    header.set([8, 2, 0, 0, 0], 8); // 8 bits a channel, RGB
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]);
  }
}

export function textWidth(text: string, size: number, weight: Weight): number {
  let width = 0;
  for (const c of text) width += FONTS[weight][c]?.[0] ?? 0;
  return (width * size) / glyphs.em;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  out.set(body, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** Adds one edge to the cover buffer: the exact area it leaves to its right in each cell it crosses. */
function edge(cover: Float32Array, w: number, a: Point, b: Point): void {
  if (a[1] === b[1]) return;
  const down = a[1] < b[1];
  const [p, q] = down ? [a, b] : [b, a];
  const slope = (q[0] - p[0]) / (q[1] - p[1]);
  let x = p[0];
  for (let row = Math.floor(p[1]); row < Math.ceil(q[1]); row++) {
    const dy = Math.min(row + 1, q[1]) - Math.max(row, p[1]);
    const next = x + slope * dy;
    const [x0, x1] = x < next ? [x, next] : [next, x];
    const signed = down ? dy : -dy;
    const first = Math.floor(x0);
    const last = Math.max(first, Math.ceil(x1) - 1);
    let before = 0;
    for (let col = first; col <= last; col++) {
      // The part of this edge's height that is to the left of the cell's far side, less what the cell itself is missing.
      const [from, to] = [Math.max(x0, col), Math.min(x1, col + 1)];
      const share = x1 > x0 ? (to - from) / (x1 - x0) : 1;
      const inside = share * (col + 1 - (from + to) / 2);
      cover[row * w + col]! += signed * (inside + before);
      before = share - inside;
    }
    cover[row * w + last + 1]! += signed * before;
    x = next;
  }
}
