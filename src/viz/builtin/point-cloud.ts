// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BufferGeometry, DynamicDrawUsage, InterleavedBuffer, InterleavedBufferAttribute, Matrix4, Points, Vector3, type Ray, type ShaderMaterial } from "three";
import type { StandardMessages } from "../../ros/index.js";
import { QoS } from "../../ros/index.js";
import type { DisplayContext, FrameInfo } from "../display.js";
import { disposeMaterial } from "../gpu.js";
import { BoxTester, RayTester, type BoxQuery, type DisplayBoxPick, type DisplayPick } from "../pick.js";
import type { Converter, UpdateInfo } from "../registry.js";
import type { Colormap, OutOfRange } from "../colormap.js";
import { createTransform, LATEST, type Transform } from "../tf/index.js";
import { axisRange, boxRing, budgetStride, DEFAULT_MAX_POINTS, identityPose, pickRing, PointRing, poseOf, RING_FLOATS, strideIndex, type RingSlot } from "./decay.js";
import { createPointsMaterial, setPointRange, setPointStyle, trackViewport, type PointStyle } from "./points-material.js";

type PointCloud2 = StandardMessages["sensor_msgs/msg/PointCloud2"];
type PointField = PointCloud2["fields"][number];

/** Options of the `point-cloud` display. */
export interface PointCloudOptions {
  /** What colours the points: `auto` takes `rgb`, `rgba`, then `intensity` from the fields the message has and falls back to `flat`. */
  colorBy?: "auto" | "flat" | "intensity" | "rgb" | "rgba" | "axis";
  /** The field mapped through the colormap in `intensity` mode. Default `intensity`. */
  field?: string;
  /** The axis of `axis` mode. Default `z`. */
  axis?: "x" | "y" | "z";
  /** The colormap of `intensity` and `axis` modes: a built-in name, `{ stops }` or `{ lut }`. Default `rainbow`. Changing it re-uploads no point data. */
  colormap?: Colormap;
  /** A value outside the range of the colormap: `clamp` holds the end colours, `wrap` repeats the colormap. Default `clamp`. */
  outOfRange?: OutOfRange;
  /** The range mapped to the colormap; each bound left out is taken from the data of every message. */
  min?: number;
  /** The upper bound of the colormap range. */
  max?: number;
  /** Colour of `flat` mode as 0xRRGGBB. Default 0xffffff. */
  color?: number;
  /** Point size: pixels, or metres with `sizeMetres`. Default 3 pixels. */
  size?: number;
  /** Read `size` as metres instead of pixels. Default false. */
  sizeMetres?: boolean;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
  /**
   * Seconds of history, as RViz's Decay Time: each message stays for this long and the display draws all of them. 0 (default) draws only the latest message, straight from the received buffer.
   * Each message keeps its points as they arrived and the transform to the fixed frame at its own stamp, which the GPU applies when drawing, so the points of a moving sensor stay where they were measured. A message is dropped when its stamp is
   * more than `decay` older than the newest stamp, or, for a zero stamp, older than the wall clock at its arrival. Changeable at runtime; `colorBy` and `field` apply to the messages kept from then on, so changing them clears the kept messages.
   */
  decay?: number;
  /** With `decay` above 0: the most points kept; the oldest messages are dropped to stay within it. Default 1000000. The buffers for this many points are allocated when the first message is kept: 18 bytes of CPU memory and 18 bytes of GPU memory per point. */
  maxPoints?: number;
  /** Pack every cloud into a buffer of the display's own instead of drawing from the received one, whatever its layout. The `sustained-rate` scenario compares it with the default. */
  copy?: boolean;
  /**
   * The most points drawn per frame, about; 0 (default) draws every point. Above it only every k-th point is submitted to the GPU,
   * k = `ceil(points / pointBudget)` (with `decay`, `points` is the room the ring holds, at most `maxPoints`), through an index of
   * those points, so the vertex work shrinks by k. The points thin out evenly in the order the message (or the ring) holds them.
   * Picking, selection and the colour range use every point. Changeable at runtime.
   */
  pointBudget?: number;
}

