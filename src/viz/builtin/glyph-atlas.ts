// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A signed distance field (SDF) atlas of glyphs, filled on demand. A glyph is drawn once with the 2D
// canvas API (an OffscreenCanvas, also in a Worker, or a canvas element), its coverage is turned into
// distances to the outline (a Euclidean distance transform of the inside and the outside) and packed
// into one single-channel texture. Text drawn from the atlas stays sharp at any size because the
// shader thresholds the interpolated distance instead of magnifying a bitmap. Any character the
// runtime's fonts can draw is added when first used; the texture grows (taller) when it is full.

import { DataTexture, LinearFilter, RedFormat, UnsignedByteType, Vector2 } from "three";
import { makeCanvas } from "./text.js";

/** The size glyphs are drawn at, in pixels per em. */
export const GLYPH_FONT_PX = 48;
/** The height of a line of text in pixels of the atlas: 1.3 em, the height a label's `height` in metres stands for. */
export const GLYPH_LINE_PX = Math.ceil(GLYPH_FONT_PX * 1.3);
/** Pixels of distance field around each glyph, and the distance (in pixels) that the field spans on each side of the outline. */
export const GLYPH_PAD = 8;

const ATLAS_WIDTH = 1024;
const START_HEIGHT = 256;
const MAX_HEIGHT = 4096;

/** A glyph's coverage as drawn by a rasterizer: `alpha` holds `width` x `height` values from 0 to 255, row by row. */
export interface GlyphBitmap {
  /** Width of the bitmap in pixels (0 for a glyph without ink, such as a space). */
  width: number;
  /** Height of the bitmap in pixels. */
  height: number;
  /** Coverage, 0 to 255, `width * height` values. */
  alpha: Uint8Array | Uint8ClampedArray;
  /** The x of the bitmap's left edge relative to the pen position, in pixels. */
  left: number;
  /** How far the pen moves after the glyph, in pixels. */
  advance: number;
}

/** Draws one character (one code point) as coverage; the bitmap is `GLYPH_LINE_PX + 2 * GLYPH_PAD` high with the line's middle at its centre. */
export interface GlyphRasterizer {
  /** The glyph of `char`, or null where the runtime cannot draw text. */
  rasterize(char: string): GlyphBitmap | null;
}

/** Where a glyph lies in the atlas, in pixels. */
export interface Glyph {
  /** Left edge in the atlas. */
  x: number;
  /** Top edge in the atlas. */
  y: number;
  /** Width in the atlas (0 for a glyph without ink). */
  w: number;
  /** Height in the atlas. */
  h: number;
  /** The x of the glyph's left edge relative to the pen, in pixels. */
  left: number;
  /** The pen advance in pixels. */
  advance: number;
}

/** Draws glyphs with the 2D canvas API in `sans-serif` at `GLYPH_FONT_PX`. */
export class CanvasGlyphRasterizer implements GlyphRasterizer {
  private probe: ReturnType<typeof makeCanvas> | undefined;

  /** The glyph of `char`, or null without a 2D canvas. */
  rasterize(char: string): GlyphBitmap | null {
    this.probe ??= makeCanvas(8, 8);
    const probe = this.probe;
    if (!probe) return null;
    const font = `${GLYPH_FONT_PX}px sans-serif`;
    probe.ctx.font = font;
    const m = probe.ctx.measureText(char) as { width: number; actualBoundingBoxLeft?: number; actualBoundingBoxRight?: number };
    const advance = m.width;
    const inkLeft = -(m.actualBoundingBoxLeft ?? 0);
    const inkRight = m.actualBoundingBoxRight ?? advance;
    const height = GLYPH_LINE_PX + 2 * GLYPH_PAD;
    if (!(inkRight > inkLeft)) return { width: 0, height, alpha: new Uint8Array(0), left: 0, advance };
    const x0 = Math.floor(Math.min(0, inkLeft));
    const x1 = Math.ceil(Math.max(advance, inkRight));
    const width = x1 - x0 + 2 * GLYPH_PAD;
    const made = makeCanvas(width, height);
    if (!made) return null;
    const ctx = made.ctx;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(char, GLYPH_PAD - x0, height / 2);
    const data = (ctx as unknown as { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } }).getImageData(0, 0, width, height).data;
    const alpha = new Uint8Array(width * height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3] as number;
    return { width, height, alpha, left: x0 - GLYPH_PAD, advance };
  }
}

