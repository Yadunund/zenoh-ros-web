// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// How a drag on an interactive marker control moves the marker: the projection of the pointer onto the
// control's axis, plane or ring, and the relative motions of the 3D controls. A port of RViz's
// InteractiveMarkerControl (rviz_default_plugins, BSD-3-Clause) for mouse input. Everything is computed in the
// marker's reference frame (the frame of its header): the pointer ray and the camera axes are given in it.

import { Quaternion, Ray, Vector2, Vector3 } from "three";
import { InteractionMode, OrientationMode } from "./autocomplete.js";

/** A pose: position and orientation. */
export interface PoseQ {
  /** Metres. */
  position: Vector3;
  /** A unit quaternion. */
  orientation: Quaternion;
}

/** The parts of a control that decide how it moves. */
export interface ControlSpec {
  /** `InteractiveMarkerControl.interaction_mode`. */
  mode: number;
  /** `InteractiveMarkerControl.orientation_mode`. */
  orientationMode: number;
  /** The control's orientation, normalised; its x axis is the axis of the control and the normal of its plane. */
  orientation: Quaternion;
  /** `InteractiveMarkerControl.independent_marker_orientation`. */
  independent: boolean;
}

/** The camera as a drag sees it, in the marker's reference frame. */
export interface DragView {
  /** The ray from the camera through a pixel (CSS pixels from the canvas's top left), or null when there is none. */
  ray(x: number, y: number, out: Ray): Ray | null;
  /** The pixel a point projects to, or null behind the camera. */
  toScreen(p: Vector3, out: Vector2): Vector2 | null;
  /** The direction the camera looks in, a unit vector. */
  readonly direction: Vector3;
  /** The camera's up axis, a unit vector. */
  readonly up: Vector3;
  /** The camera's right axis, a unit vector. */
  readonly right: Vector3;
}

/** Modifier keys of a pointer event. */
export interface Modifiers {
  /** The shift key. */
  shift: boolean;
  /** The control key (or command on a Mac). */
  ctrl: boolean;
}

const EPSILON = 1e-6;
/** Radians per pixel of the relative rotations: 300 pixels turn a full circle. */
const MOUSE_ROTATE = (2 * 3.14) / 300;
/** Metres per pixel of a relative move along the view ray when the plane test gives none. */
const DEFAULT_MOUSE_Z_SCALE = 0.001;
/** A wheel delta in pixels (100 to a notch) to the RViz wheel delta (120 to a notch) times RViz's scale (2 metres to a notch). */
const WHEEL_METRES_PER_PIXEL = 1.2 * (1 / 8) * (2 / 15);

const X = new Vector3(1, 0, 0);
const Z = new Vector3(0, 0, 1);

/** The point of the line through `start` along `dir` nearest to `p`. */
export function closestPointOnLineToPoint(start: Vector3, dir: Vector3, p: Vector3, out = new Vector3()): Vector3 {
  const factor = out.copy(p).sub(start).dot(dir) / dir.dot(dir);
  return out.copy(dir).multiplyScalar(factor).add(start);
}

/** The point of the line `target` nearest to the line `mouse`, or null when they are parallel. */
export function findClosestPoint(target: Ray, mouse: Ray, out = new Vector3()): Vector3 | null {
  const v13 = new Vector3().subVectors(target.origin, mouse.origin);
  const v43 = mouse.direction;
  const v21 = target.direction;
  const d1343 = v13.dot(v43);
  const d4321 = v43.dot(v21);
  const d1321 = v13.dot(v21);
  const d4343 = v43.dot(v43);
  const d2121 = v21.dot(v21);
  const denom = d2121 * d4343 - d4321 * d4321;
  if (Math.abs(denom) <= EPSILON) return null;
  const mua = (d1343 * d4321 - d1321 * d4343) / denom;
  return target.at(mua, out);
}

/**
 * Where `ray` meets the plane through `point` whose normal is the control's x axis turned by `planeOrientation`; null when
 * it does not (parallel, or behind the ray's origin).
 */