/** `PointField.datatype` values. */
const INT8 = 1;
const UINT8 = 2;
const INT16 = 3;
const UINT16 = 4;
const INT32 = 5;
const UINT32 = 6;
const FLOAT32 = 7;
const FLOAT64 = 8;

/** The widest stride a vertex attribute may have on every WebGL2 implementation. */
const MAX_STRIDE_BYTES = 255;

/** The options that decide what the vertex buffers hold or the range of the colormap. */
const DATA_OPTIONS = ["colorBy", "field", "axis", "min", "max", "copy"] as const;

/** The colour mode a message resolves to: `scalar` maps a field through the colormap, `rgb` and `rgba` are packed colours. */
export type Resolved = "flat" | "scalar" | "rgb" | "rgba" | "axis";

interface State {
  material: ShaderMaterial;
  geometry: BufferGeometry;
  points: Points;
  options: PointCloudOptions;
  buffer: InterleavedBuffer | null;
  /** The elements the GPU buffer holds. */
  capacity: number;
  /** The points of the last message, drawn or not. */
  count: number;
  /** Every `stride`-th point is drawn (`pointBudget`). */
  stride: number;
  /** stride, then the element offsets of x, y, z and the colour value, of the buffer the attributes were made for. */
  layout: number[];
  scratch: Float32Array | null;
  scratchBits: Uint32Array | null;
  /** The last message, so that new options apply to the cloud on screen. */
  last: PointCloud2 | null;
  /** The frame and stamp resolved for `last`. */
  lastInfo: UpdateInfo | undefined;
  /** The messages kept when `decay` is above 0. */
  ring: PointRing | null;
  /** The material the ring draws with: the display's style, positions placed per message. */
  ringMaterial: ShaderMaterial | null;
  /** What the ring's colormap range is taken from: the colour value, the fixed-frame coordinate on the `axis` option, or nothing. */
  ringRange: "value" | "axis" | null;
  /** The name of the scalar field of the ring's colour value. */
  ringField: string | null;
  /** The display the ring belongs to, for render requests. */
  context: DisplayContext | null;
  /** The fixed frame the ring's points are expressed in. */
  fixed: string;
  /** A timer that asks for a frame when a message stamped by the wall clock expires. */
  timer: ReturnType<typeof setTimeout> | null;
  /** Messages dropped because no transform to the fixed frame was known. */
  untransformed: number;
  scratchTransform: Transform;
  /** Counters for tests and diagnostics. */
  views: number;
  copies: number;
  uploadsReused: number;
}

const states = new WeakMap<Points, State>();

/** Counters of how the last messages reached the GPU. */
export function pointCloudStats(points: Points): { views: number; copies: number; buffersReused: number } | null {
  const s = states.get(points);
  return s ? { views: s.views, copies: s.copies, buffersReused: s.uploadsReused } : null;
}

function find(fields: readonly PointField[], name: string): PointField | null {
  for (let i = 0; i < fields.length; i++) if (fields[i]!.name === name) return fields[i]!;
  return null;
}

function widthOf(datatype: number): number {
  return datatype === INT8 || datatype === UINT8 ? 1 : datatype === INT16 || datatype === UINT16 ? 2 : datatype === FLOAT64 ? 8 : 4;
}

function read(view: DataView, at: number, datatype: number, le: boolean): number {
  switch (datatype) {
    case INT8:
      return view.getInt8(at);
    case UINT8:
      return view.getUint8(at);
    case INT16:
      return view.getInt16(at, le);
    case UINT16:
      return view.getUint16(at, le);
    case INT32:
      return view.getInt32(at, le);
    case UINT32:
      return view.getUint32(at, le);
    case FLOAT32:
      return view.getFloat32(at, le);
    default:
      return view.getFloat64(at, le);
  }
}

