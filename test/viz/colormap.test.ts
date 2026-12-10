// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Colormaps and palettes: the lookup tables they resolve to, how they reach the shaders as 256 x 1
// textures, how a display swaps one without touching its data, and how they cross to a Worker.

import { type Points, type BufferAttribute, type DataTexture, type InterleavedBufferAttribute, type Mesh, type Object3D, type ShaderMaterial } from "three";
import { describe, expect, test } from "vitest";
import {
  BUILTIN_COLORMAPS,
  DisplayHost,
  ImageSurface,
  MapDisplay,
  createColormapTexture,
  mapPalette,
  rerunCostmapPalette,
  resolveColormap,
  serializableOptions,
  stopsToLut,
  type Display,
  type ImageMessage,
  type TopicDisplay,
} from "../../src/viz/index.js";
import { decode } from "./fixture-decode.js";

const uniform = (m: ShaderMaterial, name: string): unknown => (m.uniforms[name] as { value: unknown }).value;
const objectOf = (d: Display): Object3D => (d as unknown as { object: Object3D }).object;
const entry = (lut: Uint8Array, i: number): number[] => [...lut.subarray(i * 4, i * 4 + 4)];

describe("resolveColormap", () => {
  test("every built-in name is 256 RGBA entries and every other name throws", () => {
    for (const name of BUILTIN_COLORMAPS) {
      const lut = resolveColormap(name);
      expect(lut.length, name).toBe(1024);
      for (let i = 0; i < 256; i++) expect(lut[i * 4 + 3], `${name} ${i}`).toBe(255);
    }
    expect(() => resolveColormap("jet" as never)).toThrow(/unknown colormap "jet"/);
    expect(() => resolveColormap(null as never)).toThrow(/a colormap is a name/);
  });

  test("a resolved table is a copy: changing it changes nothing later", () => {
    const a = resolveColormap("turbo");
    a.fill(0);
    expect(resolveColormap("turbo")[4 * 128]).not.toBe(0);
  });

  test("gray is the identity ramp and rainbow runs blue to red, with the hue formula of the points shader", () => {
    const g = resolveColormap("gray");
    for (let i = 0; i < 256; i++) expect(entry(g, i)).toEqual([i, i, i, 255]);
    const r = resolveColormap("rainbow");
    expect(entry(r, 0)).toEqual([0, 0, 255, 255]);
    expect(entry(r, 255)).toEqual([255, 0, 0, 255]);
    // The hue sweep: at the middle green is full and red and blue are both low.
    expect(r[128 * 4 + 1]).toBe(255);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      const k = [1, 2 / 3, 1 / 3].map((b) => Math.min(1, Math.max(0, Math.abs(((b + (1 - t) * 0.6667) % 1) * 6 - 3) - 1)));
      for (let c = 0; c < 3; c++) expect(Math.abs((r[i * 4 + c] as number) - k[c]! * 255), `${i}/${c}`).toBeLessThanOrEqual(1);
    }
  });

  test("the depth default is a five-stop ramp from dark blue through cyan, green and yellow to red", () => {
    const d = resolveColormap("depth-rainbow");
    expect(entry(d, 0)).toEqual([26, 26, 140, 255]);
    expect(entry(d, 255)).toEqual([230, 26, 13, 255]);
    expect(d[255 * 4 + 2]).toBeLessThan(40);
  });

  test("the Rerun colormaps match the values of colormap.rs (computed in f32 and truncated)", () => {
    const at = (name: Parameters<typeof resolveColormap>[0], i: number): number[] => entry(resolveColormap(name), i);
    expect(at("turbo", 0)).toEqual([34, 23, 27, 255]);
    expect(at("turbo", 128)).toEqual([151, 250, 79, 255]);
    expect(at("turbo", 255)).toEqual([144, 12, 0, 255]);
    expect(at("viridis", 0)).toEqual([70, 1, 85, 255]);
    expect(at("viridis", 128)).toEqual([31, 144, 139, 255]);
    expect(at("viridis", 255)).toEqual([251, 231, 33, 255]);
    expect(at("plasma", 0)).toEqual([14, 5, 138, 255]);
    expect(at("plasma", 128)).toEqual([205, 71, 123, 255]);
    expect(at("plasma", 255)).toEqual([237, 246, 37, 255]);
    expect(at("magma", 0)).toEqual([0, 0, 0, 255]);
    expect(at("magma", 128)).toEqual([184, 53, 118, 255]);
    expect(at("magma", 255)).toEqual([254, 249, 186, 255]);
    expect(at("inferno", 0)).toEqual([0, 0, 0, 255]);
    expect(at("inferno", 128)).toEqual([186, 54, 81, 255]);
    expect(at("inferno", 255)).toEqual([249, 255, 167, 255]);
    expect(at("cyan-to-yellow", 0)).toEqual([0, 255, 255, 255]);
    expect(at("cyan-to-yellow", 128)).toEqual([64, 63, 62, 255]);
    expect(at("cyan-to-yellow", 255)).toEqual([255, 255, 0, 255]);
  });

  test("stops are interpolated linearly, the ends are held, and colours may be numbers, triples or quadruples", () => {
    const lut = resolveColormap({
      stops: [
        { t: 0.5, color: 0x00ff00 },
        { t: 0, color: [255, 0, 0] },
        { t: 1, color: [0, 0, 255, 0] },
      ],
    });
    expect(entry(lut, 0)).toEqual([255, 0, 0, 255]);
    expect(entry(lut, 255)).toEqual([0, 0, 255, 0]);
    // t = 128/255 is just past the middle stop.
    expect(lut[128 * 4 + 1]).toBeGreaterThan(250);
    const held = stopsToLut([{ t: 0.25, color: 0x102030 }, { t: 0.75, color: 0x405060 }]);
    expect(entry(held, 0)).toEqual([0x10, 0x20, 0x30, 255]);
    expect(entry(held, 255)).toEqual([0x40, 0x50, 0x60, 255]);
    expect(entry(stopsToLut([{ t: 0, color: 0xffffff }]), 100)).toEqual([255, 255, 255, 255]);
  });

  test("malformed stops throw", () => {
    expect(() => resolveColormap({ stops: [] })).toThrow(/at least one stop/);
    expect(() => resolveColormap({ stops: [{ t: 2, color: 0 }] })).toThrow(/t is a number from 0 to 1/);
    expect(() => resolveColormap({ stops: [{ t: 0, color: [1, 2] as never }] })).toThrow(/a colour is 0xRRGGBB/);
    expect(() => resolveColormap({ stops: [{ t: 0, color: -1 }] })).toThrow(/0xRRGGBB/);
  });

  test("a lut must be 1024 entries, as bytes or as a plain number array", () => {
    const bytes = new Uint8Array(1024).map((_, i) => i & 255);
    expect([...resolveColormap({ lut: bytes })]).toEqual([...bytes]);
    expect([...resolveColormap({ lut: Array.from(bytes) })]).toEqual([...bytes]);
    expect(() => resolveColormap({ lut: new Uint8Array(1020) })).toThrow(/1020 entries, 1024 needed/);
    expect(() => resolveColormap({ lut: [1, 2, 3] })).toThrow(/3 entries, 1024 needed/);
  });
});