export function intersectYzPlane(ray: Ray, point: Vector3, planeOrientation: Quaternion, controlOrientation: Quaternion, out = new Vector3()): Vector3 | null {
  const normal = new Vector3().copy(X).applyQuaternion(controlOrientation).applyQuaternion(planeOrientation);
  const denom = normal.dot(ray.direction);
  if (Math.abs(denom) <= EPSILON) return null;
  const t = new Vector3().subVectors(point, ray.origin).dot(normal) / denom;
  if (t < 0) return null;
  return ray.at(t, out);
}

/** The shortest rotation from `a` to `b` (Ogre's `getRotationTo`): about `fallback` by half a turn when they are opposite. */
export function rotationTo(a: Vector3, b: Vector3, fallback: Vector3, out = new Quaternion()): Quaternion {
  const u = new Vector3().copy(a).normalize();
  const v = new Vector3().copy(b).normalize();
  if (u.lengthSq() === 0 || v.lengthSq() === 0) return out.identity();
  if (u.dot(v) < -1 + 1e-9) return out.setFromAxisAngle(new Vector3().copy(fallback).normalize(), Math.PI);
  return out.setFromUnitVectors(u, v);
}

/** The signed angle of a rotation about `axis` (unit): its angle times the cosine between its axis and `axis`. */
function angleAbout(q: Quaternion, axis: Vector3): number {
  const w = Math.min(1, Math.max(-1, q.w));
  const angle = 2 * Math.acos(w);
  const s = Math.sqrt(1 - w * w);
  if (s < 1e-9) return 0;
  return angle * ((q.x * axis.x + q.y * axis.y + q.z * axis.z) / s);
}

/**
 * The orientation of a VIEW_FACING control's frame: the control's x axis along the view direction and its z axis up on the screen,
 * turned by `rotation` radians about the view direction.
 */
export function viewFacingOrientation(control: Quaternion, view: Pick<DragView, "direction" | "up">, rotation: number, out = new Quaternion()): Quaternion {
  const cx = new Vector3().copy(X).applyQuaternion(control);
  const cz = new Vector3().copy(Z).applyQuaternion(control);
  const toView = rotationTo(cx, view.direction, Z);
  const z2 = cz.applyQuaternion(toView);
  const alignUp = rotationTo(z2, view.up, view.direction);
  const aroundView = new Quaternion().setFromAxisAngle(view.direction, rotation);
  return out.copy(aroundView).multiply(alignUp).multiply(toView);
}

/**
 * The drag of one control. `rotation` is the angle the control has turned by (RViz's `rotation_`): it turns the frame of a FIXED control and
 * of a VIEW_FACING one about their axis, and it is kept between drags. `begin` grabs the control, `move`, `wheel` and `modifiers` move the
 * pose given to `begin` in place and return true when it changed.
 */
export class ControlDragger {
  /** The angle the control has turned by, in radians. */
  rotation = 0;
  private pose: PoseQ | null = null;
  private readonly grab = new Vector3();
  private readonly positionAtDown = new Vector3();
  private readonly orientationAtDown = new Quaternion();
  private readonly frameAtDown = new Quaternion();
  private rotationAtDown = 0;
  private readonly axis = new Vector3();
  private readonly centerRelControl = new Vector3();
  private readonly grabRelControl = new Vector3();
  private zScale = DEFAULT_MOUSE_Z_SCALE;
  private lastX = 0;
  private lastY = 0;
  private mods: Modifiers = { shift: false, ctrl: false };
  private readonly ray = new Ray();
  private readonly v1 = new Vector3();
  private readonly v2 = new Vector3();
  private readonly q1 = new Quaternion();

  /** Creates the dragger of a control. */
  constructor(
    /** The control it drags. */
    readonly spec: ControlSpec,
  ) {}

  /** Whether a drag is in progress. */
  get dragging(): boolean {
    return this.pose !== null;
  }