function resolveMode(options: PointCloudOptions, fields: readonly PointField[]): { mode: Resolved; field: PointField | null } {
  const want = options.colorBy ?? "auto";
  const scalarName = options.field ?? "intensity";
  if (want === "flat") return { mode: "flat", field: null };
  if (want === "axis") return { mode: "axis", field: null };
  if (want === "intensity") {
    const f = find(fields, scalarName);
    return f ? { mode: "scalar", field: f } : { mode: "flat", field: null };
  }
  if (want === "rgb" || want === "auto") {
    const f = find(fields, "rgb");
    if (f) return { mode: "rgb", field: f };
    if (want === "rgb") {
      const r = find(fields, "r");
      return r ? { mode: "rgb", field: r } : { mode: "flat", field: null };
    }
  }
  if (want === "rgba" || want === "auto") {
    const f = find(fields, "rgba");
    if (f) return { mode: "rgba", field: f };
    if (want === "rgba") return { mode: "flat", field: null };
  }
  const f = find(fields, scalarName);
  return f ? { mode: "scalar", field: f } : { mode: "flat", field: null };
}

function applyOptions(state: State): void {
  const o = state.options;
  const style: PointStyle = { size: o.size ?? 3, sizeMetres: o.sizeMetres ?? false, color: o.color ?? 0xffffff, colormap: o.colormap ?? "rainbow", outOfRange: o.outOfRange ?? "clamp", axis: o.axis ?? "z", alpha: o.alpha ?? 1 };
  if (o.min !== undefined) style.min = o.min;
  if (o.max !== undefined) style.max = o.max;
  setPointStyle(state.material, style);
  if (state.ringMaterial) setPointStyle(state.ringMaterial, style);
}

/** Draws the last message's points, or every `stride`-th of them through an index when they exceed `pointBudget`. */
function applyBudget(state: State): void {
  const g = state.geometry;
  const n = state.count;
  const k = budgetStride(state.options.pointBudget ?? 0, n);
  if (k === 1) {
    if (g.index) {
      // Dropping the index frees its GPU buffer only through a dispose; the attributes upload again on the next draw.
      g.dispose();
      g.setIndex(null);
    }
    state.stride = 1;
    g.setDrawRange(0, n);
    return;
  }
  const drawn = Math.ceil(n / k);
  if (!g.index || state.stride !== k || g.index.count < drawn) {
    if (g.index) g.dispose();
    g.setIndex(strideIndex(k, n));
    state.stride = k;
  }
  g.setDrawRange(0, drawn);
}

/** Replaces what a state's geometry holds: the interleaved buffer over `array` and one attribute per component. */
function bindBuffer(state: State, array: Float32Array, stride: number, offsets: readonly [number, number, number, number], withValue: boolean): void {
  const same =
    state.buffer !== null &&
    array.length <= state.capacity &&
    state.layout[0] === stride &&
    state.layout[1] === offsets[0] &&
    state.layout[2] === offsets[1] &&
    state.layout[3] === offsets[2] &&
    state.layout[4] === (withValue ? offsets[3] : -1);
  if (same) {
    const buffer = state.buffer as InterleavedBuffer;
    buffer.array = array;
    buffer.needsUpdate = true;
    state.uploadsReused++;
    return;
  }
  const geometry = state.geometry;
  if (state.buffer) geometry.dispose();
  for (const name of ["aX", "aY", "aZ", "aValue"]) geometry.deleteAttribute(name);
  const buffer = new InterleavedBuffer(array, stride);
  buffer.setUsage(DynamicDrawUsage);
  geometry.setAttribute("aX", new InterleavedBufferAttribute(buffer, 1, offsets[0]));
  geometry.setAttribute("aY", new InterleavedBufferAttribute(buffer, 1, offsets[1]));
  geometry.setAttribute("aZ", new InterleavedBufferAttribute(buffer, 1, offsets[2]));
  if (withValue) geometry.setAttribute("aValue", new InterleavedBufferAttribute(buffer, 1, offsets[3]));
  state.buffer = buffer;
  state.capacity = array.length;
  state.layout = [stride, offsets[0], offsets[1], offsets[2], withValue ? offsets[3] : -1];
}

function ensureScratch(state: State, floats: number): Float32Array {
  if (!state.scratch || state.scratch.length < floats) {
    state.scratch = new Float32Array(floats);
    state.scratchBits = new Uint32Array(state.scratch.buffer);
  }
  return state.scratch;
}

