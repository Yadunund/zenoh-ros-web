// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The glyph atlas (signed distance fields packed on demand, growth, the shared atlas's lifetime) and
// the labels drawn from it (layout, line breaks, code points beyond the BMP, picking, disposal).

import { Ray, Vector3, type InstancedBufferGeometry, type InterleavedBufferAttribute, type Texture } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { acquireGlyphAtlas, GLYPH_LINE_PX, GLYPH_PAD, GlyphAtlas, releaseGlyphAtlas, signedDistanceField, type GlyphBitmap, type GlyphRasterizer } from "../../src/viz/builtin/glyph-atlas.js";
import { GlyphText } from "../../src/viz/builtin/glyph-text.js";
import { stubGlyphCanvas } from "./fake-canvas.js";

afterEach(() => vi.unstubAllGlobals());

/** Draws every character as a solid `w` x `h` block with `GLYPH_PAD` of empty border. */
class BlockRasterizer implements GlyphRasterizer {
  calls = 0;
  constructor(
    private readonly w = 40,
    private readonly h = GLYPH_LINE_PX,
  ) {}
  rasterize(): GlyphBitmap {
    this.calls++;
    const width = this.w + 2 * GLYPH_PAD;
    const height = this.h + 2 * GLYPH_PAD;
    const alpha = new Uint8Array(width * height);
    for (let y = GLYPH_PAD; y < height - GLYPH_PAD; y++) alpha.fill(255, y * width + GLYPH_PAD, y * width + width - GLYPH_PAD);
    return { width, height, alpha, left: -GLYPH_PAD, advance: this.w };
  }
}

const watch = (t: Texture): { disposed: number } => {
  const w = { disposed: 0 };
  t.addEventListener("dispose", () => w.disposed++);
  return w;
};

describe("signedDistanceField", () => {
  test("is 0.5 on the outline, rises inside and falls outside, over GLYPH_PAD pixels each way", () => {
    const w = 40;
    const alpha = new Uint8Array(w);
    alpha.fill(255, 20);
    const row = signedDistanceField(alpha, w, 1);
    // Pixel 20 is the first inside; the outline lies between 19 and 20.
    expect(row[19]).toBeLessThan(128);
    expect(row[20]).toBeGreaterThan(128);
    for (let x = 1; x < w; x++) expect(row[x] as number).toBeGreaterThanOrEqual(row[x - 1] as number);
    expect(row[0]).toBe(0);
    expect(row[w - 1]).toBe(255);
    expect(Math.abs((row[20] as number) + (row[19] as number) - 255)).toBeLessThanOrEqual(2);
  });

  test("a half-covered pixel sits on the outline", () => {
    const alpha = Uint8Array.from([0, 0, 0, 128, 255, 255, 255]);
    const row = signedDistanceField(alpha, alpha.length, 1);
    expect(Math.abs((row[3] as number) - 128)).toBeLessThanOrEqual(2);
  });
});

describe("GlyphAtlas", () => {
  test("draws each character once, packs them without overlap and marks the texture for upload", () => {
    const r = new BlockRasterizer();
    const atlas = new GlyphAtlas(r);
    const texture = atlas.uniforms.uAtlas.value;
    const version = texture.version;
    const a = atlas.glyph(65);
    const b = atlas.glyph(66);
    expect(atlas.glyph(65)).toBe(a);
    expect(r.calls).toBe(2);
    expect(a && b && (a.x + a.w <= b.x || a.y + a.h <= b.y)).toBe(true);
    expect(atlas.glyphCount).toBe(2);
    atlas.flush();
    expect(texture.version).toBeGreaterThan(version);
    const data = texture.image.data as Uint8Array;
    const centre = data[((a?.y ?? 0) + Math.floor((a?.h ?? 0) / 2)) * atlas.size.width + (a?.x ?? 0) + Math.floor((a?.w ?? 0) / 2)] as number;
    expect(centre).toBeGreaterThan(200);
    atlas.dispose();
  });

  test("grows taller into a new texture when full, keeping the glyphs it has, and drops glyphs past the largest size", () => {
    const r = new BlockRasterizer(240, 200);
    const atlas = new GlyphAtlas(r);
    const first = atlas.uniforms.uAtlas.value;
    const w = watch(first);
    const start = atlas.size.height;
    const glyphs = [];
    for (let c = 0; c < 8; c++) glyphs.push(atlas.glyph(0x4e00 + c));
    expect(atlas.size.height).toBeGreaterThan(start);
    expect(w.disposed).toBe(1);
    expect(atlas.uniforms.uAtlas.value).not.toBe(first);
    expect(atlas.uniforms.uAtlasSize.value.y).toBe(atlas.size.height);
    // The first glyph's pixels are in the grown data.
    const g = glyphs[0];
    const data = atlas.uniforms.uAtlas.value.image.data as Uint8Array;
    expect(data[((g?.y ?? 0) + 100) * atlas.size.width + (g?.x ?? 0) + 100]).toBeGreaterThan(200);
    for (let c = 8; c < 400; c++) atlas.glyph(0x4e00 + c);
    expect(atlas.size.height).toBe(4096);
    expect(atlas.dropped).toBeGreaterThan(0);
    atlas.dispose();
  });

  test("the shared atlas lives while it has users and frees its texture with the last", () => {
    const a = acquireGlyphAtlas();
    const b = acquireGlyphAtlas();
    expect(b).toBe(a);
    const w = watch(a.uniforms.uAtlas.value);
    releaseGlyphAtlas();
    expect(w.disposed).toBe(0);
    releaseGlyphAtlas();
    expect(w.disposed).toBe(1);
    const c = acquireGlyphAtlas();
    expect(c).not.toBe(a);
    releaseGlyphAtlas();
  });
});