  /** The orientation of the control's frame in the reference frame for a marker of orientation `markerOrientation`. `view` is needed for VIEW_FACING. */
  frameOrientation(markerOrientation: Quaternion, view: Pick<DragView, "direction" | "up"> | null, out = new Quaternion()): Quaternion {
    switch (this.spec.orientationMode) {
      case OrientationMode.INHERIT:
        return out.copy(markerOrientation);
      case OrientationMode.FIXED:
        return out.setFromAxisAngle(this.v1.copy(X).applyQuaternion(this.spec.orientation), this.rotation);
      default:
        return view ? viewFacingOrientation(this.spec.orientation, view, this.rotation, out) : out.identity();
    }
  }

  /** The orientation of the frame the control's markers are drawn in. */
  markersOrientation(markerOrientation: Quaternion, view: Pick<DragView, "direction" | "up"> | null, out = new Quaternion()): Quaternion {
    if (this.spec.orientationMode === OrientationMode.VIEW_FACING && this.spec.independent) return out.copy(markerOrientation);
    return this.frameOrientation(markerOrientation, view, out);
  }

  /**
   * Grabs the control at pixel (`x`, `y`) with the grabbed point `grab` (null when the pick found no point: the control's origin) for
   * the marker pose `pose`, which later calls change in place.
   */
  begin(view: DragView, x: number, y: number, grab: Vector3 | null, pose: PoseQ, mods: Modifiers): void {
    this.pose = pose;
    this.grab.copy(grab ?? pose.position);
    this.positionAtDown.copy(pose.position);
    this.orientationAtDown.copy(pose.orientation);
    const frame = this.frameOrientation(pose.orientation, view, this.frameAtDown);
    this.rotationAtDown = this.rotation;
    this.axis.copy(X).applyQuaternion(this.spec.orientation).applyQuaternion(frame);
    const center = closestPointOnLineToPoint(pose.position, this.axis, this.grab, this.v1);
    const inverse = this.q1.copy(frame).invert();
    this.centerRelControl.copy(center).sub(pose.position).applyQuaternion(inverse);
    this.grabRelControl.copy(this.grab).sub(pose.position).applyQuaternion(inverse);
    this.lastX = x;
    this.lastY = y;
    this.mods = { ...mods };
    this.zScale = DEFAULT_MOUSE_Z_SCALE;
    const r0 = view.ray(x, y, new Ray());
    const r1 = view.ray(x, y + 10, new Ray());
    if (r0 && r1) {
      const a = intersectYzPlane(r0, this.grab, frame, this.spec.orientation, new Vector3());
      const b = intersectYzPlane(r1, this.grab, frame, this.spec.orientation, new Vector3());
      if (a && b) {
        const s = a.distanceTo(b) / 10;
        if (s > 1e-30) this.zScale = s;
      }
    }
  }

  /** Ends the drag. */
  end(): void {
    this.pose = null;
  }

  /** Moves the pointer to (`x`, `y`) with `mods` held. True when the pose changed. */
  move(view: DragView, x: number, y: number, mods: Modifiers): boolean {
    const pose = this.pose;
    if (!pose) return false;
    if (mods.shift !== this.mods.shift || mods.ctrl !== this.mods.ctrl) this.regrab(view, mods);
    const ray = view.ray(x, y, this.ray);
    const dx = x - this.lastX;
    const dy = y - this.lastY;
    this.lastX = x;
    this.lastY = y;
    switch (this.spec.mode) {
      case InteractionMode.MOVE_AXIS:
        return this.moveAxis(view, x, y, pose);
      case InteractionMode.MOVE_PLANE:
        return ray !== null && this.movePlane(view, ray, pose);
      case InteractionMode.MOVE_ROTATE:
        return ray !== null && this.moveRotate(view, ray, pose);
      case InteractionMode.ROTATE_AXIS:
        return ray !== null && this.rotate(ray, pose);
      case InteractionMode.MOVE_3D:
      case InteractionMode.ROTATE_3D:
      case InteractionMode.MOVE_ROTATE_3D: {
        const rotating = this.spec.mode === InteractionMode.ROTATE_3D || (this.spec.mode === InteractionMode.MOVE_ROTATE_3D && mods.ctrl);
        if (rotating) return mods.shift ? this.rotateZRelative(view, dx, dy, pose) : this.rotateXYRelative(view, dx, dy, pose);
        if (mods.shift) return this.moveZRelative(dx, dy, pose);
        return ray !== null && this.moveViewPlane(view, ray, pose);
      }
      default:
        return false;
    }
  }