/** Writes the data of a cloud the GPU cannot read in place into `state.scratch` as x, y, z and one colour value per point. */
function pack(state: State, msg: PointCloud2, n: number, mode: Resolved, field: PointField | null): Float32Array {
  const out = ensureScratch(state, n * 4);
  const bits = state.scratchBits as Uint32Array;
  const data = msg.data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const le = !msg.is_bigendian;
  const x = find(msg.fields, "x");
  const y = find(msg.fields, "y");
  const z = find(msg.fields, "z");
  const rgbParts = mode === "rgb" && field !== null && field.name === "r" ? [find(msg.fields, "r"), find(msg.fields, "g"), find(msg.fields, "b")] : null;
  const width = msg.width;
  const step = msg.point_step;
  const rowStep = msg.row_step;
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / width);
    const base = row * rowStep + (i - row * width) * step;
    const o = i * 4;
    out[o] = x ? read(view, base + x.offset, x.datatype, le) : 0;
    out[o + 1] = y ? read(view, base + y.offset, y.datatype, le) : 0;
    out[o + 2] = z ? read(view, base + z.offset, z.datatype, le) : 0;
    if (mode === "scalar" && field) out[o + 3] = read(view, base + field.offset, field.datatype, le);
    else if ((mode === "rgb" || mode === "rgba") && field) {
      if (rgbParts && rgbParts[0] && rgbParts[1] && rgbParts[2]) {
        bits[o + 3] = (view.getUint8(base + rgbParts[0].offset) << 16) | (view.getUint8(base + rgbParts[1].offset) << 8) | view.getUint8(base + rgbParts[2].offset);
      } else bits[o + 3] = view.getUint32(base + field.offset, le);
    }
  }
  return out;
}

function scan(array: Float32Array, n: number, stride: number, offset: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0, k = offset; i < n; i++, k += stride) {
    const v = array[k] as number;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [0, 1];
}

function pointCount(msg: PointCloud2): number {
  const step = msg.point_step;
  if (step <= 0) return 0;
  const rowsOk = msg.height <= 1 || msg.row_step === msg.width * step;
  if (rowsOk) return Math.min(msg.width * msg.height, Math.floor(msg.data.length / step));
  const rows = Math.min(msg.height, Math.floor((msg.data.length - msg.width * step) / Math.max(1, msg.row_step)) + 1);
  return Math.max(0, rows) * msg.width;
}

/** The byte offset of point `i` in the message's data. */
function baseOf(msg: PointCloud2, i: number): number {
  const row = msg.height <= 1 ? 0 : Math.floor(i / msg.width);
  return row * msg.row_step + (i - row * msg.width) * msg.point_step;
}

/** Every numeric field of point `i` by name. */
function fieldsAt(msg: PointCloud2, i: number): Record<string, number> {
  const data = msg.data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const base = msg.height <= 1 ? i * msg.point_step : baseOf(msg, i);
  const out: Record<string, number> = {};
  for (const f of msg.fields) {
    if (f.count > 1 || base + f.offset + widthOf(f.datatype) > data.length) continue;
    out[f.name] = read(view, base + f.offset, f.datatype, !msg.is_bigendian);
  }
  return out;
}

const AXIS_COLUMN = { x: 0, y: 1, z: 2 } as const;

function decaying(state: State): boolean {
  return (state.options.decay ?? 0) > 0;
}

function wallS(): number {
  return Date.now() / 1000;
}

/**
 * Whether the decay copy can read a message through 4-byte views of its buffer: a little-endian message with no row padding,
 * a point step and buffer offset that are multiples of 4, float32 x, y and z at 4-byte offsets, and the colour value (if any) a
 * float32 scalar field or a packed 4-byte rgb or rgba field at a 4-byte offset. Separate r, g, b fields, other field types and
 * any other layout take `copyGeneric`.
 */
export function float32Layout(msg: PointCloud2, mode: Resolved, field: PointField | null): boolean {
  const f4 = (f: PointField | null): boolean => f !== null && f.datatype === FLOAT32 && f.offset % 4 === 0;
  const scalar = mode === "scalar" && field !== null;
  const packed = (mode === "rgb" || mode === "rgba") && field !== null;
  return (
    !msg.is_bigendian &&
    msg.point_step % 4 === 0 &&
    msg.data.byteOffset % 4 === 0 &&
    (msg.height <= 1 || msg.row_step === msg.width * msg.point_step) &&
    f4(find(msg.fields, "x")) &&
    f4(find(msg.fields, "y")) &&
    f4(find(msg.fields, "z")) &&
    (!scalar || f4(field)) &&
    (!packed || (field.name !== "r" && widthOf(field.datatype) === 4 && field.offset % 4 === 0))
  );
}

