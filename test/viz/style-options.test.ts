// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The colour and opacity options of the displays that draw coloured geometry: each is accepted at
// construction and changed through setOptions without a new message.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Color, InstancedMesh, LineBasicMaterial, type InterleavedBufferAttribute, type LineSegments, type Material, type Mesh, type Object3D, type ShaderMaterial } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CameraDisplay, DisplayHost, MarkerDisplay, TfDisplay, type Display, type TopicDisplay } from "../../src/viz/index.js";
import { ThickLines } from "../../src/viz/builtin/thick-lines.js";
import { RingMarkers, ScreenRect } from "../../src/viz/overlay.js";
import { stubGlyphCanvas } from "./fake-canvas.js";
import { decode } from "./fixture-decode.js";

afterEach(() => vi.unstubAllGlobals());

const objectOf = (d: Display): Object3D => (d as unknown as { object: Object3D }).object;
const host = (): DisplayHost => new DisplayHost({ fixedFrame: "map" });

function materials(root: Object3D): Material[] {
  const out = new Set<Material>();
  root.traverse((o) => {
    const m = (o as { material?: Material | Material[] }).material;
    for (const x of Array.isArray(m) ? m : m ? [m] : []) out.add(x);
  });
  return [...out];
}

/** The opacity a material draws with: a shaded material's `uAlpha`, a thick line's colour alpha, or `opacity`. */
function alphaOf(m: Material): number {
  const u = (m as ShaderMaterial).uniforms as Record<string, { value: unknown }> | undefined;
  if (u?.["uAlpha"]) return u["uAlpha"].value as number;
  if (u?.["uColor"] && Array.isArray(u["uColor"].value)) return (u["uColor"].value as number[])[3] as number;
  return m.opacity;
}

function topic(h: DisplayHost, type: string, options: Record<string, unknown> = {}): TopicDisplay {
  const d = h.registry.create(type, options) as TopicDisplay;
  h.add(d);
  return d;
}