  /** A wheel turn of `deltaY` pixels (positive towards the user) while dragging: MOVE_3D and MOVE_ROTATE_3D move along the view ray. */
  wheel(view: DragView, deltaY: number): boolean {
    const pose = this.pose;
    if (!pose || (this.spec.mode !== InteractionMode.MOVE_3D && this.spec.mode !== InteractionMode.MOVE_ROTATE_3D)) return false;
    const ray = view.ray(this.lastX, this.lastY, this.ray);
    if (!ray) return false;
    pose.position.addScaledVector(ray.direction, -deltaY * WHEEL_METRES_PER_PIXEL);
    this.positionAtDown.copy(pose.position);
    return true;
  }

  /** A change of the modifiers starts the motion again from where the marker and the last pointer position are, so that switching between motions does not jump. */
  private regrab(view: DragView, mods: Modifiers): void {
    const pose = this.pose as PoseQ;
    this.mods = { ...mods };
    const ray = view.ray(this.lastX, this.lastY, this.ray);
    const plane = ray ? this.viewPlanePoint(view, ray) : null;
    if (plane) this.grab.copy(plane);
    this.positionAtDown.copy(pose.position);
    this.orientationAtDown.copy(pose.orientation);
  }

  private viewPlanePoint(view: DragView, ray: Ray): Vector3 | null {
    const denom = view.direction.dot(ray.direction);
    if (Math.abs(denom) <= EPSILON) return null;
    const t = this.v2.subVectors(this.grab, ray.origin).dot(view.direction) / denom;
    return t < 0 ? null : ray.at(t, new Vector3());
  }

  private currentFrame(view: DragView, pose: PoseQ, out: Quaternion): Quaternion {
    return this.frameOrientation(pose.orientation, view, out);
  }

  /** MOVE_AXIS: the pointer's closest point on the axis in screen space, then the axis point under it. */
  private moveAxis(view: DragView, x: number, y: number, pose: PoseQ): boolean {
    const dir = new Vector3().copy(X).applyQuaternion(this.spec.orientation).applyQuaternion(this.currentFrame(view, pose, new Quaternion()));
    const control = new Ray(this.grab.clone(), dir);
    const s0 = view.toScreen(control.origin, new Vector2());
    const s1 = view.toScreen(control.at(1, new Vector3()), new Vector2());
    if (!s0 || !s1) return false;
    const sd = new Vector2().subVectors(s1, s0);
    const denom = sd.dot(sd);
    if (Math.abs(denom) <= EPSILON) return false;
    const factor = new Vector2(x, y).sub(s0).dot(sd) / denom;
    const sp = s0.clone().addScaledVector(sd, factor);
    const mouse = view.ray(sp.x, sp.y, new Ray());
    if (!mouse) return false;
    const closest = findClosestPoint(control, mouse, new Vector3());
    if (!closest) return false;
    pose.position.copy(closest).sub(this.grab).add(this.positionAtDown);
    return true;
  }

  /** MOVE_PLANE: the point of the plane through the grabbed point under the pointer. */
  private movePlane(view: DragView, ray: Ray, pose: PoseQ): boolean {
    const frame = this.currentFrame(view, pose, new Quaternion());
    const hit = intersectYzPlane(ray, this.grab, frame, this.spec.orientation, new Vector3());
    if (!hit) return false;
    pose.position.copy(hit).sub(this.grab).add(this.positionAtDown);
    return true;
  }