const INF = 1e20;

/** One-dimensional squared distance transform (Felzenszwalb and Huttenlocher) of `n` values of `grid` starting at `offset` with `stride`. */
function edt1d(grid: Float64Array, offset: number, stride: number, n: number, f: Float64Array, v: Uint16Array, z: Float64Array): void {
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  f[0] = grid[offset] as number;
  let k = 0;
  for (let q = 1; q < n; q++) {
    f[q] = grid[offset + q * stride] as number;
    const q2 = q * q;
    let s: number;
    do {
      const r = v[k] as number;
      s = ((f[q] as number) - (f[r] as number) + q2 - r * r) / (q - r) / 2;
    } while (s <= (z[k] as number) && --k > -1);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while ((z[k + 1] as number) < q) k++;
    const r = v[k] as number;
    grid[offset + q * stride] = (f[r] as number) + (q - r) * (q - r);
  }
}

/** Two-dimensional squared distance transform in place. */
function edt(grid: Float64Array, width: number, height: number): void {
  const n = Math.max(width, height);
  const f = new Float64Array(n);
  const v = new Uint16Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < width; x++) edt1d(grid, x, width, height, f, v, z);
  for (let y = 0; y < height; y++) edt1d(grid, y * width, 1, width, f, v, z);
}

/**
 * The signed distance field of a coverage bitmap: 0.5 (128) on the outline, rising inside and falling outside,
 * spanning `GLYPH_PAD` pixels each way. Partly covered pixels seed sub-pixel distances.
 */
export function signedDistanceField(alpha: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  const size = width * height;
  const outer = new Float64Array(size);
  const inner = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const a = (alpha[i] as number) / 255;
    if (a >= 1) {
      outer[i] = 0;
      inner[i] = INF;
    } else if (a <= 0) {
      outer[i] = INF;
      inner[i] = 0;
    } else {
      const d = 0.5 - a;
      outer[i] = d > 0 ? d * d : 0;
      inner[i] = d < 0 ? d * d : 0;
    }
  }
  edt(outer, width, height);
  edt(inner, width, height);
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const d = Math.sqrt(outer[i] as number) - Math.sqrt(inner[i] as number);
    out[i] = Math.max(0, Math.min(255, Math.round(255 * (0.5 - d / (2 * GLYPH_PAD)))));
  }
  return out;
}

/**
 * The glyphs of every text drawn in one thread, in one SDF texture. Share it through `acquireGlyphAtlas`
 * and `releaseGlyphAtlas`; the texture is freed when the last user releases it. `uniforms` holds the
 * texture and its size, and is shared by every material that samples the atlas, so a material keeps
 * working when the atlas grows into a new texture.
 */
export class GlyphAtlas {
  /** `uAtlas` (the texture) and `uAtlasSize` (its width and height in pixels), to be placed in the uniforms of a material. */
  readonly uniforms: { uAtlas: { value: DataTexture }; uAtlasSize: { value: Vector2 } };
  private data: Uint8Array;
  private height = START_HEIGHT;
  private readonly ascii: (Glyph | null)[] = new Array<Glyph | null>(128).fill(null);
  private readonly others = new Map<number, Glyph | null>();
  private shelfX = 0;
  private shelfY = 0;
  private shelfH = 0;
  private dirty = false;
  /** Glyphs that did not fit into the largest atlas, drawn as nothing. */
  dropped = 0;

  /** An empty atlas that draws glyphs with `rasterizer`. */
  constructor(private readonly rasterizer: GlyphRasterizer = new CanvasGlyphRasterizer()) {
    this.data = new Uint8Array(ATLAS_WIDTH * this.height);
    this.uniforms = { uAtlas: { value: this.makeTexture() }, uAtlasSize: { value: new Vector2(ATLAS_WIDTH, this.height) } };
  }