describe("map palettes", () => {
  test("rerun-costmap holds the entries of colormap_costmap_srgba", () => {
    const p = rerunCostmapPalette();
    expect(entry(p, 0)).toEqual([0, 0, 0, 0]);
    expect(entry(p, 1)).toEqual([135, 217, 165, 255]);
    expect(entry(p, 49)).toEqual([190, 217, 141, 255]);
    expect(entry(p, 98)).toEqual([246, 218, 117, 255]);
    expect(entry(p, 99)).toEqual([0xd7, 0x2f, 0x21, 255]);
    expect(entry(p, 100)).toEqual([0x18, 0x6a, 0xdd, 255]);
    expect(entry(p, 101)).toEqual([0x86, 0xd9, 0xa6, 255]);
    expect(entry(p, 127)).toEqual([0x86, 0xd9, 0xa6, 255]);
    expect(entry(p, 128)).toEqual([0xd7, 0x2f, 0x21, 255]);
    expect(entry(p, 200)).toEqual([232, 144, 81, 255]);
    expect(entry(p, 254)).toEqual([0xf6, 0xda, 0x75, 255]);
    expect(entry(p, 255)).toEqual([0x70, 0x89, 0x86, 255]);
    expect([...mapPalette("rerun-costmap")]).toEqual([...p]);
  });

  test("rerun-map truncates the grey ramp where map floors the subtracted ramp, and agrees elsewhere", () => {
    const rr = mapPalette("rerun-map");
    const m = mapPalette("map");
    expect(entry(rr, 0)).toEqual([255, 255, 255, 255]);
    expect(entry(rr, 1)).toEqual([252, 252, 252, 255]);
    expect(entry(m, 1)).toEqual([253, 253, 253, 255]);
    expect(entry(rr, 100)).toEqual([0, 0, 0, 255]);
    for (let i = 100; i < 256; i++) expect(entry(rr, i), String(i)).toEqual(entry(m, i));
    expect(entry(rr, 128)).toEqual([255, 0, 0, 255]);
    expect(entry(rr, 254)).toEqual([255, 255, 0, 255]);
  });

  test("costmap is Rerun's RViz costmap palette", () => {
    const c = mapPalette("costmap");
    expect(entry(c, 0)).toEqual([0, 0, 0, 0]);
    expect(entry(c, 98)).toEqual([249, 0, 6, 255]);
    expect(entry(c, 99)).toEqual([0, 255, 255, 255]);
    expect(entry(c, 100)).toEqual([255, 0, 255, 255]);
  });

  test("a function is called with each unsigned byte and may return three or four components", () => {
    const seen: number[] = [];
    const p = mapPalette((v) => {
      seen.push(v);
      return v === 255 ? [1, 2, 3] : v === 0 ? [0, 0, 0, 0] : [v, 300, -5, 128];
    });
    expect(seen).toEqual(Array.from({ length: 256 }, (_, i) => i));
    expect(entry(p, 255)).toEqual([1, 2, 3, 255]);
    expect(entry(p, 0)).toEqual([0, 0, 0, 0]);
    expect(entry(p, 7)).toEqual([7, 255, 0, 128]);
  });

  test("a function that returns no colour, a lut of the wrong length, or an unknown name throws", () => {
    expect(() => mapPalette((() => undefined) as never)).toThrow(/palette function returned undefined for 0/);
    expect(() => mapPalette((() => [1, 2]) as never)).toThrow(/must return \[r, g, b\]/);
    expect(() => mapPalette({ lut: new Uint8Array(4) })).toThrow(/map palette lut has 4 entries/);
    expect(() => mapPalette("viridis" as never)).toThrow(/unknown map scheme/);
  });
});