  /** ROTATE_AXIS: the turn about the axis from the grabbed point to the pointer on the plane of the ring. */
  private rotate(ray: Ray, pose: PoseQ): boolean {
    const axis = new Vector3().copy(X).applyQuaternion(this.spec.orientation).applyQuaternion(this.frameAtDown);
    const center = closestPointOnLineToPoint(pose.position, axis, this.grab, new Vector3());
    const cursor = intersectYzPlane(ray, center, this.frameAtDown, this.spec.orientation, new Vector3());
    if (!cursor) return false;
    const grabRel = new Vector3().subVectors(this.grab, center);
    const toCursor = new Vector3().subVectors(cursor, center);
    toCursor.addScaledVector(axis, -toCursor.dot(axis));
    if (toCursor.lengthSq() <= EPSILON * EPSILON || grabRel.lengthSq() <= EPSILON * EPSILON) return false;
    const change = rotationTo(grabRel, toCursor, axis, new Quaternion());
    this.rotation = this.rotationAtDown + angleAbout(change, axis);
    pose.orientation.copy(change).multiply(this.orientationAtDown);
    return true;
  }

  /** MOVE_ROTATE: turns about the axis through the marker towards the pointer and moves along the radius. */
  private moveRotate(view: DragView, ray: Ray, pose: PoseQ): boolean {
    const frame = this.currentFrame(view, pose, new Quaternion());
    const center = new Vector3().copy(this.centerRelControl).applyQuaternion(frame).add(pose.position);
    const prev = new Vector3().copy(this.grabRelControl).applyQuaternion(frame).add(pose.position);
    const next = intersectYzPlane(ray, center, frame, this.spec.orientation, new Vector3());
    if (!next) return false;
    const prevRel = prev.sub(center);
    const nextRel = next.sub(center);
    if (nextRel.length() <= EPSILON) return false;
    const change = rotationTo(prevRel, nextRel, this.axis, new Quaternion());
    this.rotation += angleAbout(change, this.axis);
    pose.orientation.premultiply(change);
    pose.position.addScaledVector(nextRel, 1 - prevRel.length() / nextRel.length());
    return true;
  }

  /** MOVE_3D: the point of the plane facing the camera through the grabbed point under the pointer. */
  private moveViewPlane(view: DragView, ray: Ray, pose: PoseQ): boolean {
    const p = this.viewPlanePoint(view, ray);
    if (!p) return false;
    pose.position.copy(p).sub(this.grab).add(this.positionAtDown);
    return true;
  }

  /** Shift with MOVE_3D: along the view ray, by the pixels moved (the larger of the two directions). */
  private moveZRelative(dx: number, dy: number, pose: PoseQ): boolean {
    let d = dy;
    if (Math.abs(dx) > Math.abs(dy)) d = -dx;
    if (d === 0) return false;
    const ray = this.ray;
    pose.position.addScaledVector(ray.direction.lengthSq() > 0 ? ray.direction : X, -d * this.zScale);
    this.positionAtDown.copy(pose.position);
    this.grab.addScaledVector(ray.direction.lengthSq() > 0 ? ray.direction : X, -d * this.zScale);
    return true;
  }

  /** ROTATE_3D: horizontal motion turns about the camera's up axis, vertical motion about its right axis. */
  private rotateXYRelative(view: DragView, dx: number, dy: number, pose: PoseQ): boolean {
    if (dx === 0 && dy === 0) return false;
    const up = new Quaternion().setFromAxisAngle(view.up, dx * MOUSE_ROTATE);
    const right = new Quaternion().setFromAxisAngle(view.right, dy * MOUSE_ROTATE);
    pose.orientation.premultiply(right).premultiply(up);
    return true;
  }

  /** Shift with ROTATE_3D: turns about the view direction by the pixels moved (the larger of the two directions). */
  private rotateZRelative(view: DragView, dx: number, dy: number, pose: PoseQ): boolean {
    let d = dx;
    if (Math.abs(dy) > Math.abs(dx)) d = dy;
    if (d === 0) return false;
    pose.orientation.premultiply(new Quaternion().setFromAxisAngle(view.direction, d * MOUSE_ROTATE));
    return true;
  }
}
