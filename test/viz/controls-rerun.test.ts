// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { ViewControls, type FollowTarget, type ViewInput, type ViewOptions } from "../../src/viz/index.js";
import { smoothFactor, WheelSmoother } from "../../src/viz/wheel.js";

type Mods = { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean };

const ptr = (type: "pointerdown" | "pointermove" | "pointerup" | "dblclick", x: number, y: number, button = 0, m: Mods = {}): ViewInput => ({
  type,
  x,
  y,
  button,
  buttons: type === "pointerup" ? 0 : 1 << button,
  shift: m.shift ?? false,
  ctrl: m.ctrl ?? false,
  alt: m.alt ?? false,
  meta: m.meta ?? false,
});

const wheel = (deltaY: number, o: { x?: number; y?: number; deltaX?: number; deltaMode?: number; pinch?: boolean; ctrl?: boolean; meta?: boolean } = {}): ViewInput => ({
  type: "wheel",
  x: o.x ?? 400,
  y: o.y ?? 300,
  deltaY,
  deltaX: o.deltaX ?? 0,
  deltaMode: o.deltaMode ?? 0,
  pinch: o.pinch ?? false,
  shift: false,
  ctrl: o.ctrl ?? false,
  meta: o.meta ?? false,
});

const key = (type: "keydown" | "keyup", code: string, m: Mods = {}): ViewInput => ({ type, code, shift: m.shift ?? false, ctrl: m.ctrl ?? false, alt: m.alt ?? false, meta: m.meta ?? false });

function rig(view: ViewOptions = {}, mac = false) {
  const perspective = new PerspectiveCamera(60, 1, 0.1, 100);
  const orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  const follows: (FollowTarget | null)[] = [];
  const controls = new ViewControls({ perspective, orthographic, mac, onFollowChange: (f) => follows.push(f), view: { yaw: 0, pitch: 0, distance: 10, ...view } });
  controls.setSize(800, 600);
  return { perspective, orthographic, controls, follows };
}

/** Runs `update` for `seconds` at 60 Hz. */
function run(controls: ViewControls, seconds: number): void {
  for (let i = 0; i < Math.round(seconds * 60); i++) controls.update(1 / 60);
}

describe("wheel smoothing", () => {
  test("a short pixel delta applies at once and a long one is released over frames, with egui's sign", () => {
    const w = new WheelSmoother();
    w.push(0, -4, 0, 600);
    expect([w.x, w.y, w.pending]).toEqual([-0, 4, false]);
    w.push(0, -100, 0, 600);
    expect([w.y, w.pending]).toEqual([0, true]);
    let total = 0;
    for (let i = 0; i < 600; i++) {
      w.drain(1 / 60);
      total += w.y;
    }
    expect(total).toBeCloseTo(100, 9);
    expect(w.pending).toBe(false);
  });

  test("lines count 8 pixels and pages the viewport height; both are smoothed", () => {
    const w = new WheelSmoother();
    w.push(0, 1, 1, 600);
    w.push(0, 1, 2, 600);
    expect(w.y).toBe(0);
    let total = 0;
    for (let i = 0; i < 2000; i++) {
      w.drain(1 / 60);
      total += w.y;
    }
    expect(total).toBeCloseTo(-(8 + 600), 9);
  });

  test("smoothFactor reaches the share in the time", () => {
    expect(smoothFactor(0.9, 0.1, 0.1)).toBeCloseTo(0.9, 12);
    expect(smoothFactor(0.9, 0.1, 0)).toBe(0);
  });
});