function valueRange(out: Float32Array, offset: number, count: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0, k = offset + 3; i < count; i++, k += RING_FLOATS) {
    const v = out[k] as number;
    if (v - v !== 0) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/**
 * Copies the first `slot.count` points of a message that `float32Layout` accepts into the slot as they are, in the message's
 * frame: x, y, z and the colour value (the scalar field, or the packed colour's bits; in the other modes the value is not read
 * and holds whatever the copy put there). A message of exactly x, y, z and the value as four consecutive floats is one block
 * copy; any other float32 layout gathers four 4-byte words per point. Returns the range of the scalar field, or
 * [Infinity, -Infinity] without one.
 */
export function copyFloat32(msg: PointCloud2, mode: Resolved, field: PointField | null, slot: RingSlot): [number, number] {
  const data = msg.data;
  const out = slot.array;
  const step4 = msg.point_step >> 2;
  const scalar = mode === "scalar" && field !== null;
  const packed = (mode === "rgb" || mode === "rgba") && field !== null;
  const ax = (find(msg.fields, "x") as PointField).offset >> 2;
  const ay = (find(msg.fields, "y") as PointField).offset >> 2;
  const az = (find(msg.fields, "z") as PointField).offset >> 2;
  const av = field !== null && (scalar || packed) ? field.offset >> 2 : 3;
  if (step4 === RING_FLOATS && ax === 0 && ay === 1 && az === 2 && av === 3) {
    // Same element type: a byte copy, which keeps the bits of packed colours.
    out.set(new Float32Array(data.buffer, data.byteOffset, slot.count * RING_FLOATS), slot.offset);
  } else {
    const outBits = new Uint32Array(out.buffer, out.byteOffset, out.length);
    const srcBits = new Uint32Array(data.buffer, data.byteOffset, data.byteLength >> 2);
    const v = scalar || packed ? av : -1;
    for (let i = 0, k = 0, o = slot.offset; i < slot.count; i++, k += step4, o += RING_FLOATS) {
      outBits[o] = srcBits[k + ax] as number;
      outBits[o + 1] = srcBits[k + ay] as number;
      outBits[o + 2] = srcBits[k + az] as number;
      outBits[o + 3] = v >= 0 ? (srcBits[k + v] as number) : 0;
    }
  }
  return scalar ? valueRange(out, slot.offset, slot.count) : [Infinity, -Infinity];
}

/** Copies the first `slot.count` points of a message of any layout into the slot, in the message's frame: every field read through a DataView, packed colours as their bits. Returns the range of the scalar field, or [Infinity, -Infinity] without one. */
export function copyGeneric(msg: PointCloud2, mode: Resolved, field: PointField | null, slot: RingSlot): [number, number] {
  const out = slot.array;
  const bits = new Uint32Array(out.buffer, out.byteOffset, out.length);
  const data = msg.data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const le = !msg.is_bigendian;
  const fx = find(msg.fields, "x");
  const fy = find(msg.fields, "y");
  const fz = find(msg.fields, "z");
  const rgbParts = mode === "rgb" && field !== null && field.name === "r" ? [find(msg.fields, "r"), find(msg.fields, "g"), find(msg.fields, "b")] : null;
  const scalar = mode === "scalar" && field !== null;
  const packed = (mode === "rgb" || mode === "rgba") && field !== null;
  for (let i = 0, o4 = slot.offset; i < slot.count; i++, o4 += RING_FLOATS) {
    const base = baseOf(msg, i);
    out[o4] = fx ? read(view, base + fx.offset, fx.datatype, le) : 0;
    out[o4 + 1] = fy ? read(view, base + fy.offset, fy.datatype, le) : 0;
    out[o4 + 2] = fz ? read(view, base + fz.offset, fz.datatype, le) : 0;
    if (scalar) out[o4 + 3] = read(view, base + (field as PointField).offset, (field as PointField).datatype, le);
    else if (packed) {
      if (rgbParts && rgbParts[0] && rgbParts[1] && rgbParts[2]) {
        bits[o4 + 3] = (view.getUint8(base + rgbParts[0].offset) << 16) | (view.getUint8(base + rgbParts[1].offset) << 8) | view.getUint8(base + rgbParts[2].offset);
      } else bits[o4 + 3] = view.getUint32(base + (field as PointField).offset, le);
    } else out[o4 + 3] = 0;
  }
  return scalar ? valueRange(out, slot.offset, slot.count) : [Infinity, -Infinity];
}

/** Copies a message into the ring with its transform to the fixed frame at the message's own stamp. */
function ingest(state: State, msg: PointCloud2, context: DisplayContext, info: UpdateInfo | undefined): void {
  const o = state.options;
  const n = pointCount(msg);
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
    const material = createPointsMaterial("segments");
    state.ringMaterial = material;
    applyOptions(state);
    ring = new PointRing(material, o.maxPoints ?? DEFAULT_MAX_POINTS);
    ring.setBudget(o.pointBudget ?? 0);
    state.ring = ring;
    state.points.add(ring.object);
    trackViewport(ring.object, material);
  }
  const { mode, field } = resolveMode(o, msg.fields);
  const slot = ring.reserve(n);
  const pose = identity ? identityPose() : poseOf(t.translation, t.rotation);
  let [lo, hi] = float32Layout(msg, mode, field) ? copyFloat32(msg, mode, field, slot) : copyGeneric(msg, mode, field, slot);
  if (mode === "axis") [lo, hi] = axisRange(slot.array, slot.offset / RING_FLOATS, slot.count, pose, AXIS_COLUMN[o.axis ?? "z"]);
  const hasStamp = stampS > 0;
  ring.commit({ count: slot.count, timeS: hasStamp ? stampS : wallS(), stamped: hasStamp, frame, pose, lo, hi, params: [] });
  state.ringField = mode === "scalar" && field !== null ? field.name : null;
  setPointStyle(state.ringMaterial as ShaderMaterial, { mode });
  state.ringRange = mode === "scalar" ? "value" : mode === "axis" ? "axis" : null;
  settle(state);
}

