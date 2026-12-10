// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BufferGeometry, Matrix4, Points, Vector3, type Ray, type ShaderMaterial } from "three";
import type { StandardMessages } from "../../ros/index.js";
import { QoS } from "../../ros/index.js";
import type { DisplayContext, FrameInfo } from "../display.js";
import { disposeMaterial, setAttribute } from "../gpu.js";
import { BoxTester, RayTester, type BoxQuery, type DisplayBoxPick, type DisplayPick } from "../pick.js";
import type { Converter, UpdateInfo } from "../registry.js";
import type { Colormap, OutOfRange } from "../colormap.js";
import { createTransform, LATEST, type Transform } from "../tf/index.js";
import { boxRing, DEFAULT_MAX_POINTS, identityPose, pickRing, PointRing, poseOf, RING_FLOATS, type RingSegment } from "./decay.js";
import { createPointsMaterial, setPointRange, setPointStyle, setScanGeometry, trackViewport, type PointStyle } from "./points-material.js";

type LaserScan = StandardMessages["sensor_msgs/msg/LaserScan"];

/** Options of the `laser-scan` display. */
export interface LaserScanOptions {
  /** `flat`, `intensity` (the scan's intensities through the colormap) or `range`. Default `flat`. */
  colorBy?: "flat" | "intensity" | "range";
  /** The colormap of `intensity` and `range` modes: a built-in name, `{ stops }` or `{ lut }`. Default `rainbow`. Changing it re-uploads no scan data. */
  colormap?: Colormap;
  /** A value outside the range of the colormap: `clamp` holds the end colours, `wrap` repeats the colormap. Default `clamp`. */
  outOfRange?: OutOfRange;
  /** Range of the colormap for `intensity`; each bound left out is taken from every message. */
  min?: number;
  /** The upper bound of the colormap range. */
  max?: number;
  /** Colour of `flat` mode as 0xRRGGBB. Default 0x00ff00. */
  color?: number;
  /** Point size: pixels, or metres with `sizeMetres`. Default 3 pixels. */
  size?: number;
  /** Read `size` as metres instead of pixels. Default false. */
  sizeMetres?: boolean;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
  /**
   * Seconds of history, as RViz's Decay Time: each scan stays for this long and the display draws all of them. 0 (default) draws only the latest scan, from the received ranges.
   * Each scan is kept as points in the scan's frame with the transform to the fixed frame at its own stamp, which the GPU applies when drawing, so the scans of a moving robot stay where they were measured. A scan is dropped when its stamp is
   * more than `decay` older than the newest stamp, or, for a zero stamp, older than the wall clock at its arrival. Changeable at runtime; `colorBy` applies to the scans kept from then on, so changing it clears the kept scans.
   */
  decay?: number;
  /** With `decay` above 0: the most points (beams) kept; the oldest scans are dropped to stay within it. Default 1000000. The buffers for this many points are allocated when the first scan is kept: 18 bytes of CPU memory and 18 bytes of GPU memory per point. */
  maxPoints?: number;
}

interface State {
  material: ShaderMaterial;
  geometry: BufferGeometry;
  points: Points;
  options: LaserScanOptions;
  last: LaserScan | null;
  lastInfo: UpdateInfo | undefined;
  /** The points material of the kept scans, which are drawn as positions in their scan's frame rather than as ranges. */
  ringMaterial: ShaderMaterial | null;
  ring: PointRing | null;
  context: DisplayContext | null;
  fixed: string;
  timer: ReturnType<typeof setTimeout> | null;
  untransformed: number;
  scratchTransform: Transform;
  /** What the kept scans' colour value is, and the span of ranges of the last scan. */
  rangeMode: "intensity" | "range" | "flat";
  rangeSpan: [number, number];
  /** The cosine and sine of every beam angle of the last scan geometry (`trigKey`), interleaved. */
  trig: Float64Array;
  trigKey: [number, number, number];
}

const states = new WeakMap<Points, State>();

function applyOptions(state: State): void {
  const o = state.options;
  const style: PointStyle = { size: o.size ?? 3, sizeMetres: o.sizeMetres ?? false, color: o.color ?? 0x00ff00, colormap: o.colormap ?? "rainbow", outOfRange: o.outOfRange ?? "clamp", alpha: o.alpha ?? 1 };
  setPointStyle(state.material, style);
  if (state.ringMaterial) setPointStyle(state.ringMaterial, style);
}

function decaying(state: State): boolean {
  return (state.options.decay ?? 0) > 0;
}

function wallS(): number {
  return Date.now() / 1000;
}