describe("the textures", () => {
  test("a colormap texture is 256 x 1 RGBA and a palette swap writes it in place", () => {
    const texture = createColormapTexture(resolveColormap("gray"), "nearest");
    expect([texture.image.width, texture.image.height]).toEqual([256, 1]);
    expect(texture.image.data).toHaveLength(1024);
    expect(texture.magFilter).toBe(1003);
    expect(createColormapTexture(resolveColormap("gray")).magFilter).toBe(1006);
  });

  test("a map swaps its scheme by writing the palette texture; the cells are not uploaded again", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const map = new MapDisplay({ scheme: "costmap" });
    h.add(map);
    map.feed(decode<never>("occupancy_grid").message);
    const meshes: Mesh[] = [];
    objectOf(map).traverse((o) => (o as Mesh).isMesh && meshes.push(o as Mesh));
    const mesh = meshes[0] as Mesh;
    const material = mesh.material as ShaderMaterial;
    const cells = uniform(material, "uCells") as DataTexture;
    const palette = uniform(material, "uPalette") as DataTexture;
    const cellsVersion = cells.version;
    const paletteVersion = palette.version;
    const cellData = cells.image.data;
    for (const scheme of ["rerun-costmap", "rerun-map", { lut: new Uint8Array(1024).fill(9) }, () => [1, 2, 3, 4]] as never[]) {
      map.setOptions({ scheme });
      expect(uniform(material, "uPalette")).toBe(palette);
    }
    expect(palette.version).toBe(paletteVersion + 4);
    expect(cells.version).toBe(cellsVersion);
    expect(cells.image.data).toBe(cellData);
    expect(entry(palette.image.data as Uint8Array, 50)).toEqual([1, 2, 3, 4]);
    map.setOptions({ scheme: "rerun-costmap" });
    expect(entry(palette.image.data as Uint8Array, 99)).toEqual([0xd7, 0x2f, 0x21, 255]);
    expect(() => map.setOptions({ scheme: { lut: new Uint8Array(3) } })).toThrow(/1024 needed/);
    h.dispose();
  });

  test("a point cloud swaps its colormap through a texture and does not upload the points again", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = h.registry.create("point-cloud", { colorBy: "intensity", colormap: "turbo" }) as TopicDisplay;
    h.add(d);
    d.feed(decode<never>("point_cloud2").message);
    const points = objectOf(d) as Points;
    const material = points.material as ShaderMaterial;
    const texture = uniform(material, "uColormap") as DataTexture;
    expect(entry(texture.image.data as Uint8Array, 0)).toEqual(entry(resolveColormap("turbo"), 0));
    const buffer = (points.geometry.getAttribute("aX") as InterleavedBufferAttribute).data;
    const bufferVersion = buffer.version;
    const textureVersion = texture.version;
    const range = [...(uniform(material, "uRange") as number[])];
    for (const colormap of ["viridis", { stops: [{ t: 0, color: 0xff0000 }, { t: 1, color: 0x0000ff }] }, { lut: new Uint8Array(1024).fill(7) }] as never[]) {
      d.setOptions({ colormap, outOfRange: "wrap", alpha: 0.5, color: 0x123456, size: 5 });
      expect(uniform(material, "uColormap")).toBe(texture);
    }
    expect(texture.version).toBe(textureVersion + 3);
    expect(buffer.version).toBe(bufferVersion);
    expect(uniform(material, "uWrap")).toBe(1);
    expect(uniform(material, "uRange")).toEqual(range);
    expect(entry(texture.image.data as Uint8Array, 200)).toEqual([7, 7, 7, 7]);
    expect(material.transparent).toBe(true);
    d.setOptions({ outOfRange: "clamp", alpha: 1 });
    expect(uniform(material, "uWrap")).toBe(0);
    d.setOptions({ colormap: "gray" });
    expect(material.transparent).toBe(false);
    expect(material.depthWrite).toBe(true);
    d.setOptions({ colormap: { stops: [{ t: 0, color: [0, 0, 0, 0] }, { t: 1, color: 0xffffff }] } });
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    // A change of what the buffers hold feeds the cloud again.
    d.setOptions({ colorBy: "flat" });
    expect(uniform(material, "uMode")).toBe(0);
    h.dispose();
  });

  test("a laser scan swaps its colormap and keeps the ranges it uploaded", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = h.registry.create("laser-scan", { colorBy: "range" }) as TopicDisplay;
    h.add(d);
    d.feed(decode<never>("laser_scan").message);
    const points = objectOf(d) as Points;
    const material = points.material as ShaderMaterial;
    const attribute = points.geometry.getAttribute("aRange") as BufferAttribute;
    const value = points.geometry.getAttribute("aValue") as BufferAttribute;
    const versions = [attribute.version, value.version];
    d.setOptions({ colormap: "magma", outOfRange: "wrap" });
    expect([attribute.version, value.version]).toEqual(versions);
    expect(uniform(material, "uWrap")).toBe(1);
    expect(entry((uniform(material, "uColormap") as DataTexture).image.data as Uint8Array, 255)).toEqual([254, 249, 186, 255]);
    h.dispose();
  });

  test("an image surface swaps its colormap in place and does not upload the pixels again", () => {
    const s = new ImageSurface();
    s.feed(decode<ImageMessage>("image_depth16").message);
    const palette = uniform(s.material, "uColormap") as DataTexture;
    const pixels = uniform(s.material, "uData") as DataTexture;
    expect(entry(palette.image.data as Uint8Array, 0)).toEqual(entry(resolveColormap("depth-rainbow"), 0));
    const pixelVersion = pixels.version;
    const version = palette.version;
    s.setStyle({ colormap: "turbo", outOfRange: "wrap" });
    expect(uniform(s.material, "uColormap")).toBe(palette);
    expect(palette.version).toBe(version + 1);
    expect(pixels.version).toBe(pixelVersion);
    expect(uniform(s.material, "uWrap")).toBe(1);
    s.setStyle({ colormap: { stops: [{ t: 0, color: [0, 0, 0, 0] }, { t: 1, color: 0xffffff }] } });
    expect(s.material.transparent).toBe(true);
    s.setStyle({ colormap: "gray" });
    expect(s.material.transparent).toBe(false);
    expect(() => s.setStyle({ colormap: { lut: new Uint8Array(8) } })).toThrow(/1024 needed/);
  });
});