/** Expires what has run out, sets the colormap range over what is kept and schedules the next wall-clock expiry. */
function settle(state: State): void {
  const ring = state.ring;
  if (!ring) return;
  const decay = state.options.decay ?? 0;
  ring.expire(wallS(), decay);
  applyRange(state);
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

function applyRange(state: State): void {
  if (state.ringRange === null || !state.ring || !state.ringMaterial) return;
  const o = state.options;
  const r = state.ring.range() ?? [0, 1];
  setPointRange(state.ringMaterial, o.min ?? r[0], o.max ?? r[1]);
}

function releaseRing(state: State): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  state.ring?.dispose();
  state.ring = null;
  if (state.ringMaterial) disposeMaterial(state.ringMaterial);
  state.ringMaterial = null;
  state.ringRange = null;
  state.ringField = null;
}

const M = new Matrix4();
const V = new Vector3();

function worldPoint(m: Matrix4, x: number, y: number, z: number): { x: number; y: number; z: number } {
  V.set(x, y, z).applyMatrix4(m);
  return { x: V.x, y: V.y, z: V.z };
}

/** The positions of the points on screen: the array, its stride and the offsets of x, y, z and the value, the point count, and the matrix to the fixed frame. */
function drawn(state: State): { array: Float32Array; stride: number; ox: number; oy: number; oz: number; n: number } | null {
  const buffer = state.buffer;
  if (!buffer || state.layout.length === 0) return null;
  return { array: buffer.array as Float32Array, stride: state.layout[0] as number, ox: state.layout[1] as number, oy: state.layout[2] as number, oz: state.layout[3] as number, n: state.count };
}