describe("alpha", () => {
  test.each(["grid", "axes"])("%s takes alpha at construction and through setOptions", (type) => {
    const h = host();
    const d = h.registry.create(type, { alpha: 0.4 });
    h.add(d);
    const m = materials(objectOf(d))[0] as LineBasicMaterial;
    expect(m.opacity).toBe(0.4);
    expect(m.transparent).toBe(true);
    d.setOptions?.({ alpha: 1 });
    expect(m.opacity).toBe(1);
    expect(m.transparent).toBe(false);
    h.dispose();
  });

  test("changing the alpha of a grid or axes display leaves its geometry alone", () => {
    const h = host();
    for (const type of ["grid", "axes"]) {
      const d = h.registry.create(type, {});
      h.add(d);
      const geometry = (objectOf(d) as LineSegments).geometry;
      const position = geometry.getAttribute("position");
      d.setOptions?.({ alpha: 0.5, ...(type === "grid" ? { color: 0xff0000 } : {}) });
      expect(geometry.getAttribute("position")).toBe(position);
    }
    h.dispose();
  });

  test.each(["wrench", "twist", "accel"] as const)("%s arrows take alpha", (type) => {
    const h = host();
    const d = topic(h, type, { alpha: 0.3 });
    d.feed(decode<never>(`${type === "wrench" ? "wrench" : type}_stamped`).message);
    const meshes: InstancedMesh[] = [];
    objectOf(d).traverse((o) => (o as InstancedMesh).isInstancedMesh && meshes.push(o as InstancedMesh));
    expect(meshes.length).toBeGreaterThan(0);
    for (const m of meshes) expect(alphaOf(m.material as Material)).toBe(0.3);
    d.setOptions({ alpha: 0.8 });
    for (const m of meshes) expect(alphaOf(m.material as Material)).toBe(0.8);
    h.dispose();
  });

  test("imu axes and arrow share the alpha", () => {
    const h = host();
    const d = topic(h, "imu", { alpha: 0.25 });
    d.feed(decode<never>("imu").message);
    const all = materials(objectOf(d));
    expect(all.length).toBeGreaterThan(0);
    for (const m of all) expect(alphaOf(m)).toBe(0.25);
    d.setOptions({ alpha: 0.75 });
    for (const m of materials(objectOf(d))) expect(alphaOf(m)).toBe(0.75);
    h.dispose();
  });

  test("a path draws its line and its pose glyphs with the alpha", () => {
    const h = host();
    const d = topic(h, "path", { poses: "arrows", alpha: 0.5 });
    d.feed(decode<never>("path").message);
    for (const m of materials(objectOf(d))) expect(alphaOf(m)).toBe(0.5);
    d.setOptions({ alpha: 0.9 });
    for (const m of materials(objectOf(d))) expect(alphaOf(m)).toBe(0.9);
    h.dispose();
  });

  test("the pose displays, the covariance ellipsoid, point, range and grid cells keep their alpha options", () => {
    const h = host();
    for (const [type, fixture, key] of [
      ["pose", "pose_stamped", "alpha"],
      ["pose-array", "pose_array", "alpha"],
      ["odometry", "odometry", "alpha"],
      ["pose-covariance", "pose_with_covariance_stamped", "covarianceAlpha"],
      ["point-stamped", "point_stamped", "alpha"],
      ["range", "range", "alpha"],
      ["grid-cells", "grid_cells", "alpha"],
      ["polygon", "polygon_stamped", "alpha"],
    ] as const) {
      const d = topic(h, type, { [key]: 0.35 });
      d.feed(decode<never>(fixture).message);
      expect(materials(objectOf(d)).map(alphaOf), type).toContain(0.35);
      d.setOptions({ [key]: 0.6 });
      expect(materials(objectOf(d)).map(alphaOf), type).toContain(0.6);
    }
    h.dispose();
  });

  test("the tf display applies its alpha to the axes, the links and the names", () => {
    stubGlyphCanvas();
    const h = host();
    const d = new TfDisplay({ alpha: 0.2 });
    h.add(d);
    h.tf.setTransform("map", "base", 0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, true);
    h.update(0);
    // The names carry their opacity per glyph instance (the last of the 14 floats of each).
    const names = objectOf(d).children.find((c) => (c as Mesh).geometry?.getAttribute("iColor") !== undefined) as Mesh;
    const nameAlpha = (): number => ((names.geometry.getAttribute("iColor") as InterleavedBufferAttribute).data.array[13] as number);
    const shaded = (): Material[] => materials(objectOf(d)).filter((m) => m !== names.material);
    expect(shaded().map(alphaOf).every((a) => a === 0.2)).toBe(true);
    expect(nameAlpha()).toBeCloseTo(0.2, 6);
    d.setOptions({ alpha: 0.7 });
    h.update(1);
    const all = shaded();
    expect(all.length).toBeGreaterThan(0);
    for (const m of all) expect(alphaOf(m)).toBe(0.7);
    expect(nameAlpha()).toBeCloseTo(0.7, 6);
    h.dispose();
  });

  test("the camera display fades its frustum lines with the image", () => {
    const d = new CameraDisplay({ alpha: 0.3, color: 0x00ff00 });
    const line = (objectOf(d).children.find((c) => (c as LineSegments).isLineSegments) as LineSegments).material as LineBasicMaterial;
    expect(line.opacity).toBe(0.3);
    expect(line.transparent).toBe(true);
    d.setOptions({ alpha: 1, color: 0xff0000 });
    expect(line.opacity).toBe(1);
    expect(line.color.getHex()).toBe(0xff0000);
  });
});

