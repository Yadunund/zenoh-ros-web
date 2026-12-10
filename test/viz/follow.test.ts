// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, type Camera, type Scene } from "three";
import { describe, expect, test } from "vitest";
import { TfBuffer, Viewer, type FollowTarget, type FrameScheduler, type RendererLike, type ViewInput } from "../../src/viz/index.js";

class Scheduler implements FrameScheduler {
  private next = 1;
  readonly pending = new Map<number, (t: number) => void>();
  request(cb: (t: number) => void): number {
    const h = this.next++;
    this.pending.set(h, cb);
    return h;
  }
  cancel(h: number): void {
    this.pending.delete(h);
  }
  frame(t: number): void {
    const run = [...this.pending.values()];
    this.pending.clear();
    for (const cb of run) cb(t);
  }
}

class Renderer implements RendererLike {
  renders = 0;
  render(scene?: Scene, camera?: Camera): void {
    void scene;
    void camera;
    this.renders++;
  }
  setSize(): void {}
  setPixelRatio(): void {}
  dispose(): void {}
}

const ID = { x: 0, y: 0, z: 0, w: 1 };

function setup(view: Record<string, unknown> = {}) {
  const scheduler = new Scheduler();
  const renderer = new Renderer();
  const tf = new TfBuffer();
  const follows: (FollowTarget | null)[] = [];
  const viewer = new Viewer({ renderer, scheduler, tf, width: 800, height: 600, fixedFrame: "map", view: { yaw: 0.3, pitch: 0.5, distance: 7, ...view }, onFollowChange: (f) => follows.push(f) });
  let clock = 0;
  const frame = (): void => scheduler.frame((clock += 16));
  return { scheduler, renderer, tf, viewer, follows, frame };
}

const ptr = (type: "pointerdown" | "pointermove" | "pointerup" | "dblclick", x: number, y: number, button = 0): ViewInput => ({ type, x, y, button, buttons: type === "pointerup" ? 0 : 1 << button, shift: false, ctrl: false });