describe("options in Worker mode", () => {
  test("a function palette crosses as its table, and the result clones", () => {
    const out = serializableOptions({ topic: "/map", scheme: (v: number) => [v, 0, 0, 255], alpha: 0.5 });
    expect(out["topic"]).toBe("/map");
    const cloned = structuredClone(out) as { scheme: { lut: Uint8Array } };
    expect(cloned.scheme.lut).toBeInstanceOf(Uint8Array);
    expect(entry(cloned.scheme.lut, 77)).toEqual([77, 0, 0, 255]);
  });

  test("custom colormaps of every form clone, and number arrays become bytes", () => {
    const lut = Array.from({ length: 1024 }, (_, i) => i & 255);
    const a = serializableOptions({ colormap: { lut } });
    expect((a["colormap"] as { lut: unknown }).lut).toBeInstanceOf(Uint8Array);
    const b = serializableOptions({ scheme: { lut }, colormap: { stops: [{ t: 0, color: 0xff0000 }, { t: 1, color: [0, 0, 255] }] } });
    const cloned = structuredClone(b) as { scheme: { lut: Uint8Array }; colormap: { stops: unknown[] } };
    expect(cloned.scheme.lut).toHaveLength(1024);
    expect(cloned.colormap.stops).toHaveLength(2);
    expect(serializableOptions({ colormap: "turbo", scheme: "rerun-map" })).toEqual({ colormap: "turbo", scheme: "rerun-map" });
  });

  test("a malformed colormap or palette throws at the call, not as an error from the Worker", () => {
    expect(() => serializableOptions({ colormap: { lut: [1, 2] } })).toThrow(/1024 needed/);
    expect(() => serializableOptions({ scheme: () => 5 })).toThrow(/palette function returned/);
    expect(() => serializableOptions({ colormap: "nope" })).toThrow(/unknown colormap/);
  });

  test("the cloned options build the same palette as the original on the receiving side", () => {
    const options = { scheme: (v: number) => [255 - v, v, 0] as [number, number, number] };
    const received = structuredClone(serializableOptions(options)) as { scheme: { lut: Uint8Array } };
    expect([...mapPalette(received.scheme)]).toEqual([...mapPalette(options.scheme)]);
  });
});
