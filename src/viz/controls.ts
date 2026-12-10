// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Camera controls: an orbit view (a perspective camera around a focal point, z up) and a top-down
// orthographic view, with two input mappings.
//
// `rviz`: RViz-like. Written here.
//
// `rerun`: the mapping of Rerun's spatial views (rerun-io/rerun, MIT OR Apache-2.0), ported from
//   crates/viewer_support/re_view/src/controls.rs   which button and modifier does what, speed modifiers
//   crates/views/re_view_spatial/src/eye.rs         3D: rotate, pan, zoom, WASD/QE, focus_point, tracking an entity
//   crates/views/re_view_spatial/src/ui_3d.rs       3D: help text (the controls), double click to focus
//   crates/viewer_support/re_view/src/pan_zoom_2d.rs  2D: drag and scroll pan, pinch and ctrl/cmd+scroll zoom
//                                                     about the pointer, double click resets
//   crates/views/re_view_spatial/src/ui_2d.rs       2D: help text
// and, for the scroll and pinch deltas, `wheel.ts`.
//
// The controls are driven by plain `ViewInput` events and a per-frame `update`, so the same code runs
// on the main thread and in a Worker that only receives forwarded events, and they allocate nothing
// per event.

import { Plane, Raycaster, Vector2, Vector3 } from "three";
import type { Camera, OrthographicCamera, PerspectiveCamera } from "three";
import type { ViewInput } from "./input.js";
import { PINCH_ZOOM_PER_PX, SCROLL_ZOOM_PER_PX, smoothFactor, WheelSmoother } from "./wheel.js";

/** `orbit` is a perspective camera around a focal point; `topdown` is an orthographic camera looking down z. */
export type ViewMode = "orbit" | "topdown";

/** How pointer, wheel and key input moves the camera: `rerun` as Rerun's spatial views do, `rviz` as RViz does. */
export type ControlScheme = "rerun" | "rviz";

/** A TF frame the focal point follows. */
export interface FollowTarget {
  /** The frame whose origin the focal point tracks. */
  frame: string;
}

/** A point of the scene. */
export interface ScenePoint {
  /** Metres, in the fixed frame. */
  x: number;
  /** Metres, in the fixed frame. */
  y: number;
  /** Metres, in the fixed frame. */
  z: number;
}

/** A camera view. */
export interface ViewState {
  /** The view mode. */
  mode: ViewMode;
  /** The focal point. */
  target: {
    /** Metres, in the fixed frame. */
    x: number;
    /** Metres, in the fixed frame. */
    y: number;
    /** Metres, in the fixed frame. */
    z: number;
  };
  /** Orbit view: distance from the focal point to the camera, in metres. */
  distance: number;
  /** Angle of the camera around z, from the x axis (orbit), or of the screen's up direction (top-down), in radians. */
  yaw: number;
  /** Orbit view: elevation above the xy plane, in radians. */
  pitch: number;
  /** Top-down view: pixels per metre. */
  scale: number;
  /** The input mapping. */
  controls: ControlScheme;
  /** The frame the focal point follows, or null. While set, the focal point is at the frame's origin in the fixed frame once the frame is in the TF tree; panning drops it. */
  follow: FollowTarget | null;
}

/** A view with any of its fields left out; what is left out keeps its value. */
export type ViewOptions = Partial<Omit<ViewState, "target">> & {
  /** The focal point; fields left out keep their value. */
  target?: Partial<ViewState["target"]>;
};

/** The view used for what `ViewOptions` leaves out. */
export const DEFAULT_VIEW: Readonly<ViewState> = { mode: "orbit", target: { x: 0, y: 0, z: 0 }, distance: 10, yaw: Math.PI / 4, pitch: Math.PI / 4, scale: 20, controls: "rerun", follow: null };

const MAX_PITCH = Math.PI / 2 - 0.01;
const ROTATE_RAD_PER_PX = 0.005;
const ZOOM_PER_PX = 0.005;
const ZOOM_PER_WHEEL = 0.001;