describe("following a frame", () => {
  test("the focal point tracks the frame's origin in the fixed frame and keeps yaw, pitch and distance", () => {
    const { viewer, tf, scheduler, frame } = setup({ follow: { frame: "base_link" } });
    tf.setTransform("map", "odom", 1, { x: 10, y: 0, z: 0 }, ID, true);
    tf.setTransform("odom", "base_link", 1, { x: 1, y: 2, z: 0.5 }, ID);
    frame();
    let v = viewer.getView();
    expect(v.target).toEqual({ x: 11, y: 2, z: 0.5 });
    expect([v.yaw, v.pitch, v.distance]).toEqual([0.3, 0.5, 7]);
    tf.setTransform("odom", "base_link", 2, { x: 4, y: 5, z: 0 }, ID);
    expect(scheduler.pending.size).toBe(1);
    frame();
    v = viewer.getView();
    expect(v.target).toEqual({ x: 14, y: 5, z: 0 });
    expect([v.yaw, v.pitch, v.distance]).toEqual([0.3, 0.5, 7]);
  });

  test("a frame that is not in the tree yet leaves the focal point where it is, and is followed once it appears", () => {
    const { viewer, tf, frame } = setup({ follow: { frame: "base_link" }, target: { x: 3, y: 3, z: 0 } });
    frame();
    expect(viewer.getView().target).toEqual({ x: 3, y: 3, z: 0 });
    tf.setTransform("map", "base_link", 1, { x: 8, y: 9, z: 0 }, ID);
    frame();
    expect(viewer.getView().target).toEqual({ x: 8, y: 9, z: 0 });
  });

  test("setView with follow starts and stops following, and a TF change does not redraw when nothing follows", () => {
    const { viewer, tf, scheduler, frame } = setup();
    tf.setTransform("map", "base_link", 1, { x: 2, y: 0, z: 0 }, ID);
    frame();
    expect(scheduler.pending.size).toBe(0);
    viewer.setView({ follow: { frame: "base_link" } });
    expect(viewer.getView().target.x).toBe(2);
    expect(viewer.getView().follow).toEqual({ frame: "base_link" });
    frame();
    viewer.setView({ follow: null });
    frame();
    tf.setTransform("map", "base_link", 2, { x: 9, y: 0, z: 0 }, ID);
    expect(scheduler.pending.size).toBe(0);
    expect(viewer.getView().target.x).toBe(2);
  });

  test("a pan drops it and raises the event once; orbit and zoom keep it", () => {
    const { viewer, tf, follows, frame } = setup({ follow: { frame: "base_link" } });
    tf.setTransform("map", "base_link", 1, { x: 1, y: 1, z: 0 }, ID);
    frame();
    viewer.input(ptr("pointerdown", 100, 100));
    viewer.input(ptr("pointermove", 160, 130));
    viewer.input(ptr("pointerup", 160, 130));
    viewer.input({ type: "wheel", x: 0, y: 0, deltaY: -10, pinch: true, shift: false, ctrl: true });
    frame();
    expect(viewer.getView().follow).toEqual({ frame: "base_link" });
    expect(follows).toEqual([]);
    tf.setTransform("map", "base_link", 2, { x: 5, y: 5, z: 0 }, ID);
    frame();
    expect(viewer.getView().target).toMatchObject({ x: 5, y: 5 });
    viewer.input(ptr("pointerdown", 100, 100, 2));
    viewer.input(ptr("pointermove", 120, 100, 2));
    expect(follows).toEqual([null]);
    const target = viewer.getView().target;
    tf.setTransform("map", "base_link", 3, { x: 50, y: 50, z: 0 }, ID);
    frame();
    expect(viewer.getView().target).toEqual(target);
    viewer.input(ptr("pointermove", 140, 100, 2));
    expect(follows).toEqual([null]);
  });

  test("a fly key moves the view, redraws every frame while held and drops it", () => {
    const { viewer, scheduler, follows, frame, renderer } = setup({ follow: { frame: "base_link" } });
    const down: ViewInput = { type: "keydown", code: "KeyW", shift: false, ctrl: false, alt: false, meta: false };
    viewer.input(down);
    frame();
    const before = renderer.renders;
    frame();
    expect(renderer.renders).toBe(before + 1);
    expect(scheduler.pending.size).toBe(1);
    expect(follows).toEqual([null]);
    expect(viewer.getView().target).not.toEqual({ x: 0, y: 0, z: 0 });
    viewer.input({ ...down, type: "keyup" });
    frame();
    frame();
    expect(scheduler.pending.size).toBe(0);
  });

  test("a long scroll is released over frames, which the viewer keeps drawing", () => {
    const { viewer, scheduler, frame } = setup();
    viewer.input({ type: "wheel", x: 0, y: 0, deltaY: -200, shift: false, ctrl: false });
    let frames = 0;
    while (scheduler.pending.size > 0 && frames < 500) {
      frame();
      frames++;
    }
    expect(frames).toBeGreaterThan(3);
    expect(viewer.getView().distance).toBeCloseTo(7 / Math.exp(1), 3);
  });
});

describe("double click focus", () => {
  const dbl: ViewInput = { type: "dblclick", x: 400, y: 300, button: 0, buttons: 0, shift: false, ctrl: false };

  test("picks the nearest visible mesh under the pointer, and skips an invisible one", () => {
    const { viewer, frame } = setup({ yaw: 0, pitch: Math.PI / 2 - 0.2, distance: 10 });
    const low = new Mesh(new PlaneGeometry(100, 100), new MeshBasicMaterial({ side: DoubleSide }));
    low.position.z = 1;
    const high = new Mesh(new PlaneGeometry(100, 100), new MeshBasicMaterial({ side: DoubleSide }));
    high.position.z = 3;
    viewer.host.parent.add(low, high);
    frame();
    high.visible = false;
    viewer.input(dbl);
    expect(viewer.getView().target.z).toBeCloseTo(1, 6);
    expect(viewer.pick(400, 300)?.z).toBeCloseTo(1, 6);
    high.visible = true;
    viewer.setView({ target: { x: 0, y: 0, z: 0 }, distance: 10 });
    viewer.input(dbl);
    expect(viewer.getView().target.z).toBeCloseTo(3, 6);
  });

  test("with nothing to hit it uses the plane at the focal point's height", () => {
    const { viewer } = setup({ yaw: 0, pitch: 0.8, distance: 10, target: { x: 0, y: 0, z: 2 } });
    expect(viewer.pick(400, 300)).toBeNull();
    viewer.input({ ...dbl, y: 100 });
    expect(viewer.getView().target.z).toBeCloseTo(2, 9);
    expect(viewer.getView().target.x).not.toBeCloseTo(0, 2);
  });
});