describe("rerun orbit view", () => {
  test("is the default scheme", () => {
    expect(new ViewControls({ perspective: new PerspectiveCamera() }).getView().controls).toBe("rerun");
  });

  test("left drag rotates 0.004 rad per pixel, pitch stops short of the poles", () => {
    const { controls } = rig({ pitch: 0.2, yaw: 1 });
    controls.input(ptr("pointerdown", 100, 100));
    expect(controls.input(ptr("pointermove", 150, 120))).toBe(true);
    const v = controls.getView();
    expect(v.yaw).toBeCloseTo(1 - 50 * 0.004, 12);
    expect(v.pitch).toBeCloseTo(0.2 + 20 * 0.004, 12);
    controls.input(ptr("pointermove", 150, 1e6));
    expect(controls.getView().pitch).toBeCloseTo(0.99 * (Math.PI / 2), 12);
    controls.input(ptr("pointerup", 150, 1e6));
    expect(controls.input(ptr("pointermove", 0, 0))).toBe(false);
  });

  test.each([
    ["right drag", 2, {}],
    ["middle drag", 1, {}],
    ["ctrl plus left drag", 0, { ctrl: true }],
    ["cmd plus left drag", 0, { meta: true }],
  ])("%s pans the focal point 0.001 of the distance per pixel so the scene follows the pointer", (_name, button, mods) => {
    const { controls } = rig();
    controls.input(ptr("pointerdown", 100, 100, button, mods));
    controls.input(ptr("pointermove", 200, 100, button, mods));
    const t = controls.getView().target;
    // The camera looks along -x with screen right at +y, so the target goes to -y.
    expect(t.x).toBeCloseTo(0, 12);
    expect(t.y).toBeCloseTo(-100 * 0.001 * 10, 12);
    expect(t.z).toBeCloseTo(0, 12);
    controls.input(ptr("pointermove", 200, 150, button, mods));
    expect(controls.getView().target.z).toBeCloseTo(50 * 0.001 * 10, 12);
    expect(controls.getView().yaw).toBe(0);
  });

  test("pan speed: shift speeds up ten times, alt (control on macOS) slows down ten times, except for the control-drag pan", () => {
    const pan = (mods: Mods, mac: boolean, button = 2) => {
      const { controls } = rig({}, mac);
      controls.input(ptr("pointerdown", 0, 0, button, mods));
      controls.input(ptr("pointermove", 100, 0, button, mods));
      return -controls.getView().target.y;
    };
    expect(pan({ shift: true }, false)).toBeCloseTo(10, 12);
    expect(pan({ alt: true }, false)).toBeCloseTo(0.1, 12);
    expect(pan({ ctrl: true }, true)).toBeCloseTo(0.1, 12);
    expect(pan({ ctrl: true }, true, 0)).toBeCloseTo(1, 12);
  });

  test("scroll zooms about the focal point, not the pointer: exp(px / 200) of the pixel delta, smoothed when long", () => {
    const { controls } = rig();
    controls.input(wheel(-4, { x: 10, y: 10 }));
    expect(controls.getView().distance).toBeCloseTo(10 / Math.exp(4 / 200), 12);
    controls.setView({ distance: 10 });
    expect(controls.input(wheel(-100))).toBe(true);
    expect(controls.getView().distance).toBe(10);
    expect(controls.update(1 / 60)).toBe(true);
    const first = controls.getView().distance;
    expect(first).toBeLessThan(10);
    run(controls, 5);
    expect(controls.update(1 / 60)).toBe(false);
    expect(controls.getView().distance).toBeCloseTo(10 / Math.exp(100 / 200), 9);
    expect(controls.getView().target).toEqual({ x: 0, y: 0, z: 0 });
  });

  test("a line wheel counts 8 pixels a notch and a page the viewport height, both smoothed", () => {
    const { controls } = rig();
    controls.input(wheel(-1, { deltaMode: 1 }));
    run(controls, 5);
    expect(controls.getView().distance).toBeCloseTo(10 / Math.exp(8 / 200), 9);
    controls.setView({ distance: 10 });
    controls.input(wheel(-0.1, { deltaMode: 2 }));
    run(controls, 5);
    expect(controls.getView().distance).toBeCloseTo(10 / Math.exp(60 / 200), 9);
  });

  test("a pinch (ctrl wheel without a control key) zooms 0.01 per pixel at once, twice the speed of the same scroll", () => {
    const { controls } = rig();
    controls.input(wheel(-10, { pinch: true, ctrl: true }));
    expect(controls.getView().distance).toBeCloseTo(10 / Math.exp(0.1), 12);
    controls.setView({ distance: 10 });
    controls.input(wheel(-10));
    expect(controls.getView().distance).toBe(10);
    run(controls, 5);
    expect(controls.getView().distance).toBeCloseTo(10 / Math.exp(0.05), 9);
  });

  test("zoom stops at twice the near plane and has no upper bound but the zoom factor", () => {
    const { controls } = rig();
    for (let i = 0; i < 1000; i++) controls.input(wheel(-3, { pinch: true }));
    expect(controls.getView().distance).toBeGreaterThanOrEqual(0.02);
    expect(controls.getView().distance).toBeCloseTo(0.02, 12);
  });

  test("a double click moves the focal point to the picked point, keeps the viewing direction and the eye's distance to the point", () => {
    const { controls, perspective, follows } = rig({ yaw: 0.3, pitch: 0.6, distance: 10, follow: { frame: "base" } });
    controls.setPicker(() => ({ x: 3, y: 4, z: 1 }));
    const eye = perspective.position.clone();
    expect(controls.input(ptr("dblclick", 100, 100))).toBe(true);
    const v = controls.getView();
    expect(v.target).toEqual({ x: 3, y: 4, z: 1 });
    expect(v.yaw).toBe(0.3);
    expect(v.pitch).toBe(0.6);
    expect(v.distance).toBeCloseTo(eye.distanceTo(new Vector3(3, 4, 1)), 9);
    expect(v.follow).toBeNull();
    expect(follows).toEqual([null]);
  });

  test("without a hit the double click uses the plane at the focal point's height", () => {
    const { controls, perspective } = rig({ yaw: 0, pitch: 0.8, distance: 10, target: { x: 0, y: 0, z: 2 } });
    controls.setPicker(() => null);
    // The ray through the pixel, before the camera moves.
    perspective.updateMatrixWorld();
    const eye = perspective.position.clone();
    const dir = new Vector3(0, 1 - (100 / 600) * 2, 0.5).unproject(perspective).sub(eye).normalize();
    controls.input(ptr("dblclick", 400, 100));
    const v = controls.getView();
    expect(v.target.z).toBeCloseTo(2, 9);
    expect(v.target.x).not.toBeCloseTo(0, 3);
    const along = new Vector3(v.target.x, v.target.y, v.target.z).sub(eye);
    expect(along.clone().normalize().distanceTo(dir)).toBeLessThan(1e-6);
  });

  test("a double click with no point (the ray misses the plane) changes nothing", () => {
    const { controls } = rig({ yaw: 0, pitch: 0.2, distance: 10 });
    controls.setPicker(() => null);
    const before = JSON.stringify(controls.getView());
    // Above the horizon, the ray goes up and never meets the plane.
    expect(controls.input(ptr("dblclick", 400, 0))).toBe(false);
    expect(JSON.stringify(controls.getView())).toBe(before);
  });

  test("WASD and QE fly in the camera's frame at the orbit radius per second", () => {
    const { controls } = rig({ yaw: 0, pitch: 0, distance: 4 });
    expect(controls.input(key("keydown", "KeyW"))).toBe(true);
    expect(controls.update(1 / 60)).toBe(true);
    run(controls, 2);
    let t = controls.getView().target;
    // The camera is at +x looking toward -x: forward is -x.
    expect(t.x).toBeLessThan(-1);
    expect(t.y).toBeCloseTo(0, 9);
    expect(t.z).toBeCloseTo(0, 9);
    controls.input(key("keyup", "KeyW"));
    expect(controls.update(1 / 60)).toBe(false);
    const stopped = controls.getView().target.x;
    run(controls, 1);
    expect(controls.getView().target.x).toBe(stopped);
    controls.setView({ target: { x: 0, y: 0, z: 0 } });
    controls.input(key("keydown", "KeyD"));
    controls.input(key("keydown", "KeyE"));
    run(controls, 1);
    t = controls.getView().target;
    expect(t.y).toBeGreaterThan(0);
    expect(t.z).toBeGreaterThan(0);
    expect(t.x).toBeCloseTo(0, 9);
    controls.input(key("keydown", "KeyS"));
    controls.input(key("keyup", "KeyD"));
    controls.input(key("keyup", "KeyE"));
    controls.setView({ target: { x: 0, y: 0, z: 0 } });
    run(controls, 1);
    expect(controls.getView().target.x).toBeGreaterThan(0);
    expect(controls.getView().distance).toBe(4);
  });

  test("fly speed: shift ten times, alt one tenth; blur releases the keys; flying drops the followed frame", () => {
    const fly = (mods: Mods) => {
      const { controls } = rig({ yaw: 0, pitch: 0, distance: 4 });
      controls.input(key("keydown", "KeyW", mods));
      run(controls, 0.5);
      return -controls.getView().target.x;
    };
    const base = fly({});
    expect(fly({ shift: true })).toBeCloseTo(base * 10, 6);
    expect(fly({ alt: true })).toBeCloseTo(base * 0.1, 6);
    const { controls, follows } = rig({ follow: { frame: "base" } });
    controls.input(key("keydown", "KeyW"));
    expect(follows).toEqual([]);
    run(controls, 0.1);
    expect(follows).toEqual([null]);
    controls.input({ type: "blur" });
    expect(controls.update(1 / 60)).toBe(false);
  });

  test("other keys and keys in the top-down view do nothing", () => {
    const { controls } = rig({ mode: "topdown" });
    expect(controls.input(key("keydown", "KeyW"))).toBe(false);
    run(controls, 1);
    expect(controls.getView().target).toEqual({ x: 0, y: 0, z: 0 });
    controls.setView({ mode: "orbit" });
    expect(controls.input(key("keydown", "KeyX"))).toBe(false);
  });
});