// Rerun (eye.rs): the pitch limit avoids the zenith and nadir, the radius has a floor of twice the
// near plane (0.01), rotation is 0.004 rad per pixel, a pan moves 0.001 of the orbit radius per pixel.
const RERUN_MAX_PITCH = 0.99 * (Math.PI / 2);
const RERUN_MIN_DISTANCE = 0.02;
const RERUN_ROTATE_RAD_PER_PX = 0.004;
const RERUN_PAN_PER_PX = 0.001;
const RERUN_SPEED_UP = 10;
const RERUN_SLOW_DOWN = 0.1;
const MIN_SCALE = 0.01;

type KeyInput = Extract<ViewInput, { type: "keydown" | "keyup" | "blur" }>;
type PointerInput = Exclude<ViewInput, KeyInput>;

function isKey(e: ViewInput): e is KeyInput {
  return e.type === "keydown" || e.type === "keyup" || e.type === "blur";
}

type Drag = "rotate" | "pan" | "zoom" | null;

/** Options of `ViewControls`. */
export interface ViewControlsOptions {
  /** The camera of the orbit view. */
  perspective?: PerspectiveCamera | null;
  /** The camera of the top-down view. */
  orthographic?: OrthographicCamera | null;
  /** The initial view. */
  view?: ViewOptions;
  /**
   * Finds the point of the scene under a pixel (CSS pixels from the top left of the canvas), for the
   * double click that moves the focal point. Return null where nothing is hit: the controls then use
   * the plane `z` = the focal point's `z`.
   */
  pick?: ((x: number, y: number) => ScenePoint | null) | null;
  /** Called when the user's input drops the followed frame (a pan, a fly key, a double click that refocuses). */
  onFollowChange?: (follow: FollowTarget | null) => void;
  /** The platform is macOS, which decides the slow-down modifier of the `rerun` scheme (control on macOS, alt elsewhere). Default: detected from `navigator`. */
  mac?: boolean;
}

function detectMac(): boolean {
  const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator;
  return /mac|iphone|ipad/i.test(nav?.platform ?? nav?.userAgent ?? "");
}

/**
 * Camera controls for an orbit view and a top-down view. With the `rviz` scheme left drag rotates,
 * middle drag or shift plus left drag pans, right drag and the wheel zoom about the focal point. With
 * the `rerun` scheme (the default) the orbit view rotates on left drag, pans on right or middle drag or
 * ctrl/cmd plus left drag, zooms about the focal point on scroll and pinch, flies on WASD and QE, and
 * moves the focal point to the point under the pointer on a double click; the top-down view pans on drag
 * and scroll and zooms about the pointer on pinch and ctrl/cmd plus scroll. The focal point can follow
 * a TF frame (`ViewState.follow`; the viewer feeds it with `setFollowTarget`).
 */
export class ViewControls {
  private readonly perspective: PerspectiveCamera | null;
  private readonly orthographic: OrthographicCamera | null;
  private state: ViewState;
  private home: ViewState;
  private width = 1;
  private height = 1;
  private drag: Drag = null;
  private dragModifierPan = false;
  private lastX = 0;
  private lastY = 0;
  private picker: ViewControlsOptions["pick"];
  private readonly onFollowChange: ((follow: FollowTarget | null) => void) | undefined;
  private readonly mac: boolean;
  private readonly wheel = new WheelSmoother();
  private wheelX = 0;
  private wheelY = 0;
  private wheelZoom = false;
  private shift = false;
  private slow = false;
  private readonly keys = new Set<string>();
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly plane = new Plane(new Vector3(0, 0, 1), 0);
  private readonly hit = new Vector3();
  private velocity = { x: 0, y: 0, z: 0 };

  /** Creates controls for the given cameras; at least one is required. The orbit view uses `perspective` and the top-down view `orthographic`. */
  constructor(opts: ViewControlsOptions) {
    this.perspective = opts.perspective ?? null;
    this.orthographic = opts.orthographic ?? null;
    if (!this.perspective && !this.orthographic) throw new Error("ViewControls needs a camera");
    this.picker = opts.pick ?? null;
    this.onFollowChange = opts.onFollowChange;
    this.mac = opts.mac ?? detectMac();
    this.state = { ...DEFAULT_VIEW, target: { ...DEFAULT_VIEW.target }, mode: this.perspective ? "orbit" : "topdown" };
    this.setView(opts.view ?? {});
    this.home = this.getView();
  }

