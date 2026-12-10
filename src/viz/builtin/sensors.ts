// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Displays of single stamped values: PointStamped (a sphere), Range (a cone), Wrench, Twist and
// Accel (arrows of their vectors), Imu (orientation axes and the acceleration arrow) and GridCells
// (flat cells). Each converter keeps its objects and updates them in place per message.

import { ConeGeometry, DoubleSide, Group, Matrix4, Mesh, type BufferGeometry } from "three";
import type { StandardMessages } from "../../ros/index.js";
import { QoS } from "../../ros/index.js";
import type { Converter } from "../registry.js";
import { InstancedShape, unitGeometry } from "./instances.js";
import { PoseGlyphs } from "./pose-glyphs.js";
import { createShadedMaterial, setShadedStyle } from "./shaded-material.js";
import { VectorArrows } from "./vector-arrows.js";

type PointStamped = StandardMessages["geometry_msgs/msg/PointStamped"];
type Range = StandardMessages["sensor_msgs/msg/Range"];
type WrenchStamped = StandardMessages["geometry_msgs/msg/WrenchStamped"];
type TwistStamped = StandardMessages["geometry_msgs/msg/TwistStamped"];
type AccelStamped = StandardMessages["geometry_msgs/msg/AccelStamped"];
type Imu = StandardMessages["sensor_msgs/msg/Imu"];
type GridCells = StandardMessages["nav_msgs/msg/GridCells"];

/** Options of the `point-stamped` display. */
export interface PointOptions {
  /** Radius of the sphere in metres. Default 0.1. */
  radius?: number;
  /** Sphere colour as 0xRRGGBB. Default 0xcc33cc. */
  color?: number;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
}

/** Options of the `range` display. */
export interface RangeOptions {
  /** Cone colour as 0xRRGGBB. Default 0x66ccff. */
  color?: number;
  /** Opacity from 0 to 1. Default 0.5. */
  alpha?: number;
}

/** Options of the `wrench`, `twist` and `accel` displays. */
export interface VectorOptions {
  /** Metres of arrow per unit of the linear part (force, velocity, acceleration). */
  linearScale?: number;
  /** Metres of arrow per unit of the angular part (torque, angular velocity). */
  angularScale?: number;
  /** Shaft thickness in metres. Default 0.02. */
  width?: number;
  /** Colour of the linear arrow as 0xRRGGBB; the default depends on the display. */
  linearColor?: number;
  /** Colour of the angular arrow as 0xRRGGBB; the default depends on the display. */
  angularColor?: number;
  /** Opacity of both arrows from 0 to 1. Default 1. */
  alpha?: number;
}

/** Options of the `imu` display. */
export interface ImuOptions {
  /** Metres of arrow per m/s^2 of linear acceleration. Default 0.1. */
  accelerationScale?: number;
  /** Length of the orientation axes in metres. Default 0.3. */
  axesLength?: number;
  /** Colour of the acceleration arrow as 0xRRGGBB. Default 0xe6a019. */
  accelerationColor?: number;
  /** Shaft thickness of the acceleration arrow in metres. Default 0.02. */
  width?: number;
  /** Opacity of the axes and the arrow from 0 to 1. Default 1. */
  alpha?: number;
}

/** Options of the `grid-cells` display. */
export interface GridCellsOptions {
  /** Cell colour as 0xRRGGBB. Default 0x19cc19. */
  color?: number;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
  /** Thickness of a cell in metres. Default 0.02. */
  thickness?: number;
}

// PointStamped ---------------------------------------------------------------------------------

interface PointState {
  mesh: Mesh;
  material: ReturnType<typeof createShadedMaterial>;
  options: PointOptions;
}

const pointStates = new WeakMap<Group, PointState>();

/** RViz's Point: a sphere at `geometry_msgs/PointStamped`. */
export const pointStampedConverter: Converter<PointStamped, Group, PointOptions> = {
  messageType: "geometry_msgs/msg/PointStamped",
  create(options) {
    const material = createShadedMaterial({ color: options.color ?? 0xcc33cc, alpha: options.alpha ?? 1 });
    const mesh = new Mesh(unitGeometry("sphere"), material);
    mesh.visible = false;
    mesh.scale.setScalar(2 * (options.radius ?? 0.1));
    const root = new Group();
    root.add(mesh);
    pointStates.set(root, { mesh, material, options: { ...options } });
    return root;
  },
  update(root, msg) {
    const s = pointStates.get(root) as PointState;
    s.mesh.position.set(msg.point.x, msg.point.y, msg.point.z);
    s.mesh.visible = true;
  },
  setOptions(root, options) {
    const s = pointStates.get(root) as PointState;
    s.options = { ...s.options, ...options };
    s.mesh.scale.setScalar(2 * (s.options.radius ?? 0.1));
    setShadedStyle(s.material, { color: s.options.color ?? 0xcc33cc, alpha: s.options.alpha ?? 1 });
  },
  dispose(root) {
    pointStates.delete(root);
  },
};