describe("rerun top-down view", () => {
  // The metre under a pixel, through the camera.
  const under = (cam: OrthographicCamera, x: number, y: number): Vector3 => {
    cam.updateMatrixWorld();
    return new Vector3((x / 800) * 2 - 1, 1 - (y / 600) * 2, 0).unproject(cam);
  };

  test("any button's drag pans so the scene follows the pointer", () => {
    for (const button of [0, 1, 2]) {
      const { controls } = rig({ mode: "topdown", scale: 10 });
      controls.input(ptr("pointerdown", 0, 0, button));
      controls.input(ptr("pointermove", 20, 0, button));
      // Screen right is -y at yaw 0, so the target moves to +y.
      expect(controls.getView().target.y).toBeCloseTo(2, 12);
      expect(controls.getView().yaw).toBe(0);
    }
  });

  test("scroll pans, and a trackpad swipe moves the scene with the fingers", () => {
    const { controls } = rig({ mode: "topdown", scale: 10 });
    controls.input(wheel(-4, { deltaX: 0 }));
    // Fingers moving down: deltaY is negative, the scene moves down, so the target goes to +x (screen up).
    expect(controls.getView().target.x).toBeCloseTo(0.4, 12);
    expect(controls.getView().scale).toBe(10);
    controls.input(wheel(0, { deltaX: -4 }));
    expect(controls.getView().target.y).toBeCloseTo(0.4, 12);
  });

  test("a pinch and ctrl or cmd plus scroll zoom about the pointer: the point under it stays", () => {
    for (const ev of [wheel(-30, { x: 650, y: 100, pinch: true, ctrl: true }), wheel(-3, { x: 650, y: 100, meta: true }), wheel(-3, { x: 650, y: 100, ctrl: true })]) {
      const { controls, orthographic } = rig({ mode: "topdown", scale: 10, yaw: 0.7, target: { x: 1, y: 2, z: 0 } });
      const before = under(orthographic, 650, 100);
      controls.input(ev);
      run(controls, 3);
      expect(controls.getView().scale).toBeGreaterThan(10);
      const after = under(orthographic, 650, 100);
      expect(after.distanceTo(before)).toBeLessThan(1e-9);
    }
  });

  test("zoom factors: pinch 0.01 per pixel, scroll 1/200 per pixel", () => {
    const a = rig({ mode: "topdown", scale: 10 });
    a.controls.input(wheel(-20, { pinch: true }));
    expect(a.controls.getView().scale).toBeCloseTo(10 * Math.exp(0.2), 12);
    const b = rig({ mode: "topdown", scale: 10 });
    b.controls.input(wheel(-6, { ctrl: true }));
    expect(b.controls.getView().scale).toBeCloseTo(10 * Math.exp(6 / 200), 12);
  });

  test("a double click resets the scale, heading and focal point to the initial view", () => {
    const { controls } = rig({ mode: "topdown", scale: 10, yaw: 0.5, target: { x: 1, y: 1, z: 0 } });
    controls.input(wheel(-50, { pinch: true }));
    controls.input(ptr("pointerdown", 0, 0));
    controls.input(ptr("pointermove", 50, 50));
    controls.input(ptr("pointerup", 50, 50));
    controls.setView({ yaw: 2 });
    expect(controls.input(ptr("dblclick", 5, 5))).toBe(true);
    const v = controls.getView();
    expect([v.scale, v.yaw, v.target.x, v.target.y]).toEqual([10, 0.5, 1, 1]);
  });

  test("zoom while following leaves the focal point to the followed frame", () => {
    const { controls } = rig({ mode: "topdown", scale: 10, follow: { frame: "base" } });
    controls.input(wheel(-30, { x: 700, y: 50, pinch: true }));
    expect(controls.getView().target).toEqual({ x: 0, y: 0, z: 0 });
    expect(controls.getView().scale).toBeGreaterThan(10);
  });
});

