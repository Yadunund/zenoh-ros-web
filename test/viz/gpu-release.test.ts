// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { BufferGeometry, Group, Line, LineBasicMaterial, ShaderMaterial, Texture, type Points } from "three";
import { MeshLoader } from "../../src/viz/builtin/marker/mesh-loader.js";
import { createVisual, MarkerType, type VisualHost } from "../../src/viz/builtin/marker/visuals.js";
import { DisplayHost, type TopicDisplay } from "../../src/viz/index.js";
import { ringOf } from "../../src/viz/builtin/decay.js";
import { disposeObject } from "../../src/viz/gpu.js";

/** Counts the `dispose` events of a three resource, which is what makes the renderer free its GPU copy. */
function watch(resource: BufferGeometry | Texture): { disposed: number } {
  const w = { disposed: 0 };
  (resource as { addEventListener(type: "dispose", listener: () => void): void }).addEventListener("dispose", () => w.disposed++);
  return w;
}

test("disposing an object tree frees lines and the textures of shader uniforms", () => {
  const geometry = new BufferGeometry();
  const texture = new Texture();
  const material = new ShaderMaterial({ uniforms: { uMap: { value: texture } } });
  const line = new Line(geometry, material);
  const group = new Group().add(line, new Line(new BufferGeometry(), new LineBasicMaterial()));
  const g = watch(geometry);
  const t = watch(texture);
  disposeObject(group);
  expect([g.disposed, t.disposed]).toEqual([1, 1]);
});

test("a mesh loader frees the lines of its templates, not only the meshes", async () => {
  const loader = new MeshLoader(async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode("o tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\no edge\nv 2 0 0\nv 3 0 0\nl 4 5\n").buffer as ArrayBuffer }));
  const template = await loader.load("http://h/a.obj");
  const geometries: { disposed: number }[] = [];
  template.traverse((o) => {
    const x = o as { geometry?: BufferGeometry };
    if (x.geometry) geometries.push(watch(x.geometry));
  });
  expect(geometries.length).toBeGreaterThanOrEqual(2);
  let lines = 0;
  template.traverse((o) => {
    if ((o as Line).isLine) lines++;
  });
  expect(lines).toBe(1);
  loader.dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(geometries.map((g) => g.disposed > 0)).toEqual(geometries.map(() => true));
});

const host = (): VisualHost => ({ root: new Group(), requestRender: () => undefined, reportError: () => undefined }) as unknown as VisualHost;

test("a points marker frees its colormap texture when it is disposed", () => {
  const h = host();
  const visual = createVisual(MarkerType.POINTS, h);
  const textures: { disposed: number }[] = [];
  h.root.traverse((o) => {
    const m = (o as { material?: ShaderMaterial }).material;
    for (const u of Object.values(m?.uniforms ?? {})) if ((u.value as Texture | null)?.isTexture === true) textures.push(watch(u.value as Texture));
  });
  expect(textures.length).toBeGreaterThan(0);
  visual?.dispose();
  expect(textures.map((t) => t.disposed)).toEqual(textures.map(() => 1));
});

test("a laser scan with decay frees the colormap texture of its ring's material when it is removed", () => {
  const h = new DisplayHost({ fixedFrame: "map" });
  const d = h.registry.create("laser-scan", { decay: 5 }) as TopicDisplay;
  const handle = h.add(d);
  d.feed({
    header: { stamp: { sec: 1, nanosec: 0 }, frame_id: "map" },
    angle_min: 0,
    angle_max: 1,
    angle_increment: 0.5,
    time_increment: 0,
    scan_time: 0,
    range_min: 0.1,
    range_max: 30,
    ranges: Float32Array.from([1, 2, 3]),
    intensities: new Float32Array(0),
  } as never);
  const ring = ringOf((d as unknown as { object: Points }).object);
  expect(ring).toBeDefined();
  const material = (ring!.object.material as ShaderMaterial[])[0] as ShaderMaterial;
  const textures = Object.values(material.uniforms).map((u) => u.value as Texture | null).filter((t): t is Texture => t?.isTexture === true);
  expect(textures.length).toBeGreaterThan(0);
  const watched = textures.map((t) => watch(t));
  handle.remove();
  expect(watched.map((w) => w.disposed > 0)).toEqual(watched.map(() => true));
});
