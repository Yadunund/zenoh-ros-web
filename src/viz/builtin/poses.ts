// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Displays of poses: Pose, PoseArray, PoseWithCovariance and Odometry. Each draws instanced arrows
// or axes (pose-glyphs.ts); the covariance displays add an ellipsoid at the current pose.

import { DoubleSide, Group, Matrix4, Mesh, Vector3, type Intersection } from "three";
import type { StandardMessages } from "../../ros/index.js";
import type { PickDetails, PickPose } from "../pick.js";
import type { Converter } from "../registry.js";
import { eigenSymmetric3 } from "./covariance.js";
import { unitGeometry } from "./instances.js";
import { PoseGlyphs, type GlyphOptions } from "./pose-glyphs.js";
import { createShadedMaterial, setShadedStyle } from "./shaded-material.js";

type Pose = StandardMessages["geometry_msgs/msg/Pose"];
type PoseStamped = StandardMessages["geometry_msgs/msg/PoseStamped"];
type PoseArray = StandardMessages["geometry_msgs/msg/PoseArray"];
type PoseWithCovarianceStamped = StandardMessages["geometry_msgs/msg/PoseWithCovarianceStamped"];
type Odometry = StandardMessages["nav_msgs/msg/Odometry"];

/** Options of the `pose` and `pose-array` displays, and the base of the others'. */
export interface PoseShapeOptions {
  /** `arrow` (along x) or `axes`. */
  shape?: "arrow" | "axes";
  /** Arrow colour as 0xRRGGBB. */
  color?: number;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
  /** Length of an arrow, or of each axis, in metres; the thickness follows from it. */
  length?: number;
}

/** The covariance ellipsoid of the `pose-covariance` and `odometry` displays. */
export interface CovarianceOptions {
  /** Draw the position covariance as an ellipsoid. Default true. */
  covariance?: boolean;
  /** Semi-axes of the ellipsoid in standard deviations. Default 1. */
  covarianceScale?: number;
  /** Ellipsoid colour as 0xRRGGBB. Default 0xcc33cc. */
  covarianceColor?: number;
  /** Ellipsoid opacity from 0 to 1. Default 0.4. */
  covarianceAlpha?: number;
}

/** Options of the `odometry` display. */
export interface OdometryOptions extends PoseShapeOptions, CovarianceOptions {
  /** How many poses stay on screen. Default 100. */
  keep?: number;
  /** A pose closer than this in position (metres) and angle (radians) to the last one kept is not added; ignored with `keep` of 1. */
  positionTolerance?: number;
  /** Angle in radians below which a pose is not added; default 0.1. The position tolerance defaults to 0.1 metres. */
  angleTolerance?: number;
}

function glyphOptions(o: PoseShapeOptions, length: number): GlyphOptions {
  const l = o.length ?? length;
  return {
    shape: o.shape ?? "arrow",
    color: o.color ?? 0xff1900,
    alpha: o.alpha ?? 1,
    shaftLength: l * 0.77,
    headLength: l * 0.23,
    shaftDiameter: l * 0.1,
    headDiameter: l * 0.2,
    axesLength: l,
    axesDiameter: l * 0.1,
  };
}

interface GlyphState {
  glyphs: PoseGlyphs;
  options: PoseShapeOptions;
  last: unknown;
}

const glyphStates = new WeakMap<Group, GlyphState>();

function createGlyphRoot(options: PoseShapeOptions, length: number): Group {
  const glyphs = new PoseGlyphs(glyphOptions(options, length));
  const root = new Group();
  root.add(glyphs.root);
  glyphStates.set(root, { glyphs, options: { ...options }, last: null });
  return root;
}

function disposeGlyphRoot(root: Group): void {
  const s = glyphStates.get(root);
  if (s) {
    s.glyphs.dispose();
    s.last = null;
  }
  glyphStates.delete(root);
}

function toPose(p: Pose): PickPose {
  return { position: { x: p.position.x, y: p.position.y, z: p.position.z }, orientation: { x: p.orientation.x, y: p.orientation.y, z: p.orientation.z, w: p.orientation.w } };
}

/** The index of the glyph pose that `hit` belongs to; `ellipsoid` when it is the covariance ellipsoid; -1 for anything else. */
function hitIndex(root: Group, hit: Intersection, ellipsoid: Mesh | null): number {
  const s = glyphStates.get(root);
  if (!s) return -1;
  if (ellipsoid && hit.object === ellipsoid) return ELLIPSOID;
  return hit.instanceId === undefined ? -1 : s.glyphs.poseIndex(hit.object, hit.instanceId);
}