/** The value drawn through the colormap: the intensity, the range, or none. */
function valueMode(o: LaserScanOptions, msg: LaserScan): "intensity" | "range" | "flat" {
  if (o.colorBy === "intensity" && msg.intensities.length === msg.ranges.length && msg.ranges.length > 0) return "intensity";
  return o.colorBy === "range" ? "range" : "flat";
}

/** The cosine and sine of each beam angle of `msg`, interleaved, cached while the scan geometry is unchanged. */
function trigOf(state: State, msg: LaserScan): Float64Array {
  const n = msg.ranges.length;
  const key = state.trigKey;
  if (key[0] !== msg.angle_min || key[1] !== msg.angle_increment || key[2] !== n) {
    const trig = state.trig.length >= 2 * n ? state.trig : new Float64Array(2 * n);
    for (let i = 0; i < n; i++) {
      const angle = msg.angle_min + i * msg.angle_increment;
      trig[2 * i] = Math.cos(angle);
      trig[2 * i + 1] = Math.sin(angle);
    }
    state.trig = trig;
    state.trigKey = [msg.angle_min, msg.angle_increment, n];
  }
  return state.trig;
}

/** Turns a scan into points in the scan's frame and keeps them in the ring with the transform to the fixed frame at the scan's own stamp. */
function ingest(state: State, msg: LaserScan, context: DisplayContext, info: UpdateInfo | undefined): void {
  const o = state.options;
  const frame = info?.frameId ?? msg.header.frame_id;
  const stampS = info?.stampS ?? msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9;
  const fixed = context.fixedFrame;
  const t = state.scratchTransform;
  const identity = frame === "" || frame === fixed;
  if (!identity && !(context.tf.tryLookup(fixed, frame, stampS, t) || context.tf.tryLookup(fixed, frame, LATEST, t))) {
    state.untransformed++;
    return;
  }
  state.fixed = fixed;
  state.context = context;
  let ring = state.ring;
  if (!ring) {
    state.ringMaterial = createPointsMaterial("segments");
    applyOptions(state);
    ring = new PointRing(state.ringMaterial, o.maxPoints ?? DEFAULT_MAX_POINTS);
    state.ring = ring;
    state.points.add(ring.object);
    trackViewport(ring.object, state.ringMaterial);
  }
  const mode = valueMode(o, msg);
  const slot = ring.reserve(msg.ranges.length);
  const out = slot.array;
  const trig = trigOf(state, msg);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0, k = slot.offset; i < slot.count; i++, k += RING_FLOATS) {
    const r = msg.ranges[i] as number;
    const value = mode === "intensity" ? (msg.intensities[i] as number) : mode === "range" ? r : 0;
    out[k + 3] = value;
    if (!(r >= msg.range_min && r <= msg.range_max)) {
      out[k] = out[k + 1] = out[k + 2] = Number.NaN;
      continue;
    }
    out[k] = r * (trig[2 * i] as number);
    out[k + 1] = r * (trig[2 * i + 1] as number);
    out[k + 2] = 0;
    if (value - value === 0) {
      if (value < lo) lo = value;
      if (value > hi) hi = value;
    }
  }
  const hasStamp = stampS > 0;
  const pose = identity ? identityPose() : poseOf(t.translation, t.rotation);
  ring.commit({ count: slot.count, timeS: hasStamp ? stampS : wallS(), stamped: hasStamp, frame, pose, lo, hi, params: [msg.angle_min, msg.angle_increment, mode === "intensity" ? 1 : 0] });
  state.rangeMode = mode;
  state.rangeSpan = [msg.range_min, msg.range_max];
  setPointStyle(state.ringMaterial as ShaderMaterial, { mode: mode === "flat" ? "flat" : "scalar" });
  settle(state);
}

/** Expires what has run out, sets the colormap range over what is kept and schedules the next wall-clock expiry. */
function settle(state: State): void {
  const ring = state.ring;
  if (!ring || !state.ringMaterial) return;
  const decay = state.options.decay ?? 0;
  ring.expire(wallS(), decay);
  const o = state.options;
  if (state.rangeMode === "intensity") {
    const r = ring.range() ?? [0, 1];
    setPointRange(state.ringMaterial, o.min ?? r[0], o.max ?? r[1]);
  } else if (state.rangeMode === "range") setPointRange(state.ringMaterial, o.min ?? state.rangeSpan[0], o.max ?? state.rangeSpan[1]);
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  const next = ring.nextWallExpiryS(decay);
  if (next !== null && state.context) {
    const context = state.context;
    state.timer = setTimeout(
      () => {
        state.timer = null;
        context.requestRender();
      },
      Math.max(0, (next - wallS()) * 1000) + 1,
    );
  }
}

