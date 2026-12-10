// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Line and text markers drawn in merged batches: the segment buffers (ends in the fixed frame, colours,
// widths) through add, modify and delete, the opaque and translucent meshes, frame placement, and the
// segment -> marker and label -> marker tables that picks use. The viewer looks straight down at the
// origin with 50 pixels to the metre on a 200 x 100 canvas: the pixel of (x, y) is (100 + 50 x, 50 - 50 y).

import { Scene, type InstancedBufferGeometry, type InterleavedBufferAttribute, type Mesh } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DisplayHost, MarkerDisplay, MarkerType, Viewer, type PickHit } from "../../src/viz/index.js";
import type { MergedLines } from "../../src/viz/builtin/marker/merged-lines.js";
import type { MergedText } from "../../src/viz/builtin/marker/merged-text.js";
import { stubGlyphCanvas } from "./fake-canvas.js";

afterEach(() => vi.unstubAllGlobals());

const Q = { x: 0, y: 0, z: 0, w: 1 };
const px = (x: number, y: number): [number, number] => [100 + 50 * x, 50 - 50 * y];
type Rgba = { r: number; g: number; b: number; a: number };
const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };

function marker(o: { id: number; ns?: string; type: number; points?: [number, number, number][]; colors?: Rgba[]; color?: Rgba; width?: number; frame?: string; x?: number; y?: number; text?: string; height?: number; action?: number; locked?: boolean }): unknown {
  return {
    header: { frame_id: o.frame ?? "map", stamp: { sec: 0, nanosec: 0 } },
    ns: o.ns ?? "lines",
    id: o.id,
    type: o.type,
    action: o.action ?? 0,
    pose: { position: { x: o.x ?? 0, y: o.y ?? 0, z: 0 }, orientation: Q },
    scale: { x: o.width ?? 0.1, y: 0, z: o.height ?? 0.2 },
    color: o.color ?? WHITE,
    lifetime: { sec: 0, nanosec: 0 },
    frame_locked: o.locked ?? false,
    points: (o.points ?? []).map(([x, y, z]) => ({ x, y, z })),
    colors: o.colors ?? [],
    text: o.text ?? "",
    mesh_resource: "",
    mesh_file: { filename: "", data: new Uint8Array(0) },
    mesh_use_embedded_materials: false,
  };
}

const linesOf = (d: MarkerDisplay): MergedLines => (d as unknown as { host: { lines: MergedLines } }).host.lines;
const textOf = (d: MarkerDisplay): MergedText => (d as unknown as { host: { text: MergedText } }).host.text;

/** The segments of one mesh as [start xyz, start rgba, end xyz, end rgba, width]. */
function segments(mesh: Mesh): number[][] {
  const g = mesh.geometry as InstancedBufferGeometry;
  const a = g.getAttribute("iStart") as InterleavedBufferAttribute | undefined;
  if (!a) return [];
  const out: number[][] = [];
  for (let i = 0; i < g.instanceCount; i++) out.push(Array.from(a.data.array.slice(i * 15, i * 15 + 15) as ArrayLike<number>).map((v) => Math.round(v * 1000) / 1000));
  return out;
}

function setup(): { h: DisplayHost; d: MarkerDisplay } {
  const h = new DisplayHost({ fixedFrame: "map" });
  const d = new MarkerDisplay("marker-array", {});
  h.add(d);
  return { h, d };
}