  /** The camera of the current mode. */
  get camera(): Camera {
    return (this.state.mode === "orbit" ? this.perspective : this.orthographic) as Camera;
  }

  /** The frame the focal point follows, or null. */
  get followFrame(): string | null {
    return this.state.follow ? this.state.follow.frame : null;
  }

  /** A copy of the current view. */
  getView(): ViewState {
    return { ...this.state, target: { ...this.state.target }, follow: this.state.follow ? { ...this.state.follow } : null };
  }

  /** Sets the function that finds the scene point under a pixel; see `ViewControlsOptions.pick`. */
  setPicker(pick: ViewControlsOptions["pick"]): void {
    this.picker = pick ?? null;
  }

  /** Merges `view` into the current view; a mode that has no camera is ignored. */
  setView(view: ViewOptions): void {
    const s = this.state;
    if (view.mode && ((view.mode === "orbit" && this.perspective) || (view.mode === "topdown" && this.orthographic))) s.mode = view.mode;
    if (view.controls && view.controls !== s.controls) {
      s.controls = view.controls;
      this.cancelInput();
    }
    if (view.follow !== undefined) s.follow = view.follow ? { frame: view.follow.frame } : null;
    if (view.target) {
      if (view.target.x !== undefined) s.target.x = view.target.x;
      if (view.target.y !== undefined) s.target.y = view.target.y;
      if (view.target.z !== undefined) s.target.z = view.target.z;
    }
    if (view.distance !== undefined) s.distance = Math.max(0.01, view.distance);
    if (view.yaw !== undefined) s.yaw = view.yaw;
    if (view.pitch !== undefined) s.pitch = clampPitch(view.pitch, MAX_PITCH);
    if (view.scale !== undefined) s.scale = Math.max(MIN_SCALE, view.scale);
    this.apply();
  }

  /**
   * Moves the focal point to a point of the fixed frame while a frame is followed; the viewer calls it
   * with the followed frame's origin before each frame. Does nothing when no frame is followed.
   */
  setFollowTarget(x: number, y: number, z: number): void {
    const s = this.state;
    if (!s.follow || (s.target.x === x && s.target.y === y && s.target.z === z)) return;
    s.target.x = x;
    s.target.y = y;
    s.target.z = z;
    this.apply();
  }