const ELLIPSOID = -2;

/** RViz's Pose: one arrow or set of axes at `geometry_msgs/PoseStamped`. */
export const poseConverter: Converter<PoseStamped, Group, PoseShapeOptions> = {
  messageType: "geometry_msgs/msg/PoseStamped",
  create: (options) => createGlyphRoot(options, 1),
  update(root, msg) {
    const s = glyphStates.get(root) as GlyphState;
    s.last = msg;
    const p = msg.pose;
    s.glyphs.ensure(1);
    s.glyphs.set(0, p.position.x, p.position.y, p.position.z, p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w);
    s.glyphs.commit(1);
  },
  describePick(root, hit): PickDetails | null {
    const s = glyphStates.get(root);
    const m = s?.last as PoseStamped | null | undefined;
    return m && hitIndex(root, hit, null) === 0 ? { kind: "pose", index: 0, pose: toPose(m.pose) } : null;
  },
  setOptions(root, options) {
    const s = glyphStates.get(root) as GlyphState;
    s.options = { ...options };
    s.glyphs.setOptions(glyphOptions(options, 1));
    if (s.last) poseConverter.update(root, s.last as PoseStamped, undefined as never);
  },
  dispose: disposeGlyphRoot,
};

/** RViz's PoseArray: an arrow or axes at every pose of a `geometry_msgs/PoseArray`, in one instanced draw. */
export const poseArrayConverter: Converter<PoseArray, Group, PoseShapeOptions> = {
  messageType: "geometry_msgs/msg/PoseArray",
  create: (options) => createGlyphRoot(options, 0.3),
  update(root, msg) {
    const s = glyphStates.get(root) as GlyphState;
    s.last = msg;
    const poses = msg.poses;
    s.glyphs.ensure(poses.length);
    for (let i = 0; i < poses.length; i++) {
      const p = poses[i] as Pose;
      s.glyphs.set(i, p.position.x, p.position.y, p.position.z, p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w);
    }
    s.glyphs.commit(poses.length);
  },
  describePick(root, hit): PickDetails | null {
    const m = glyphStates.get(root)?.last as PoseArray | null | undefined;
    const i = hitIndex(root, hit, null);
    const pose = m && i >= 0 ? m.poses[i] : undefined;
    return pose ? { kind: "pose", index: i, pose: toPose(pose) } : null;
  },
  setOptions(root, options) {
    const s = glyphStates.get(root) as GlyphState;
    s.options = { ...options };
    s.glyphs.setOptions(glyphOptions(options, 0.3));
    if (s.last) poseArrayConverter.update(root, s.last as PoseArray, undefined as never);
  },
  dispose: disposeGlyphRoot,
};

// ---- covariance ---------------------------------------------------------------------------------

const matrix = new Float64Array(9);
const values = new Float64Array(3);
const vectors = new Float64Array(9);
const basis = new Matrix4();
const ex = new Vector3();
const ey = new Vector3();
const ez = new Vector3();

/** The smallest semi-axis of a covariance ellipsoid, so that a zero variance stays visible as a disc or a point. */
const MIN_AXIS = 1e-3;

/**
 * Sets `mesh` (a unit sphere) to the ellipsoid of the position block of a 6x6 row-major pose
 * covariance, centred at `p`, with semi-axes of `scale` standard deviations.
 */
export function setCovarianceEllipsoid(mesh: Mesh, p: { x: number; y: number; z: number }, covariance: ArrayLike<number>, scale: number): void {
  matrix[0] = covariance[0] as number;
  matrix[1] = matrix[3] = ((covariance[1] as number) + (covariance[6] as number)) / 2;
  matrix[2] = matrix[6] = ((covariance[2] as number) + (covariance[12] as number)) / 2;
  matrix[4] = covariance[7] as number;
  matrix[5] = matrix[7] = ((covariance[8] as number) + (covariance[13] as number)) / 2;
  matrix[8] = covariance[14] as number;
  eigenSymmetric3(matrix, values, vectors);
  const axis = (k: number): number => Math.max(MIN_AXIS, 2 * scale * Math.sqrt(Math.max(0, values[k] as number)));
  ex.set(vectors[0] as number, vectors[3] as number, vectors[6] as number).multiplyScalar(axis(0));
  ey.set(vectors[1] as number, vectors[4] as number, vectors[7] as number).multiplyScalar(axis(1));
  ez.set(vectors[2] as number, vectors[5] as number, vectors[8] as number).multiplyScalar(axis(2));
  basis.makeBasis(ex, ey, ez).setPosition(p.x, p.y, p.z);
  mesh.matrix.copy(basis);
  mesh.matrixWorldNeedsUpdate = true;
}