/** The glyph instances of a label set as { offset x, offset y, scale, colour } per glyph. */
function instances(t: GlyphText): { ox: number; oy: number; scale: number; rgba: number[]; anchor: number[] }[] {
  const g = t.object.geometry as InstancedBufferGeometry;
  const a = (g.getAttribute("iAnchor") as InterleavedBufferAttribute).data.array as Float32Array;
  return Array.from({ length: g.instanceCount }, (_, i) => {
    const o = i * 14;
    return { anchor: [a[o], a[o + 1], a[o + 2]] as number[], ox: a[o + 7] as number, oy: a[o + 8] as number, scale: a[o + 9] as number, rgba: Array.from(a.subarray(o + 10, o + 14)) };
  });
}

describe("GlyphText", () => {
  test("centres a label on its anchor, one instance per inked character, height metres per line", () => {
    stubGlyphCanvas();
    const t = new GlyphText();
    t.begin();
    expect(t.add("ab c", 1, 2, 3, 0.5, 1, 0.5, 0, 0.8)).toBe(0);
    t.commit();
    // Four characters of 20 px advance: 80 px wide, so the pen starts at -40; the space has no ink. A glyph's
    // bitmap starts GLYPH_PAD before its pen position.
    const g = instances(t);
    expect(g).toHaveLength(3);
    expect(g.map((x) => x.ox)).toEqual([-40 - GLYPH_PAD, -20 - GLYPH_PAD, 20 - GLYPH_PAD]);
    expect(g[0]?.anchor).toEqual([1, 2, 3]);
    expect(g[0]?.scale).toBeCloseTo(0.5 / GLYPH_LINE_PX, 9);
    expect(g[0]?.rgba[0]).toBe(1);
    expect(g[0]?.rgba[1]).toBe(0.5);
    expect(g[0]?.rgba[3]).toBeCloseTo(0.8, 6);
    // The glyph quad (a line plus padding high) is centred vertically on the anchor.
    expect(g[0]?.oy).toBe(-(GLYPH_LINE_PX + 2 * GLYPH_PAD) / 2);
    expect(t.object.visible).toBe(true);
    t.dispose();
  });

  test("a line break starts a new centred line below; a character beyond the BMP is one glyph", () => {
    stubGlyphCanvas();
    const t = new GlyphText();
    t.begin();
    t.add("ab\n\u{1F600}", 0, 0, 0, 1, 1, 1, 1, 1);
    t.commit();
    const g = instances(t);
    expect(g).toHaveLength(3);
    const h = GLYPH_LINE_PX + 2 * GLYPH_PAD;
    expect(g.map((x) => x.oy)).toEqual([GLYPH_LINE_PX / 2 - h / 2, GLYPH_LINE_PX / 2 - h / 2, -GLYPH_LINE_PX / 2 - h / 2]);
    // The emoji is 40 px wide (one code point), centred on its own line.
    expect(g[2]?.ox).toBe(-20 - GLYPH_PAD);
    t.dispose();
  });

  test("rebuilding reuses the buffer, an empty label draws nothing and an empty set hides the mesh", () => {
    stubGlyphCanvas();
    const t = new GlyphText();
    t.begin();
    t.add("abc", 0, 0, 0, 1, 1, 1, 1, 1);
    t.commit();
    const attribute = (t.object.geometry as InstancedBufferGeometry).getAttribute("iAnchor");
    t.begin();
    expect(t.add("", 0, 0, 0, 1, 1, 1, 1, 1)).toBe(-1);
    expect(t.add("   ", 0, 0, 0, 1, 1, 1, 1, 1)).toBe(-1);
    expect(t.add("xy", 0, 0, 0, 1, 1, 1, 1, 1)).toBe(0);
    t.commit();
    expect((t.object.geometry as InstancedBufferGeometry).getAttribute("iAnchor")).toBe(attribute);
    expect(t.glyphCount).toBe(2);
    t.begin();
    t.commit();
    expect(t.object.visible).toBe(false);
    t.dispose();
  });

  test("a ray picks the nearest label it passes within its width and height", () => {
    stubGlyphCanvas();
    const t = new GlyphText();
    t.begin();
    t.add("abcd", 0, 0, 0, 1, 1, 1, 1, 1);
    t.add("abcd", 0, 0, -5, 1, 1, 1, 1, 1);
    t.commit();
    // Looking along -y: the label is about 80/81 m wide and 1 m high around the origin.
    const down = (x: number, z: number): Ray => new Ray(new Vector3(x, 10, z), new Vector3(0, -1, 0));
    expect(t.pickRay(down(0.4, 0.2), 0.01)).toEqual({ index: 0, distance: 10 });
    expect(t.pickRay(down(0.8, 0), 0.01)).toBeNull();
    expect(t.pickRay(down(0, 0.7), 0.01)).toBeNull();
    expect(t.pickRay(down(0, -5), 0.01)?.index).toBe(1);
    t.dispose();
  });

  test("disposing every label set frees the atlas texture and the buffers", () => {
    stubGlyphCanvas();
    const a = new GlyphText();
    const b = new GlyphText({ depthTest: false, renderOrder: 10 });
    a.begin();
    a.add("hello", 0, 0, 0, 1, 1, 1, 1, 1);
    a.commit();
    const texture = watch(a.object.material.uniforms["uAtlas"]?.value as Texture);
    let geometry = 0;
    a.object.geometry.addEventListener("dispose", () => geometry++);
    a.dispose();
    a.dispose();
    expect([texture.disposed, geometry]).toEqual([0, 1]);
    expect(b.object.material.depthTest).toBe(false);
    b.dispose();
    expect(texture.disposed).toBe(1);
  });
});