// Range ----------------------------------------------------------------------------------------

/** A cone with its apex at the origin, opening towards +x to x = 1, with a base radius of 1. */
function unitCone(): BufferGeometry {
  return new ConeGeometry(1, 1, 32, 1, false).translate(0, -0.5, 0).rotateZ(Math.PI / 2);
}

interface RangeState {
  mesh: Mesh;
  material: ReturnType<typeof createShadedMaterial>;
}

const rangeStates = new WeakMap<Group, RangeState>();

/**
 * RViz's Range: the sensor's field of view as a cone along +x of the sensor frame, as long as the
 * measured range and as wide as its field of view. A reading outside [min_range, max_range] (no
 * obstacle, or too close) hides the cone.
 */
export const rangeConverter: Converter<Range, Group, RangeOptions> = {
  messageType: "sensor_msgs/msg/Range",
  qos: QoS.sensorData,
  create(options) {
    const material = createShadedMaterial({ color: options.color ?? 0x66ccff, alpha: options.alpha ?? 0.5, doubleSided: true });
    material.side = DoubleSide;
    const mesh = new Mesh(unitCone(), material);
    mesh.visible = false;
    const root = new Group();
    root.add(mesh);
    rangeStates.set(root, { mesh, material });
    return root;
  },
  update(root, msg) {
    const s = rangeStates.get(root) as RangeState;
    const r = msg.range;
    const valid = Number.isFinite(r) && r >= msg.min_range && r <= msg.max_range && r > 0;
    s.mesh.visible = valid;
    if (valid) {
      const radius = r * Math.tan(Math.min(msg.field_of_view, Math.PI * 0.95) / 2);
      s.mesh.scale.set(r, radius, radius);
    }
  },
  setOptions(root, options) {
    const s = rangeStates.get(root) as RangeState;
    setShadedStyle(s.material, { color: options.color ?? 0x66ccff, alpha: options.alpha ?? 0.5 });
  },
  dispose(root) {
    rangeStates.delete(root);
  },
};

// Wrench, Twist, Accel -------------------------------------------------------------------------

interface ArrowsState {
  arrows: VectorArrows;
  options: VectorOptions;
  last: unknown;
}

const arrowStates = new WeakMap<Group, ArrowsState>();

function arrowConverter<M extends { header: unknown }>(
  messageType: string,
  defaults: { linearScale: number; angularScale: number; linearColor: number; angularColor: number },
  parts: (m: M) => [number, number, number, number, number, number],
): Converter<M, Group, VectorOptions> {
  const draw = (s: ArrowsState, m: M): void => {
    const o = s.options;
    const p = parts(m);
    const w = o.width ?? 0.02;
    const ls = o.linearScale ?? defaults.linearScale;
    const as = o.angularScale ?? defaults.angularScale;
    s.arrows.ensure(2);
    s.arrows.set(0, 0, 0, 0, p[0] * ls, p[1] * ls, p[2] * ls, w, o.linearColor ?? defaults.linearColor);
    s.arrows.set(1, 0, 0, 0, p[3] * as, p[4] * as, p[5] * as, w, o.angularColor ?? defaults.angularColor);
    s.arrows.commit(2);
    s.last = m;
  };
  return {
    messageType,
    create(options) {
      const arrows = new VectorArrows();
      arrows.setAlpha(options.alpha ?? 1);
      const root = new Group();
      root.add(arrows.root);
      arrowStates.set(root, { arrows, options: { ...options }, last: null });
      return root;
    },
    update(root, msg) {
      draw(arrowStates.get(root) as ArrowsState, msg);
    },
    setOptions(root, options) {
      const s = arrowStates.get(root) as ArrowsState;
      s.options = { ...s.options, ...options };
      s.arrows.setAlpha(s.options.alpha ?? 1);
      if (s.last) draw(s, s.last as M);
    },
    dispose(root) {
      arrowStates.get(root)?.arrows.dispose();
      arrowStates.delete(root);
    },
  };
}

/** RViz's Wrench: the force as one arrow and the torque as another, in the frame of the message. */
export const wrenchConverter = arrowConverter<WrenchStamped>("geometry_msgs/msg/WrenchStamped", { linearScale: 0.05, angularScale: 0.05, linearColor: 0xcc3333, angularColor: 0x3366cc }, (m) => [m.wrench.force.x, m.wrench.force.y, m.wrench.force.z, m.wrench.torque.x, m.wrench.torque.y, m.wrench.torque.z]);

/** A twist: the linear velocity as one arrow and the angular velocity as another. */
export const twistConverter = arrowConverter<TwistStamped>("geometry_msgs/msg/TwistStamped", { linearScale: 1, angularScale: 0.5, linearColor: 0x33cc66, angularColor: 0x3399cc }, (m) => [m.twist.linear.x, m.twist.linear.y, m.twist.linear.z, m.twist.angular.x, m.twist.angular.y, m.twist.angular.z]);