describe("merged line markers", () => {
  test("strips and lists become segments with their ends in the fixed frame, per-point colours and widths", () => {
    const { h, d } = setup();
    h.tf.setTransform("map", "base", 0, { x: 10, y: 0, z: 0 }, Q, true);
    const red = { r: 1, g: 0, b: 0, a: 1 };
    const blue = { r: 0, g: 0, b: 1, a: 1 };
    d.feedArray({
      markers: [
        marker({ id: 1, type: MarkerType.LINE_STRIP, points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], width: 0.05, color: red }),
        marker({ id: 2, type: MarkerType.LINE_LIST, points: [[0, 0, 0], [0, 2, 0], [5, 5, 5]], colors: [red, blue, red], width: 0.2, frame: "base", x: 1 }),
      ],
    } as never);
    h.update(0);
    const [opaque, translucent] = linesOf(d).meshes;
    expect(segments(translucent)).toEqual([]);
    expect(segments(opaque)).toEqual([
      [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0.05],
      [1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 1, 0, 0, 1, 0.05],
      // The list's odd last point draws nothing; the frame (x 10) and the pose (x 1) place the segment.
      [11, 0, 0, 1, 0, 0, 1, 11, 2, 0, 0, 0, 1, 1, 0.2],
    ]);
    expect(linesOf(d).segmentCount).toBe(3);
    h.dispose();
  });

  test("modify, delete and DELETEALL rewrite the segments; a translucent line goes to the blending mesh", () => {
    const { h, d } = setup();
    const strip = (id: number, n: number, a = 1): unknown => marker({ id, type: MarkerType.LINE_STRIP, points: Array.from({ length: n }, (_, i): [number, number, number] => [i, id, 0]), color: { r: 0, g: 1, b: 0, a } });
    d.feedArray({ markers: [strip(1, 3), strip(2, 4)] } as never);
    h.update(0);
    const lines = linesOf(d);
    const [opaque, translucent] = lines.meshes;
    expect(lines.segmentCount).toBe(5);
    expect(opaque.material.transparent).toBe(false);
    expect(translucent.material.transparent).toBe(true);
    expect(translucent.material.depthWrite).toBe(false);
    // Modify marker 2: fewer points and translucent.
    d.feedMarker(strip(2, 2, 0.5) as never);
    h.update(1);
    expect(segments(opaque).map((s) => s[1])).toEqual([1, 1]);
    expect(segments(translucent)).toEqual([[0, 2, 0, 0, 1, 0, 0.5, 1, 2, 0, 0, 1, 0, 0.5, 0.1]]);
    expect(lines.ownerOf(true, 0)?.owner).toMatchObject({ ns: "lines", id: 2, type: MarkerType.LINE_STRIP });
    d.feedMarker(marker({ id: 1, type: MarkerType.LINE_STRIP, action: 2 }) as never);
    h.update(2);
    expect(lines.segmentCount).toBe(1);
    expect(opaque.visible).toBe(false);
    d.feedMarker(marker({ id: 0, type: MarkerType.LINE_STRIP, action: 3 }) as never);
    h.update(3);
    expect(lines.segmentCount).toBe(0);
    expect(lines.size).toBe(0);
    h.dispose();
  });

  test("a line in an unknown frame is hidden until the transform exists, and a frame-locked one follows its frame", () => {
    const { h, d } = setup();
    d.feedArray({
      markers: [
        marker({ id: 1, type: MarkerType.LINE_STRIP, points: [[0, 0, 0], [1, 0, 0]], frame: "late" }),
        marker({ id: 2, type: MarkerType.LINE_STRIP, points: [[0, 0, 0], [1, 0, 0]], frame: "moving", locked: true }),
      ],
    } as never);
    h.update(0);
    expect(linesOf(d).segmentCount).toBe(0);
    h.tf.setTransform("map", "late", 0, { x: 3, y: 0, z: 0 }, Q, true);
    h.tf.setTransform("map", "moving", 1, { x: 0, y: 5, z: 0 }, Q);
    h.update(1);
    const [opaque] = linesOf(d).meshes;
    expect(segments(opaque).map((s) => [s[0], s[1]]).sort()).toEqual([[0, 5], [3, 0]]);
    h.tf.setTransform("map", "moving", 2, { x: 0, y: 7, z: 0 }, Q);
    h.update(2);
    expect(segments(opaque).map((s) => [s[0], s[1]]).sort()).toEqual([[0, 7], [3, 0]]);
    h.dispose();
  });

  test("an ARROW_STRIP is a strip and keeps its id when it changes to LINE_STRIP", () => {
    const { h, d } = setup();
    d.feedMarker(marker({ id: 1, type: MarkerType.ARROW_STRIP, points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]] }) as never);
    h.update(0);
    expect(linesOf(d).segmentCount).toBe(2);
    d.feedMarker(marker({ id: 1, type: MarkerType.LINE_STRIP, points: [[0, 0, 0], [1, 0, 0]] }) as never);
    h.update(1);
    expect(linesOf(d).segmentCount).toBe(1);
    expect(linesOf(d).ownerOf(false, 0)?.owner?.type).toBe(MarkerType.LINE_STRIP);
    h.dispose();
  });

  test("the display's alpha moves lines to the translucent mesh and its colour replaces the point colours", () => {
    const { h, d } = setup();
    d.feedMarker(marker({ id: 1, type: MarkerType.LINE_LIST, points: [[0, 0, 0], [1, 0, 0]], colors: [WHITE, WHITE] }) as never);
    h.update(0);
    d.setOptions({ alpha: 0.5, color: 0xff0000 });
    h.update(1);
    const [opaque, translucent] = linesOf(d).meshes;
    expect(segments(opaque)).toEqual([]);
    expect(segments(translucent)[0]?.slice(3, 7)).toEqual([1, 0, 0, 0.5]);
    h.dispose();
  });

  test("many line markers keep one draw call and reuse the GPU buffer while they fit", () => {
    const { h, d } = setup();
    const many = (n: number): unknown => ({ markers: Array.from({ length: n }, (_, i) => marker({ id: i, type: MarkerType.LINE_STRIP, points: [[i, 0, 0], [i, 1, 0], [i, 2, 0]] })) });
    d.feedArray(many(1000) as never);
    h.update(0);
    const [opaque] = linesOf(d).meshes;
    const attribute = (opaque.geometry as InstancedBufferGeometry).getAttribute("iStart") as InterleavedBufferAttribute;
    expect((opaque.geometry as InstancedBufferGeometry).instanceCount).toBe(2000);
    d.feedArray(many(900) as never);
    h.update(1);
    expect((opaque.geometry as InstancedBufferGeometry).getAttribute("iStart")).toBe(attribute);
    h.dispose();
  });
});