describe("colour reaches the canvas as given", () => {
  const COLOR = 0x3f8cff;
  const srgb = [0x3f, 0x8c, 0xff].map((v) => v / 255);

  /** The colours the shader materials under `root` write to the canvas, in sRGB. */
  function canvasColours(root: Object3D): number[][] {
    const out: number[][] = [];
    for (const m of materials(root) as ShaderMaterial[]) {
      const value = m.uniforms?.["uColor"]?.value as Color | number[] | undefined;
      if (!value) continue;
      const raw = Array.isArray(value) ? value.slice(0, 3) : [value.r, value.g, value.b];
      const encodes = m.fragmentShader.includes("#include <colorspace_fragment>");
      out.push(encodes ? new Color().setRGB(raw[0] as number, raw[1] as number, raw[2] as number).convertLinearToSRGB().toArray() : raw);
    }
    return out;
  }

  const expectColour = (colours: number[][], what: string): void => {
    expect(colours.length, what).toBeGreaterThan(0);
    for (const c of colours) c.forEach((v, i) => expect(v, what).toBeCloseTo(srgb[i] as number, 2));
  };

  test.each([
    ["path", "path", {}],
    ["polygon", "polygon_stamped", {}],
    ["laser-scan", "laser_scan", { colorMode: "flat" }],
    ["point-cloud", "point_cloud2", { colorMode: "flat" }],
  ] as const)("%s, at construction and through setOptions", (type, fixture, options) => {
    const h = host();
    const made = topic(h, type, { ...options, color: COLOR });
    made.feed(decode<never>(fixture).message);
    expectColour(canvasColours(objectOf(made)), "construction");
    const changed = topic(h, type, { ...options, color: 0xffffff });
    changed.feed(decode<never>(fixture).message);
    changed.setOptions({ color: COLOR });
    expectColour(canvasColours(objectOf(changed)), "setOptions");
    h.dispose();
  });

  test("the rings, rectangle and lines the tools draw", () => {
    expectColour(canvasColours(new RingMarkers({ color: COLOR, sizePx: 10, capacity: 1 }).object), "ring");
    expectColour(canvasColours(new ScreenRect(COLOR).object), "rectangle");
    expectColour(canvasColours(new ThickLines({ color: COLOR }).object), "line");
  });

  test("no shader takes a linear colour without encoding its output", () => {
    const root = path.join(import.meta.dirname, "../../src/viz");
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts") || file === "gpu.ts") continue;
      const source = readFileSync(path.join(root, file), "utf8");
      if (!source.includes("gl_FragColor") || source.includes("#include <colorspace_fragment>")) continue;
      expect(source, `${file}: use canvasColor`).not.toMatch(/new Color\(|\.setHex\(/);
    }
  });
});

describe("marker alpha and colour", () => {
  type Marker = { color: { r: number; g: number; b: number; a: number } };
  type MarkerArray = { markers: Marker[] };

  function shapes(options: Record<string, unknown> = {}): { h: DisplayHost; d: MarkerDisplay } {
    const h = host();
    const d = new MarkerDisplay("marker-array", options);
    h.add(d);
    d.feed(decode<MarkerArray>("marker_array_shapes").message as never);
    return { h, d };
  }

  function instanceColours(root: Object3D): number[][] {
    const out: number[][] = [];
    root.traverse((o) => {
      const m = o as InstancedMesh;
      if (m.isInstancedMesh && m.instanceColor && m.count > 0) out.push([...(m.instanceColor.array as Float32Array).slice(0, 3)]);
    });
    return out;
  }

  test("a colour override replaces every marker's colour and clearing it brings the markers' own back", () => {
    const { h, d } = shapes();
    const own = instanceColours(objectOf(d));
    expect(own.length).toBeGreaterThan(0);
    d.setOptions({ color: 0xff8000 });
    for (const c of instanceColours(objectOf(d))) {
      expect(c[0]).toBeCloseTo(1, 5);
      expect(c[1]).toBeCloseTo(128 / 255, 2);
      expect(c[2]).toBeCloseTo(0, 5);
    }
    d.setOptions({ color: null });
    expect(instanceColours(objectOf(d))).toEqual(own);
    h.dispose();
  });

  test("alpha multiplies the opacity of every marker and is changed without a new message", () => {
    const { h, d } = shapes({ alpha: 0.5 });
    const drawn = (): number[] => {
      const out: number[] = [];
      objectOf(d).traverse((o) => {
        const m = o as InstancedMesh;
        if (m.isInstancedMesh && m.count > 0) out.push(alphaOf(m.material as Material));
      });
      return out;
    };
    const before = drawn();
    expect(before.length).toBeGreaterThan(0);
    for (const a of before) expect(a).toBeLessThanOrEqual(0.5 + 1e-6);
    d.setOptions({ alpha: 1 });
    expect(Math.max(...drawn())).toBeGreaterThan(Math.max(...before));
    h.dispose();
  });
});