describe("schemes at run time", () => {
  test("switching the scheme switches the mapping, and the rviz one is unchanged", () => {
    const { controls } = rig({ distance: 10 });
    controls.setView({ controls: "rviz" });
    controls.input(ptr("pointerdown", 0, 0, 2));
    controls.input(ptr("pointermove", 0, 50, 2));
    expect(controls.getView().distance).toBeGreaterThan(10);
    controls.input(ptr("pointerup", 0, 50, 2));
    controls.setView({ distance: 10 });
    controls.input(wheel(-1, { deltaMode: 1 }));
    expect(controls.getView().distance).toBeCloseTo(10 * Math.exp(-16 * 0.001), 12);
    controls.input(ptr("dblclick", 100, 100));
    expect(controls.getView().target).toEqual({ x: 0, y: 0, z: 0 });
    expect(controls.update(1)).toBe(false);
    controls.setView({ controls: "rerun" });
    controls.input(ptr("pointerdown", 0, 0, 2));
    controls.input(ptr("pointermove", 0, 50, 2));
    expect(controls.getView().target.z).not.toBe(0);
  });
});

describe("follow", () => {
  test("setFollowTarget moves the focal point only while a frame is followed, keeping yaw, pitch, distance and scale", () => {
    const { controls } = rig({ yaw: 0.4, pitch: 0.3, distance: 6, scale: 12 });
    controls.setFollowTarget(5, 6, 7);
    expect(controls.getView().target).toEqual({ x: 0, y: 0, z: 0 });
    controls.setView({ follow: { frame: "base" } });
    expect(controls.followFrame).toBe("base");
    controls.setFollowTarget(5, 6, 7);
    const v = controls.getView();
    expect([v.target.x, v.target.y, v.target.z, v.yaw, v.pitch, v.distance, v.scale]).toEqual([5, 6, 7, 0.4, 0.3, 6, 12]);
    controls.setView({ follow: null });
    expect(controls.followFrame).toBeNull();
  });

  for (const scheme of ["rerun", "rviz"] as const) {
    test(`${scheme}: a pan drops it once and tells the app; orbit and zoom keep it`, () => {
      const { controls, follows } = rig({ controls: scheme, follow: { frame: "base" } });
      controls.input(ptr("pointerdown", 0, 0, 0));
      controls.input(ptr("pointermove", 30, 10, 0));
      controls.input(ptr("pointerup", 30, 10, 0));
      controls.input(wheel(-30, { pinch: true }));
      controls.input(wheel(-300));
      run(controls, 3);
      controls.input(ptr("pointerdown", 0, 0, 2));
      controls.input(ptr("pointermove", 0, 20, 2));
      controls.input(ptr("pointerup", 0, 20, 2));
      if (scheme === "rviz") expect(controls.followFrame).toBe("base");
      expect(follows).toEqual(scheme === "rerun" ? [null] : []);
      controls.input(ptr("pointerdown", 0, 0, 1));
      controls.input(ptr("pointermove", 20, 0, 1));
      expect(controls.followFrame).toBeNull();
      expect(follows).toEqual([null]);
      controls.input(ptr("pointermove", 40, 0, 1));
      expect(follows).toEqual([null]);
    });
  }

  test("the app's own setView does not raise the event", () => {
    const { controls, follows } = rig({ follow: { frame: "base" } });
    controls.setView({ follow: null });
    controls.setView({ follow: { frame: "other" } });
    expect(follows).toEqual([]);
  });

  test("scroll pan in the top-down view drops it", () => {
    const { controls, follows } = rig({ mode: "topdown", follow: { frame: "base" } });
    controls.input(wheel(-4));
    expect(follows).toEqual([null]);
  });
});