function releaseRing(state: State): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  state.ring?.dispose();
  state.ring = null;
  if (state.ringMaterial) disposeMaterial(state.ringMaterial);
  state.ringMaterial = null;
}

const M = new Matrix4();
const V = new Vector3();

/** The beam positions in the scan frame: x and y of beam `i`, or null where the beam is not drawn. */
function beam(msg: LaserScan, i: number): [number, number] | null {
  const r = msg.ranges[i] as number;
  if (!(r >= msg.range_min && r <= msg.range_max)) return null;
  const a = msg.angle_min + i * msg.angle_increment;
  return [r * Math.cos(a), r * Math.sin(a)];
}

function beamDetails(msg: LaserScan, i: number): DisplayPick["details"] {
  const intensity = msg.intensities.length === msg.ranges.length ? msg.intensities[i] : undefined;
  return { kind: "laser-scan", index: i, range: msg.ranges[i] as number, angle: msg.angle_min + i * msg.angle_increment, ...(intensity !== undefined ? { intensity } : {}) };
}

function ringDetails(state: State, segment: RingSegment, index: number, slot: number): DisplayPick["details"] {
  const a = (state.ring as PointRing).storage as Float32Array;
  const k = slot * RING_FLOATS;
  const [angleMin, increment, intensities] = segment.params as [number, number, number];
  return { kind: "laser-scan", index, range: Math.hypot(a[k] as number, a[k + 1] as number), angle: angleMin + index * increment, ...(intensities === 1 ? { intensity: a[k + 3] as number } : {}) };
}

function span(values: Float32Array): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] as number;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [0, 1];
}

/**
 * RViz's LaserScan. The ranges go to the GPU as they arrived (a view of the received buffer) and
 * the vertex shader turns the beam index and range into a point: the angle of a beam is the
 * first angle plus the index times the increment, and a beam outside [range_min, range_max], NaN
 * or infinite is not drawn. No cosine table or per-point array is built on the CPU. With `decay`
 * above 0 every scan is instead turned into points in its own frame (with a cosine table cached per
 * scan geometry) and written into a ring buffer (`PointRing`) with its transform to the fixed frame,
 * and all the kept scans are drawn together.
 */