/** An acceleration: the linear acceleration as one arrow and the angular acceleration as another. */
export const accelConverter = arrowConverter<AccelStamped>("geometry_msgs/msg/AccelStamped", { linearScale: 0.2, angularScale: 0.1, linearColor: 0xe6a019, angularColor: 0xb04fd0 }, (m) => [m.accel.linear.x, m.accel.linear.y, m.accel.linear.z, m.accel.angular.x, m.accel.angular.y, m.accel.angular.z]);

// Imu ------------------------------------------------------------------------------------------

interface ImuState {
  arrows: VectorArrows;
  axes: PoseGlyphs;
  options: ImuOptions;
  last: Imu | null;
}

const imuStates = new WeakMap<Group, ImuState>();

function drawImu(s: ImuState, m: Imu): void {
  const o = s.options;
  const q = m.orientation;
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  if (n > 1e-6) s.axes.set(0, 0, 0, 0, q.x / n, q.y / n, q.z / n, q.w / n);
  else s.axes.set(0, 0, 0, 0, 0, 0, 0, 1);
  s.axes.commit(1);
  const k = o.accelerationScale ?? 0.1;
  const a = m.linear_acceleration;
  s.arrows.ensure(1);
  s.arrows.set(0, 0, 0, 0, a.x * k, a.y * k, a.z * k, o.width ?? 0.02, o.accelerationColor ?? 0xe6a019);
  s.arrows.commit(1);
  s.last = m;
}

/**
 * RViz's Imu: the orientation as a set of axes and the linear acceleration as an arrow, at the
 * origin of the sensor's frame. A zero orientation (a sensor without one) is drawn as no rotation.
 */
export const imuConverter: Converter<Imu, Group, ImuOptions> = {
  messageType: "sensor_msgs/msg/Imu",
  qos: QoS.sensorData,
  create(options) {
    const len = options.axesLength ?? 0.3;
    const axes = new PoseGlyphs({ shape: "axes", axesLength: len, axesDiameter: len * 0.08, alpha: options.alpha ?? 1 });
    axes.ensure(1);
    const arrows = new VectorArrows();
    arrows.setAlpha(options.alpha ?? 1);
    const root = new Group();
    root.add(axes.root, arrows.root);
    imuStates.set(root, { arrows, axes, options: { ...options }, last: null });
    return root;
  },
  update(root, msg) {
    drawImu(imuStates.get(root) as ImuState, msg);
  },
  setOptions(root, options) {
    const s = imuStates.get(root) as ImuState;
    s.options = { ...s.options, ...options };
    const len = s.options.axesLength ?? 0.3;
    s.axes.setOptions({ axesLength: len, axesDiameter: len * 0.08, alpha: s.options.alpha ?? 1 });
    s.arrows.setAlpha(s.options.alpha ?? 1);
    if (s.last) drawImu(s, s.last);
  },
  dispose(root) {
    const s = imuStates.get(root);
    s?.arrows.dispose();
    s?.axes.dispose();
    imuStates.delete(root);
  },
};

// GridCells ------------------------------------------------------------------------------------

interface CellsState {
  shape: InstancedShape;
  material: ReturnType<typeof createShadedMaterial>;
  options: GridCellsOptions;
  last: GridCells | null;
}

const cellStates = new WeakMap<Group, CellsState>();
const scratch = new Matrix4();

function drawCells(s: CellsState, m: GridCells): void {
  const cells = m.cells;
  s.shape.ensure(cells.length);
  const t = s.options.thickness ?? 0.02;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i] as { x: number; y: number; z: number };
    s.shape.setMatrixAt(i, scratch.set(m.cell_width, 0, 0, c.x, 0, m.cell_height, 0, c.y, 0, 0, t, c.z, 0, 0, 0, 1));
  }
  s.shape.commit(cells.length);
  s.last = m;
}

/** RViz's GridCells: a flat cell of `cell_width` by `cell_height` at each point of a `nav_msgs/GridCells`, in one instanced draw. */
export const gridCellsConverter: Converter<GridCells, Group, GridCellsOptions> = {
  messageType: "nav_msgs/msg/GridCells",
  create(options) {
    const material = createShadedMaterial({ color: options.color ?? 0x19cc19, alpha: options.alpha ?? 1, doubleSided: true });
    const root = new Group();
    const shape = new InstancedShape(unitGeometry("cube"), material, (previous, next) => {
      previous?.removeFromParent();
      root.add(next);
    });
    cellStates.set(root, { shape, material, options: { ...options }, last: null });
    return root;
  },
  update(root, msg) {
    drawCells(cellStates.get(root) as CellsState, msg);
  },
  setOptions(root, options) {
    const s = cellStates.get(root) as CellsState;
    s.options = { ...s.options, ...options };
    setShadedStyle(s.material, { color: s.options.color ?? 0x19cc19, alpha: s.options.alpha ?? 1 });
    if (s.last) drawCells(s, s.last);
  },
  dispose(root) {
    cellStates.get(root)?.shape.dispose();
    cellStates.delete(root);
  },
};