  /** The atlas size in pixels. */
  get size(): { width: number; height: number } {
    return { width: ATLAS_WIDTH, height: this.height };
  }

  /** The number of distinct characters drawn into the atlas. */
  get glyphCount(): number {
    let n = 0;
    for (const g of this.ascii) if (g) n++;
    for (const g of this.others.values()) if (g) n++;
    return n;
  }

  /** The glyph of the code point `code`, drawn into the atlas the first time; null where it cannot be drawn. */
  glyph(code: number): Glyph | null {
    if (code < 128) {
      const g = this.ascii[code];
      if (g !== null && g !== undefined) return g;
      const made = this.draw(code);
      this.ascii[code] = made;
      return made;
    }
    const known = this.others.get(code);
    if (known !== undefined) return known;
    const made = this.draw(code);
    this.others.set(code, made);
    return made;
  }

  /** Marks the texture for upload when glyphs were added since the last call. three's texture update ranges assume four channels, so the whole single-channel texture is uploaded. */
  flush(): void {
    if (!this.dirty) return;
    this.uniforms.uAtlas.value.needsUpdate = true;
    this.dirty = false;
  }

  /** Frees the texture. */
  dispose(): void {
    this.uniforms.uAtlas.value.dispose();
  }

  private draw(code: number): Glyph | null {
    const bitmap = this.rasterizer.rasterize(String.fromCodePoint(code));
    if (!bitmap) return null;
    if (bitmap.width === 0) return { x: 0, y: 0, w: 0, h: 0, left: 0, advance: bitmap.advance };
    const w = Math.min(bitmap.width, ATLAS_WIDTH);
    const h = bitmap.height;
    if (this.shelfX + w > ATLAS_WIDTH) {
      this.shelfY += this.shelfH;
      this.shelfX = 0;
      this.shelfH = 0;
    }
    while (this.shelfY + h > this.height) {
      if (!this.grow()) {
        this.dropped++;
        return { x: 0, y: 0, w: 0, h: 0, left: 0, advance: bitmap.advance };
      }
    }
    const x = this.shelfX;
    const y = this.shelfY;
    const sdf = signedDistanceField(bitmap.alpha, bitmap.width, h);
    for (let row = 0; row < h; row++) this.data.set(sdf.subarray(row * bitmap.width, row * bitmap.width + w), (y + row) * ATLAS_WIDTH + x);
    this.shelfX += w;
    this.shelfH = Math.max(this.shelfH, h);
    this.dirty = true;
    return { x, y, w, h, left: bitmap.left, advance: bitmap.advance };
  }

  /** Doubles the height of the atlas into a new texture; false at the largest size. */
  private grow(): boolean {
    if (this.height >= MAX_HEIGHT) return false;
    this.height *= 2;
    const data = new Uint8Array(ATLAS_WIDTH * this.height);
    data.set(this.data);
    this.data = data;
    this.uniforms.uAtlas.value.dispose();
    this.uniforms.uAtlas.value = this.makeTexture();
    this.uniforms.uAtlasSize.value.set(ATLAS_WIDTH, this.height);
    this.dirty = false;
    return true;
  }

  private makeTexture(): DataTexture {
    const texture = new DataTexture(this.data, ATLAS_WIDTH, this.height, RedFormat, UnsignedByteType);
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.generateMipmaps = false;
    texture.flipY = false;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    return texture;
  }
}

let shared: GlyphAtlas | null = null;
let users = 0;

/** The thread's shared glyph atlas, created on first use; every call is matched by one `releaseGlyphAtlas`. */
export function acquireGlyphAtlas(): GlyphAtlas {
  users++;
  shared ??= new GlyphAtlas();
  return shared;
}

/** Releases one use of the shared atlas; the last release frees its texture and its glyphs. */
export function releaseGlyphAtlas(): void {
  if (users === 0) return;
  users--;
  if (users === 0 && shared) {
    shared.dispose();
    shared = null;
  }
}