function createEllipsoid(options: CovarianceOptions): Mesh {
  const material = createShadedMaterial({ color: options.covarianceColor ?? 0xcc33cc, alpha: options.covarianceAlpha ?? 0.4, doubleSided: true });
  material.side = DoubleSide;
  const mesh = new Mesh(unitGeometry("sphere"), material);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

function styleEllipsoid(mesh: Mesh, options: CovarianceOptions): void {
  setShadedStyle(mesh.material as never, { color: options.covarianceColor ?? 0xcc33cc, alpha: options.covarianceAlpha ?? 0.4 });
}

interface CovState extends GlyphState {
  ellipsoid: Mesh;
  covOptions: CovarianceOptions;
}

const covStates = new WeakMap<Group, CovState>();

/** RViz's PoseWithCovariance: the pose as an arrow or axes and the position covariance as an ellipsoid. */
export const poseWithCovarianceConverter: Converter<PoseWithCovarianceStamped, Group, PoseShapeOptions & CovarianceOptions> = {
  messageType: "geometry_msgs/msg/PoseWithCovarianceStamped",
  create(options) {
    const root = createGlyphRoot(options, 1);
    const ellipsoid = createEllipsoid(options);
    root.add(ellipsoid);
    covStates.set(root, { ...(glyphStates.get(root) as GlyphState), ellipsoid, covOptions: { ...options } });
    return root;
  },
  update(root, msg) {
    const s = covStates.get(root) as CovState;
    const g = glyphStates.get(root) as GlyphState;
    g.last = msg;
    const p = msg.pose.pose;
    s.glyphs.ensure(1);
    s.glyphs.set(0, p.position.x, p.position.y, p.position.z, p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w);
    s.glyphs.commit(1);
    showCovariance(s, p.position, msg.pose.covariance);
  },
  describePick(root, hit): PickDetails | null {
    const s = covStates.get(root);
    const m = glyphStates.get(root)?.last as PoseWithCovarianceStamped | null | undefined;
    return m && s && hitIndex(root, hit, s.ellipsoid) !== -1 ? { kind: "pose", index: 0, pose: toPose(m.pose.pose) } : null;
  },
  setOptions(root, options) {
    const s = covStates.get(root) as CovState;
    const g = glyphStates.get(root) as GlyphState;
    s.covOptions = { ...options };
    g.options = { ...options };
    s.glyphs.setOptions(glyphOptions(options, 1));
    styleEllipsoid(s.ellipsoid, options);
    if (g.last) poseWithCovarianceConverter.update(root, g.last as PoseWithCovarianceStamped, undefined as never);
  },
  dispose(root) {
    const s = covStates.get(root);
    if (s) {
      s.ellipsoid.geometry.dispose();
      (s.ellipsoid.material as { dispose(): void }).dispose();
    }
    covStates.delete(root);
    disposeGlyphRoot(root);
  },
};

function showCovariance(s: CovState, position: { x: number; y: number; z: number }, covariance: ArrayLike<number>): void {
  const on = s.covOptions.covariance !== false;
  s.ellipsoid.visible = on;
  if (on) setCovarianceEllipsoid(s.ellipsoid, position, covariance, s.covOptions.covarianceScale ?? 1);
}

// ---- odometry -----------------------------------------------------------------------------------

interface OdomState extends CovState {
  /** Ring of kept poses, seven numbers each (position, quaternion). */
  ring: Float64Array;
  head: number;
  size: number;
  frame: string | null;
  odom: OdometryOptions;
}

const odomStates = new WeakMap<Group, OdomState>();

function keepOf(o: OdometryOptions): number {
  return Math.max(1, Math.floor(o.keep ?? 100));
}

function redrawOdometry(s: OdomState): void {
  const keep = s.ring.length / 7;
  s.glyphs.ensure(s.size);
  for (let i = 0; i < s.size; i++) {
    const at = ((s.head - s.size + i + keep * 2) % keep) * 7;
    const r = s.ring;
    s.glyphs.set(i, r[at] as number, r[at + 1] as number, r[at + 2] as number, r[at + 3] as number, r[at + 4] as number, r[at + 5] as number, r[at + 6] as number);
  }
  s.glyphs.commit(s.size);
}

/**
 * RViz's Odometry: arrows or axes at the last `keep` poses, and the covariance of the latest as an
 * ellipsoid. The history is a ring of numbers, so a message allocates nothing.
 */
export const odometryConverter: Converter<Odometry, Group, OdometryOptions> = {
  messageType: "nav_msgs/msg/Odometry",
  create(options) {
    const root = createGlyphRoot(options, 0.3);
    const ellipsoid = createEllipsoid(options);
    root.add(ellipsoid);
    const state: OdomState = { ...(glyphStates.get(root) as GlyphState), ellipsoid, covOptions: { ...options }, ring: new Float64Array(keepOf(options) * 7), head: 0, size: 0, frame: null, odom: { ...options } };
    covStates.set(root, state);
    odomStates.set(root, state);
    return root;
  },
  // A history of more than one pose is built from every message.
  everyMessage: (root) => (odomStates.get(root)?.ring.length ?? 7) > 7,
  update(root, msg) {
    const s = odomStates.get(root) as OdomState;
    (glyphStates.get(root) as GlyphState).last = msg;
    const keep = s.ring.length / 7;
    if (s.frame !== msg.header.frame_id) {
      s.frame = msg.header.frame_id;
      s.size = 0;
    }
    const p = msg.pose.pose;
    const r = s.ring;
    const last = ((s.head - 1 + keep) % keep) * 7;
    let add = true;
    if (s.size > 0 && keep > 1) {
      const dx = p.position.x - (r[last] as number);
      const dy = p.position.y - (r[last + 1] as number);
      const dz = p.position.z - (r[last + 2] as number);
      const dot = Math.abs((r[last + 3] as number) * p.orientation.x + (r[last + 4] as number) * p.orientation.y + (r[last + 5] as number) * p.orientation.z + (r[last + 6] as number) * p.orientation.w);
      const angle = 2 * Math.acos(Math.min(1, dot));
      add = Math.hypot(dx, dy, dz) >= (s.odom.positionTolerance ?? 0.1) || angle >= (s.odom.angleTolerance ?? 0.1);
    }
    if (keep === 1) {
      s.head = 0;
      s.size = 0;
    }
    if (add || keep === 1) {
      const o = s.head * 7;
      r[o] = p.position.x;
      r[o + 1] = p.position.y;
      r[o + 2] = p.position.z;
      r[o + 3] = p.orientation.x;
      r[o + 4] = p.orientation.y;
      r[o + 5] = p.orientation.z;
      r[o + 6] = p.orientation.w;
      s.head = (s.head + 1) % keep;
      s.size = Math.min(keep, s.size + 1);
      redrawOdometry(s);
    }
    showCovariance(s, p.position, msg.pose.covariance);
  },
  describePick(root, hit): PickDetails | null {
    const s = odomStates.get(root);
    if (!s || s.size === 0) return null;
    const i = hitIndex(root, hit, s.ellipsoid);
    const index = i === ELLIPSOID ? s.size - 1 : i;
    if (index < 0 || index >= s.size) return null;
    const keep = s.ring.length / 7;
    const at = ((s.head - s.size + index + keep * 2) % keep) * 7;
    const r = s.ring;
    return {
      kind: "pose",
      index,
      pose: { position: { x: r[at] as number, y: r[at + 1] as number, z: r[at + 2] as number }, orientation: { x: r[at + 3] as number, y: r[at + 4] as number, z: r[at + 5] as number, w: r[at + 6] as number } },
    };
  },
  setOptions(root, options) {
    const s = odomStates.get(root) as OdomState;
    const g = glyphStates.get(root) as GlyphState;
    s.odom = { ...options };
    s.covOptions = { ...options };
    g.options = { ...options };
    s.glyphs.setOptions(glyphOptions(options, 0.3));
    styleEllipsoid(s.ellipsoid, options);
    const keep = keepOf(options);
    if (keep !== s.ring.length / 7) {
      const old = s.ring;
      const oldKeep = old.length / 7;
      const ring = new Float64Array(keep * 7);
      const n = Math.min(s.size, keep);
      for (let i = 0; i < n; i++) {
        const from = ((s.head - n + i + oldKeep * 2) % oldKeep) * 7;
        ring.set(old.subarray(from, from + 7), i * 7);
      }
      s.ring = ring;
      s.size = n;
      s.head = n % keep;
    }
    if (g.last) odometryConverter.update(root, g.last as Odometry, undefined as never);
  },
  dispose(root) {
    odomStates.delete(root);
    poseWithCovarianceConverter.dispose?.(root);
  },
};