/**
 * RViz's PointCloud2: any field layout. A cloud whose x, y, z and colour value are 4-byte values at
 * 4-byte offsets of a little-endian message with no row padding is drawn from the received buffer
 * itself, as one interleaved attribute with the message's point step as its stride; any other
 * layout is packed into a buffer the display reuses. The GPU buffer is kept while the layout is
 * unchanged and the cloud fits. With `decay` above 0 every message is instead copied into a ring
 * buffer (`PointRing`) with its transform to the fixed frame, and all the kept messages are drawn together.
 */
export const pointCloudConverter: Converter<PointCloud2, Points, PointCloudOptions> = {
  messageType: "sensor_msgs/msg/PointCloud2",
  qos: QoS.sensorData,
  create(options) {
    const material = createPointsMaterial();
    const geometry = new BufferGeometry();
    const points = new Points(geometry, material);
    points.frustumCulled = false;
    trackViewport(points, material);
    const state: State = {
      material,
      geometry,
      points,
      options: { ...options },
      buffer: null,
      capacity: 0,
      count: 0,
      stride: 1,
      layout: [],
      scratch: null,
      scratchBits: null,
      last: null,
      lastInfo: undefined,
      ring: null,
      ringMaterial: null,
      ringRange: null,
      ringField: null,
      context: null,
      fixed: "",
      timer: null,
      untransformed: 0,
      scratchTransform: createTransform(),
      views: 0,
      copies: 0,
      uploadsReused: 0,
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
    const step = msg.point_step;
    if (step <= 0) return;
    const n = pointCount(msg);
    const rowsOk = msg.height <= 1 || msg.row_step === msg.width * step;
    const { mode, field } = resolveMode(state.options, msg.fields);
    const x = find(msg.fields, "x");
    const y = find(msg.fields, "y");
    const z = find(msg.fields, "z");
    const data = msg.data;
    const four = (f: PointField | null, ok: (t: number) => boolean): boolean => f !== null && ok(f.datatype) && f.offset % 4 === 0;
    const viewable =
      state.options.copy !== true &&
      rowsOk &&
      !msg.is_bigendian &&
      step % 4 === 0 &&
      step <= MAX_STRIDE_BYTES &&
      data.byteOffset % 4 === 0 &&
      four(x, (t) => t === FLOAT32) &&
      four(y, (t) => t === FLOAT32) &&
      four(z, (t) => t === FLOAT32) &&
      (mode === "flat" || mode === "axis" || (mode === "scalar" && four(field, (t) => t === FLOAT32)) || ((mode === "rgb" || mode === "rgba") && field !== null && field.name !== "r" && four(field, (t) => widthOf(t) === 4)));
    let array: Float32Array;
    let stride: number;
    let offsets: [number, number, number, number];
    if (viewable) {
      stride = step / 4;
      array = new Float32Array(data.buffer, data.byteOffset, n * stride);
      offsets = [(x as PointField).offset / 4, (y as PointField).offset / 4, (z as PointField).offset / 4, field ? field.offset / 4 : 0];
      state.views++;
    } else {
      stride = 4;
      array = pack(state, msg, n, mode, field);
      offsets = [0, 1, 2, 3];
      state.copies++;
    }
    const withValue = mode === "scalar" || mode === "rgb" || mode === "rgba";
    bindBuffer(state, array, stride, offsets, withValue);
    state.count = n;
    applyBudget(state);
    const o = state.options;
    const style: PointStyle = { mode };
    if (mode === "scalar" || mode === "axis") {
      const offset = mode === "scalar" ? offsets[3] : (o.axis ?? "z") === "x" ? offsets[0] : (o.axis ?? "z") === "y" ? offsets[1] : offsets[2];
      const [lo, hi] = o.min !== undefined && o.max !== undefined ? [o.min, o.max] : scan(array, n, stride, offset);
      setPointRange(state.material, o.min ?? lo, o.max ?? hi);
    }
    setPointStyle(state.material, style);
  },
  onFrame(points, frame: FrameInfo, context) {
    const state = states.get(points) as State;
    state.context = context;
    if (!decaying(state)) return;
    const ring = state.ring;
    if (!ring) {
      // The message on screen when `decay` was raised, or one that arrived before its transform did, is the first one kept.
      if (state.last) ingest(state, state.last, context, state.lastInfo);
      return;
    }
    if (frame.fixedFrame !== state.fixed) {
      // Points are held in the fixed frame they arrived in; another fixed frame needs new messages.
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
        ring.setBudget(state.options.pointBudget ?? 0);
        if (before.colorBy !== options.colorBy || before.field !== options.field) ring.clear();
        if (before.axis !== options.axis && state.ringRange === "axis") {
          const storage = ring.storage as Float32Array;
          const axis = AXIS_COLUMN[options.axis ?? "z"];
          ring.remeasure((s) => axisRange(storage, s.start, s.count, s.pose, axis));
        }
        settle(state);
        state.context?.requestRender();
      }
      return;
    }
    if (was) releaseRing(state);
    if (before.pointBudget !== options.pointBudget) applyBudget(state);
    // Colour, colormap, opacity and size live in uniforms and textures; only options that change what the buffers hold or the range need the cloud again.
    if (state.last && (was || DATA_OPTIONS.some((k) => before[k] !== options[k]))) pointCloudConverter.update(points, state.last, undefined as never, state.lastInfo);
  },
  pickRay(points, ray: Ray, threshold: number): DisplayPick | null {
    const state = states.get(points) as State;
    let bestAt = -1;
    let bestT = Infinity;
    const ring = state.ring;
    if (ring && decaying(state)) {
      const hit = pickRing(ring, ray, threshold);
      const a = ring.storage;
      if (!hit || !a) return null;
      const fields: Record<string, number> = { ...hit.point };
      if (state.ringField !== null) fields[state.ringField] = a[hit.slot * RING_FLOATS + 3] as number;
      return { distance: hit.distance, point: hit.point, details: { kind: "point-cloud", index: hit.index, fields } };
    }
    const d = drawn(state);
    if (!d || !state.last) return null;
    points.updateWorldMatrix(true, false);
    M.copy(points.matrixWorld).invert();
    const local = ray.clone().applyMatrix4(M);
    const localTester = new RayTester(local, threshold);
    for (let i = 0, k = 0; i < d.n; i++, k += d.stride) {
      const t = localTester.test(d.array[k + d.ox] as number, d.array[k + d.oy] as number, d.array[k + d.oz] as number);
      if (t >= 0 && t < bestT) {
        bestT = t;
        bestAt = i;
      }
    }
    if (bestAt < 0) return null;
    const k = bestAt * d.stride;
    return {
      distance: bestT,
      point: worldPoint(points.matrixWorld, d.array[k + d.ox] as number, d.array[k + d.oy] as number, d.array[k + d.oz] as number),
      frame: state.last.header.frame_id,
      details: { kind: "point-cloud", index: bestAt, fields: fieldsAt(state.last, bestAt) },
    };
  },
  pickBox(points, query: BoxQuery): DisplayBoxPick | null {
    const state = states.get(points) as State;
    const hits: DisplayPick[] = [];
    let total = 0;
    const ring = state.ring;
    if (ring && decaying(state)) {
      const a = ring.storage;
      if (!a) return null;
      const total = boxRing(ring, query, (segment, index, slot) => {
        const point = ring.pointAt(segment, slot);
        const fields: Record<string, number> = { ...point };
        if (state.ringField !== null) fields[state.ringField] = a[slot * RING_FLOATS + 3] as number;
        hits.push({ distance: 0, point, details: { kind: "point-cloud", index, fields } });
      });
      return { hits, total };
    }
    const d = drawn(state);
    if (!d || !state.last) return null;
    points.updateWorldMatrix(true, false);
    const tester = new BoxTester({ ...query, viewProjection: M.copy(query.viewProjection).multiply(points.matrixWorld) });
    for (let i = 0, k = 0; i < d.n; i++, k += d.stride) {
      const x = d.array[k + d.ox] as number;
      const y = d.array[k + d.oy] as number;
      const z = d.array[k + d.oz] as number;
      if (!tester.test(x, y, z)) continue;
      total++;
      if (hits.length < query.limit) hits.push({ distance: 0, point: worldPoint(points.matrixWorld, x, y, z), frame: state.last.header.frame_id, details: { kind: "point-cloud", index: i, fields: fieldsAt(state.last, i) } });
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
