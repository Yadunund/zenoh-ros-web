// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { ViewControls, type ViewInput } from "../../src/viz/index.js";

const ev = (type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number, button = 0, shift = false): ViewInput => ({ type, x, y, button, buttons: type === "pointerup" ? 0 : 1 << button, shift, ctrl: false });

function rig() {
  const perspective = new PerspectiveCamera(60, 1, 0.1, 100);
  const orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  const controls = new ViewControls({ perspective, orthographic, view: { yaw: 0, pitch: 0.5, distance: 10, controls: "rviz" } });
  controls.setSize(800, 600);
  return { perspective, orthographic, controls };
}

describe("orbit view", () => {
  test("places the camera on a sphere around the target, z up, looking at it", () => {
    const { perspective, controls } = rig();
    controls.setView({ target: { x: 1, y: 2, z: 3 }, yaw: Math.PI / 2, pitch: 0, distance: 5 });
    expect(perspective.position.x).toBeCloseTo(1, 9);
    expect(perspective.position.y).toBeCloseTo(7, 9);
    expect(perspective.position.z).toBeCloseTo(3, 9);
    const look = perspective.getWorldDirection(new Vector3());
    expect(look.y).toBeCloseTo(-1, 9);
    expect(perspective.up.toArray()).toEqual([0, 0, 1]);
    expect(perspective.aspect).toBeCloseTo(800 / 600, 9);
  });

  test("left drag rotates; pitch is clamped short of the poles", () => {
    const { controls } = rig();
    const before = controls.getView();
    controls.input(ev("pointerdown", 100, 100));
    expect(controls.input(ev("pointermove", 140, 100))).toBe(true);
    expect(controls.getView().yaw).toBeCloseTo(before.yaw - 40 * 0.005, 9);
    controls.input(ev("pointermove", 140, 100000));
    expect(controls.getView().pitch).toBeLessThan(Math.PI / 2);
    controls.input(ev("pointerup", 140, 100000));
    expect(controls.input(ev("pointermove", 10, 10))).toBe(false);
  });

  test("wheel and right drag zoom in and out, bounded below", () => {
    const { controls } = rig();
    controls.input({ type: "wheel", x: 0, y: 0, deltaY: -500, shift: false, ctrl: false });
    expect(controls.getView().distance).toBeLessThan(10);
    controls.input({ type: "wheel", x: 0, y: 0, deltaY: 500, shift: false, ctrl: false });
    expect(controls.getView().distance).toBeCloseTo(10, 9);
    controls.input(ev("pointerdown", 0, 0, 2));
    controls.input(ev("pointermove", 0, 50, 2));
    expect(controls.getView().distance).toBeGreaterThan(10);
    for (let i = 0; i < 100; i++) controls.input({ type: "wheel", x: 0, y: 0, deltaY: -1000, shift: false, ctrl: false });
    expect(controls.getView().distance).toBeGreaterThanOrEqual(0.01);
  });

  test("pan (middle drag, or shift plus left) moves the focal point in the camera plane so the scene follows the pointer", () => {
    const { perspective, controls } = rig();
    controls.setView({ yaw: 0, pitch: 0, distance: 10, target: { x: 0, y: 0, z: 0 } });
    controls.input(ev("pointerdown", 100, 100, 1));
    controls.input(ev("pointermove", 160, 100, 1));
    const t = controls.getView().target;
    // The camera looks along -x; screen right is +y. Dragging right moves the scene right, so the target goes to -y.
    expect(t.x).toBeCloseTo(0, 9);
    expect(t.y).toBeLessThan(0);
    expect(t.z).toBeCloseTo(0, 9);
    const perPixel = (2 * 10 * Math.tan((60 * Math.PI) / 360)) / 600;
    expect(t.y).toBeCloseTo(-60 * perPixel, 9);
    controls.input(ev("pointerup", 160, 100, 1));
    controls.input(ev("pointerdown", 0, 0, 0, true));
    controls.input(ev("pointermove", 0, 30, 0, true));
    expect(controls.getView().target.z).toBeGreaterThan(0);
    expect(perspective.position.z).toBeGreaterThan(0);
  });
});

describe("top-down view", () => {
  test("looks down -z with x up on the screen, and frames pixels per metre", () => {
    const { orthographic, controls } = rig();
    controls.setView({ mode: "topdown", yaw: 0, scale: 40, target: { x: 2, y: 3, z: 0 } });
    expect(controls.camera).toBe(orthographic);
    const look = orthographic.getWorldDirection(new Vector3());
    expect(look.z).toBeCloseTo(-1, 9);
    expect(orthographic.up.toArray()).toEqual([1, 0, 0]);
    expect(orthographic.right - orthographic.left).toBeCloseTo(800 / 40, 9);
    expect(orthographic.top - orthographic.bottom).toBeCloseTo(600 / 40, 9);
    const screenUp = new Vector3(0, 1, 0).applyQuaternion(orthographic.quaternion);
    expect(screenUp.x).toBeCloseTo(1, 9);
  });

  test("wheel zooms the scale, pan follows the pointer, left drag turns the heading", () => {
    const { controls } = rig();
    controls.setView({ mode: "topdown", yaw: 0, scale: 20 });
    controls.input({ type: "wheel", x: 0, y: 0, deltaY: -1000, shift: false, ctrl: false });
    expect(controls.getView().scale).toBeGreaterThan(20);
    controls.setView({ scale: 10, yaw: 0, target: { x: 0, y: 0, z: 0 } });
    controls.input(ev("pointerdown", 0, 0, 1));
    controls.input(ev("pointermove", 20, 0, 1));
    // Screen right is -y at yaw 0 (x up), so the target moves toward +y when the scene moves right.
    expect(controls.getView().target.y).toBeCloseTo(2, 9);
    controls.input(ev("pointerup", 20, 0, 1));
    controls.input(ev("pointerdown", 0, 0));
    controls.input(ev("pointermove", 100, 0));
    expect(controls.getView().yaw).toBeCloseTo(-0.5, 9);
  });

  test("a mode without a camera is ignored", () => {
    const only = new ViewControls({ perspective: new PerspectiveCamera() });
    only.setView({ mode: "topdown" });
    expect(only.getView().mode).toBe("orbit");
    expect(() => new ViewControls({})).toThrow();
  });
});