export const laserScanConverter: Converter<LaserScan, Points, LaserScanOptions> = {
  messageType: "sensor_msgs/msg/LaserScan",
  qos: QoS.sensorData,
  create(options) {
    const material = createPointsMaterial("polar");
    const geometry = new BufferGeometry();
    const points = new Points(geometry, material);
    points.frustumCulled = false;
    trackViewport(points, material);
    const state: State = {
      material,
      geometry,
      points,
      options: { ...options },
      last: null,
      lastInfo: undefined,
      ringMaterial: null,
      ring: null,
      context: null,
      fixed: "",
      timer: null,
      untransformed: 0,
      scratchTransform: createTransform(),
      rangeMode: "flat",
      rangeSpan: [0, 1],
      trig: new Float64Array(0),
      trigKey: [Number.NaN, Number.NaN, -1],
    };
    states.set(points, state);
    applyOptions(state);
    return points;
  },
  placesItself: (points) => decaying(states.get(points) as State),
  everyMessage: (points) => decaying(states.get(points) as State),
  update(points, msg, context, info) {
    const state = states.get(points) as State;
    state.last = msg;
    state.lastInfo = info;
    if (decaying(state)) {
      state.geometry.setDrawRange(0, 0);
      ingest(state, msg, context, info);
      return;
    }
    const n = msg.ranges.length;
    setAttribute(state.geometry, "aRange", msg.ranges, 1);
    state.geometry.setDrawRange(0, n);
    setScanGeometry(state.material, msg.angle_min, msg.angle_increment, msg.range_min, msg.range_max);
    const o = state.options;
    const wantsIntensity = o.colorBy === "intensity" && msg.intensities.length === n && n > 0;
    if (wantsIntensity) {
      setAttribute(state.geometry, "aValue", msg.intensities, 1);
      const [lo, hi] = o.min !== undefined && o.max !== undefined ? [o.min, o.max] : span(msg.intensities);
      setPointRange(state.material, o.min ?? lo, o.max ?? hi);
      setPointStyle(state.material, { mode: "scalar" });
    } else if (o.colorBy === "range") {
      setAttribute(state.geometry, "aValue", msg.ranges, 1);
      setPointRange(state.material, o.min ?? msg.range_min, o.max ?? msg.range_max);
      setPointStyle(state.material, { mode: "scalar" });
    } else {
      state.geometry.deleteAttribute("aValue");
      setPointStyle(state.material, { mode: "flat" });
    }
  },
  onFrame(points, frame: FrameInfo, context) {
    const state = states.get(points) as State;
    state.context = context;
    if (!decaying(state)) return;
    const ring = state.ring;
    if (!ring) {
      // The scan on screen when `decay` was raised, or one that arrived before its transform did, is the first one kept.
      if (state.last) ingest(state, state.last, context, state.lastInfo);
      return;
    }
    if (frame.fixedFrame !== state.fixed) {
      // Points are held in the fixed frame they arrived in; another fixed frame needs new scans.
      ring.clear();
      state.fixed = frame.fixedFrame;
      return;
    }
    const before = ring.length;
    settle(state);
    if (ring.length !== before) context.requestRender();
  },
  setOptions(points, options) {
    const state = states.get(points) as State;
    const before = state.options;
    state.options = { ...options };
    applyOptions(state);
    const was = (before.decay ?? 0) > 0;
    if (decaying(state)) {
      state.geometry.setDrawRange(0, 0);
      const ring = state.ring;
      if (ring) {
        ring.setMaxPoints(state.options.maxPoints ?? DEFAULT_MAX_POINTS);
        if (before.colorBy !== options.colorBy) ring.clear();
        settle(state);
        state.context?.requestRender();
      }
      return;
    }
    if (was) releaseRing(state);
    if (state.last && (was || (["colorBy", "min", "max"] as const).some((k) => before[k] !== options[k]))) laserScanConverter.update(points, state.last, undefined as never, state.lastInfo);
  },
  pickRay(points, ray: Ray, threshold: number): DisplayPick | null {
    const state = states.get(points) as State;
    const ring = state.ring;
    if (ring && decaying(state)) {
      const hit = pickRing(ring, ray, threshold);
      if (!hit) return null;
      return { distance: hit.distance, point: hit.point, details: ringDetails(state, hit.segment, hit.index, hit.slot) };
    }
    const msg = state.last;
    if (!msg) return null;
    points.updateWorldMatrix(true, false);
    M.copy(points.matrixWorld).invert();
    const tester = new RayTester(ray.clone().applyMatrix4(M), threshold);
    let bestAt = -1;
    let bestT = Infinity;
    let bestXY: [number, number] = [0, 0];
    for (let i = 0; i < msg.ranges.length; i++) {
      const p = beam(msg, i);
      if (!p) continue;
      const t = tester.test(p[0], p[1], 0);
      if (t >= 0 && t < bestT) {
        bestT = t;
        bestAt = i;
        bestXY = p;
      }
    }
    if (bestAt < 0) return null;
    V.set(bestXY[0], bestXY[1], 0).applyMatrix4(points.matrixWorld);
    return { distance: bestT, point: { x: V.x, y: V.y, z: V.z }, frame: msg.header.frame_id, details: beamDetails(msg, bestAt) };
  },
  pickBox(points, query: BoxQuery): DisplayBoxPick | null {
    const state = states.get(points) as State;
    const hits: DisplayPick[] = [];
    const ring = state.ring;
    if (ring && decaying(state)) {
      const a = ring.storage;
      if (!a) return null;
      const total = boxRing(ring, query, (segment, index, slot) => {
        hits.push({ distance: 0, point: ring.pointAt(segment, slot), details: ringDetails(state, segment, index, slot) });
      });
      return { hits, total };
    }
    const msg = state.last;
    if (!msg) return null;
    points.updateWorldMatrix(true, false);
    const tester = new BoxTester({ ...query, viewProjection: M.copy(query.viewProjection).multiply(points.matrixWorld) });
    let total = 0;
    for (let i = 0; i < msg.ranges.length; i++) {
      const p = beam(msg, i);
      if (!p || !tester.test(p[0], p[1], 0)) continue;
      total++;
      if (hits.length < query.limit) {
        V.set(p[0], p[1], 0).applyMatrix4(points.matrixWorld);
        hits.push({ distance: 0, point: { x: V.x, y: V.y, z: V.z }, frame: msg.header.frame_id, details: beamDetails(msg, i) });
      }
    }
    return { hits, total };
  },
  dispose(points) {
    const state = states.get(points);
    if (state) {
      state.last = null;
      releaseRing(state);
      state.context = null;
    }
    states.delete(points);
  },
};