describe("merged text markers", () => {
  test("text markers are labels of one glyph batch, removed with their marker", () => {
    stubGlyphCanvas();
    const { h, d } = setup();
    d.feedArray({ markers: [marker({ id: 1, ns: "t", type: MarkerType.TEXT_VIEW_FACING, text: "ab", x: 1 }), marker({ id: 2, ns: "t", type: MarkerType.TEXT_VIEW_FACING, text: "cde", x: 2 })] } as never);
    h.update(0);
    const glyphs = textOf(d).glyphs;
    expect([glyphs.labelCount, glyphs.glyphCount]).toEqual([2, 5]);
    d.feedMarker(marker({ id: 1, ns: "t", type: MarkerType.TEXT_VIEW_FACING, action: 2 }) as never);
    h.update(1);
    expect([glyphs.labelCount, glyphs.glyphCount]).toEqual([1, 3]);
    h.dispose();
  });
});

function viewer(): Viewer {
  const renderer = { render() {}, setSize() {}, setPixelRatio() {}, dispose() {} };
  return new Viewer({
    renderer,
    scene: new Scene(),
    width: 200,
    height: 100,
    view: { mode: "topdown", scale: 50, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } },
    scheduler: { request: () => 1, cancel() {} },
    fixedFrame: "map",
  });
}

describe("picking merged markers", () => {
  test("a ray names the line marker of the segment it passes, and the text marker of the label", async () => {
    stubGlyphCanvas();
    const v = viewer();
    const d = new MarkerDisplay("marker-array", {});
    const handle = v.add(d);
    d.feedArray({
      markers: [
        marker({ id: 7, ns: "route", type: MarkerType.LINE_STRIP, points: [[-1.5, -0.5, 0], [-1.5, 0.5, 0]], width: 0.1 }),
        marker({ id: 8, ns: "route", type: MarkerType.LINE_LIST, points: [[0, -0.5, 0], [0, 0.5, 0]], width: 0.1, color: { r: 1, g: 1, b: 1, a: 0.5 } }),
        marker({ id: 3, ns: "label", type: MarkerType.TEXT_VIEW_FACING, text: "goal", x: 1.5, height: 0.4 }),
      ],
    } as never);
    await v.renderNow();
    const strip = v.pick(...px(-1.5, 0.2)) as PickHit;
    expect(strip).toMatchObject({ displayId: handle.id, displayType: "marker-array", details: { kind: "marker", ns: "route", id: 7, markerType: MarkerType.LINE_STRIP } });
    expect(strip.x).toBeCloseTo(-1.5, 3);
    expect(strip.y).toBeCloseTo(0.2, 1);
    expect((v.pick(...px(0.01, -0.3)) as PickHit).details).toEqual({ kind: "marker", ns: "route", id: 8, markerType: MarkerType.LINE_LIST });
    expect((v.pick(...px(1.5, 0)) as PickHit).details).toEqual({ kind: "marker", ns: "label", id: 3, markerType: MarkerType.TEXT_VIEW_FACING });
    expect(v.pick(...px(-0.8, 0))).toBeNull();
    // A box over both lines finds each line marker once.
    const [x0, y0] = px(-1.8, 0.6);
    const [x1, y1] = px(0.3, -0.6);
    const box = v.pickBox(x0, y0, x1, y1);
    expect(box.hits.map((h) => (h.details as { id: number }).id).sort()).toEqual([7, 8]);
    expect(box.total).toBe(2);
    v.dispose();
  });
});