  /** The viewport size in CSS pixels. */
  setSize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.apply();
  }

  /** Handles an input event; returns true when the view changed or the controls need `update` calls to finish the motion. */
  input(e: ViewInput): boolean {
    if (isKey(e)) return this.key(e);
    return this.state.controls === "rviz" ? this.inputRviz(e) : this.inputRerun(e);
  }

  /**
   * Advances what takes time by `dt` seconds: the release of long scroll deltas and the fly keys of
   * the `rerun` scheme. Call it once per frame while it returns true; it returns whether it needs another call.
   */
  update(dt: number): boolean {
    if (this.state.controls !== "rerun") return false;
    let active = false;
    if (this.wheel.pending) {
      this.wheel.drain(dt);
      this.scroll(this.wheel.x, this.wheel.y, this.wheelX, this.wheelY, this.wheelZoom);
      active = this.wheel.pending;
    }
    if (this.state.mode === "orbit" && this.fly(dt)) active = true;
    return active;
  }

  // ---- rviz ------------------------------------------------------------------------------------

  private inputRviz(e: PointerInput): boolean {
    const s = this.state;
    if (e.type === "pointerdown") {
      this.drag = e.button === 1 ? "pan" : e.button === 2 ? "zoom" : e.shift ? "pan" : "rotate";
      this.lastX = e.x;
      this.lastY = e.y;
      return false;
    }
    if (e.type === "pointerup") {
      this.drag = null;
      return false;
    }
    if (e.type === "dblclick") return false;
    if (e.type === "wheel") {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      this.zoomRviz(e.deltaY * unit * ZOOM_PER_WHEEL);
      this.apply();
      return true;
    }
    if (!this.drag) return false;
    const dx = e.x - this.lastX;
    const dy = e.y - this.lastY;
    this.lastX = e.x;
    this.lastY = e.y;
    if (dx === 0 && dy === 0) return false;
    if (this.drag === "rotate") {
      s.yaw -= dx * ROTATE_RAD_PER_PX;
      if (s.mode === "orbit") s.pitch = clampPitch(s.pitch + dy * ROTATE_RAD_PER_PX, MAX_PITCH);
    } else if (this.drag === "pan") {
      this.pan(dx, dy, null);
    } else {
      this.zoomRviz(dy * ZOOM_PER_PX);
    }
    this.apply();
    return true;
  }

  private zoomRviz(amount: number): void {
    const s = this.state;
    const factor = Math.exp(amount);
    if (s.mode === "orbit") s.distance = Math.max(0.01, s.distance * factor);
    else s.scale = Math.max(MIN_SCALE, s.scale / factor);
  }

  // ---- rerun -----------------------------------------------------------------------------------

  private inputRerun(e: PointerInput): boolean {
    const s = this.state;
    this.shift = e.shift;
    this.slow = this.mac ? e.ctrl : e.alt === true;
    if (e.type === "wheel") return this.wheelRerun(e);
    if (e.type === "dblclick") return e.button === 0 && this.doubleClick(e.x, e.y);
    if (e.type === "pointerdown") {
      // Orbit: left rotates, ctrl/cmd plus left pans like the secondary button. Rerun's middle button
      // rolls; there is no roll here, so the middle button pans. Top-down: any button pans.
      const modifierPan = e.button === 0 && (e.ctrl || e.meta === true);
      this.drag = s.mode === "topdown" || e.button !== 0 || modifierPan ? "pan" : "rotate";
      this.dragModifierPan = modifierPan;
      this.lastX = e.x;
      this.lastY = e.y;
      return false;
    }
    if (e.type === "pointerup") {
      this.drag = null;
      return false;
    }
    if (!this.drag) return false;
    const dx = e.x - this.lastX;
    const dy = e.y - this.lastY;
    this.lastX = e.x;
    this.lastY = e.y;
    if (dx === 0 && dy === 0) return false;
    if (this.drag === "rotate") {
      s.yaw -= dx * RERUN_ROTATE_RAD_PER_PX;
      s.pitch = clampPitch(s.pitch + dy * RERUN_ROTATE_RAD_PER_PX, RERUN_MAX_PITCH);
    } else {
      this.pan(dx, dy, RERUN_PAN_PER_PX * s.distance * this.speedFactor(this.dragModifierPan));
    }
    this.apply();
    return true;
  }

  private speedFactor(ignoreSlow: boolean): number {
    return (this.shift ? RERUN_SPEED_UP : 1) * (this.slow && !ignoreSlow ? RERUN_SLOW_DOWN : 1);
  }

  private wheelRerun(e: Extract<ViewInput, { type: "wheel" }>): boolean {
    if (e.pinch) {
      this.zoomRerun(Math.exp(-PINCH_ZOOM_PER_PX * e.deltaY), e.x, e.y);
      return true;
    }
    this.wheelX = e.x;
    this.wheelY = e.y;
    this.wheelZoom = e.ctrl || e.meta === true;
    this.wheel.push(e.deltaX ?? 0, e.deltaY, e.deltaMode ?? 0, this.height);
    this.scroll(this.wheel.x, this.wheel.y, e.x, e.y, this.wheelZoom);
    return true;
  }

  /** Applies a scroll delta (egui's sign: content moves with it). The orbit view always zooms; the top-down view pans, or zooms with ctrl/cmd. */
  private scroll(sx: number, sy: number, x: number, y: number, zoomModifier: boolean): void {
    if (sx === 0 && sy === 0) return;
    const s = this.state;
    if (s.mode === "orbit" || zoomModifier) this.zoomRerun(Math.exp((sx + sy) * SCROLL_ZOOM_PER_PX), x, y);
    else {
      this.pan(sx, sy, null);
      this.apply();
    }
  }

  /** Zooms in by `factor`: the orbit view about the focal point, the top-down view about the pixel (x, y). */
  private zoomRerun(factor: number, x: number, y: number): void {
    const s = this.state;
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    if (s.mode === "orbit") {
      s.distance = Math.max(RERUN_MIN_DISTANCE, s.distance / factor);
    } else {
      const old = s.scale;
      s.scale = Math.max(MIN_SCALE, old * factor);
      if (!s.follow) {
        const ox = x - this.width / 2;
        const oy = y - this.height / 2;
        const k = 1 / old - 1 / s.scale;
        const cy = Math.cos(s.yaw);
        const sy = Math.sin(s.yaw);
        // The pixel's offset from the focal point is `right * ox + up * -oy` (metres times scale), with the screen's right (sin, -cos) and up (cos, sin).
        s.target.x += (sy * ox - cy * oy) * k;
        s.target.y += (-cy * ox - sy * oy) * k;
      }
    }
    this.apply();
  }

  /**
   * Orbit: the focal point moves to the picked point (the ground plane at the focal point's height
   * where nothing is picked), keeping the viewing direction and putting the eye at its current
   * distance from that point (`EyeState::focus_point`). Top-down: resets the view to its initial
   * scale and heading, and its initial focal point unless a frame is followed (Rerun's double click
   * resets a 2D view).
   */
  private doubleClick(x: number, y: number): boolean {
    const s = this.state;
    if (s.mode === "topdown") {
      s.scale = this.home.scale;
      s.yaw = this.home.yaw;
      if (!s.follow) {
        s.target.x = this.home.target.x;
        s.target.y = this.home.target.y;
      }
      this.apply();
      return true;
    }
    const p = (this.picker ? this.picker(x, y) : null) ?? this.ground(x, y, s.target.z);
    if (!p) return false;
    const cp = Math.cos(s.pitch);
    const ex = s.target.x + s.distance * cp * Math.cos(s.yaw);
    const ey = s.target.y + s.distance * cp * Math.sin(s.yaw);
    const ez = s.target.z + s.distance * Math.sin(s.pitch);
    s.distance = Math.max(RERUN_MIN_DISTANCE, Math.hypot(p.x - ex, p.y - ey, p.z - ez));
    s.target.x = p.x;
    s.target.y = p.y;
    s.target.z = p.z;
    this.dropFollow();
    this.apply();
    return true;
  }

  private ground(x: number, y: number, z: number): ScenePoint | null {
    const camera = this.camera;
    this.ndc.set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2);
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc, camera);
    this.plane.constant = -z;
    const hit = this.raycaster.ray.intersectPlane(this.plane, this.hit);
    return hit ? { x: hit.x, y: hit.y, z: hit.z } : null;
  }

  private key(e: KeyInput): boolean {
    if (e.type === "blur") {
      this.keys.clear();
      return false;
    }
    if (this.state.controls !== "rerun") return false;
    this.shift = e.shift;
    this.slow = this.mac ? e.ctrl : e.alt;
    if (e.code !== "KeyW" && e.code !== "KeyA" && e.code !== "KeyS" && e.code !== "KeyD" && e.code !== "KeyQ" && e.code !== "KeyE") return false;
    if (e.type === "keydown") this.keys.add(e.code);
    else this.keys.delete(e.code);
    return e.type === "keydown" && this.state.mode === "orbit";
  }

  /** WASD and QE: the eye and the focal point move together, in the camera's frame (x right, y up, z back), at the orbit radius per second (`handle_keyboard_navigation`). Returns whether a key is down. */
  private fly(dt: number): boolean {
    const k = this.keys;
    let lx = (k.has("KeyD") ? 1 : 0) - (k.has("KeyA") ? 1 : 0);
    let ly = (k.has("KeyE") ? 1 : 0) - (k.has("KeyQ") ? 1 : 0);
    let lz = (k.has("KeyS") ? 1 : 0) - (k.has("KeyW") ? 1 : 0);
    const v = this.velocity;
    const len = Math.hypot(lx, ly, lz);
    if (len === 0) {
      v.x = 0;
      v.y = 0;
      v.z = 0;
      return false;
    }
    lx /= len;
    ly /= len;
    lz /= len;
    const s = this.state;
    const speed = s.distance * this.speedFactor(false);
    const cy = Math.cos(s.yaw);
    const sy = Math.sin(s.yaw);
    const cp = Math.cos(s.pitch);
    const sp = Math.sin(s.pitch);
    // Camera right (-sin yaw, cos yaw, 0), up (-sin pitch cos yaw, -sin pitch sin yaw, cos pitch), back (cos pitch cos yaw, cos pitch sin yaw, sin pitch).
    const wx = speed * (-sy * lx - sp * cy * ly + cp * cy * lz);
    const wy = speed * (cy * lx - sp * sy * ly + cp * sy * lz);
    const wz = speed * (cp * ly + sp * lz);
    const t = smoothFactor(0.9, 0.2, dt);
    v.x += (wx - v.x) * t;
    v.y += (wy - v.y) * t;
    v.z += (wz - v.z) * t;
    if (dt > 0) {
      s.target.x += v.x * dt;
      s.target.y += v.y * dt;
      s.target.z += v.z * dt;
      this.dropFollow();
      this.apply();
    }
    return true;
  }

  // ---- shared ----------------------------------------------------------------------------------

  private cancelInput(): void {
    this.drag = null;
    this.keys.clear();
    this.wheel.reset();
    this.velocity = { x: 0, y: 0, z: 0 };
  }

  private dropFollow(): void {
    if (!this.state.follow) return;
    this.state.follow = null;
    this.onFollowChange?.(null);
  }

  /**
   * Moves the focal point so the scene follows a drag of (dx, dy) pixels. `orbitPerPixel` is the
   * metres per pixel of the orbit view; null derives it from the field of view, so that the scene
   * stays under the pointer. Drops the followed frame.
   */
  private pan(dx: number, dy: number, orbitPerPixel: number | null): void {
    const s = this.state;
    const cy = Math.cos(s.yaw);
    const sy = Math.sin(s.yaw);
    if (s.mode === "orbit") {
      const cam = this.perspective as PerspectiveCamera;
      const perPixel = orbitPerPixel ?? (2 * s.distance * Math.tan((cam.fov * Math.PI) / 360)) / this.height;
      const cp = Math.cos(s.pitch);
      const sp = Math.sin(s.pitch);
      // The camera's right vector is (-sin yaw, cos yaw, 0) and its up vector (-sin pitch cos yaw, -sin pitch sin yaw, cos pitch).
      // The scene follows the pointer, so the focal point moves against the drag.
      s.target.x += (dx * sy - dy * sp * cy) * perPixel;
      s.target.y += (-dx * cy - dy * sp * sy) * perPixel;
      s.target.z += dy * cp * perPixel;
    } else {
      const perPixel = 1 / s.scale;
      // The screen's up direction is (cos yaw, sin yaw, 0) and its right (sin yaw, -cos yaw, 0).
      s.target.x += (-dx * sy + dy * cy) * perPixel;
      s.target.y += (dx * cy + dy * sy) * perPixel;
    }
    this.dropFollow();
  }

  /** Writes the state into the camera: pose and projection. Allocates nothing. */
  private apply(): void {
    const s = this.state;
    const aspect = this.width / this.height;
    if (s.mode === "orbit") {
      const cam = this.perspective as PerspectiveCamera;
      const cp = Math.cos(s.pitch);
      cam.up.set(0, 0, 1);
      cam.position.set(s.target.x + s.distance * cp * Math.cos(s.yaw), s.target.y + s.distance * cp * Math.sin(s.yaw), s.target.z + s.distance * Math.sin(s.pitch));
      cam.lookAt(s.target.x, s.target.y, s.target.z);
      cam.aspect = aspect;
      cam.near = Math.max(0.01, s.distance * 0.01);
      cam.far = Math.max(1000, s.distance * 200);
      cam.updateProjectionMatrix();
    } else {
      const cam = this.orthographic as OrthographicCamera;
      const halfW = this.width / (2 * s.scale);
      const halfH = this.height / (2 * s.scale);
      cam.up.set(Math.cos(s.yaw), Math.sin(s.yaw), 0);
      cam.position.set(s.target.x, s.target.y, s.target.z + 500);
      cam.lookAt(s.target.x, s.target.y, s.target.z);
      cam.left = -halfW;
      cam.right = halfW;
      cam.top = halfH;
      cam.bottom = -halfH;
      cam.near = 0.1;
      cam.far = 1000;
      cam.updateProjectionMatrix();
    }
  }
}

function clampPitch(p: number, max: number): number {
  return Math.min(max, Math.max(-max, p));
}
