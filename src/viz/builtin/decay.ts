// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The accumulation behind the `decay` option of the point displays. Points stay in the frame their
// message expressed them in: one interleaved buffer (x, y, z and a colour value per point), allocated
// once for `maxPoints` points, is used as a ring of message batches, and a table texture holds each
// batch's transform to the fixed frame at the message's stamp. A per-point attribute names the batch,
// and the vertex shader places the point with that batch's transform. A message therefore costs one
// copy into the head of the ring (uploaded as a range of the buffer), one fill of its batch index and
// one row of the table, with no per-point arithmetic on the CPU; the live batches are drawn with at
// most two draw ranges of one object, whatever their number. Batches that have expired or that the
// head overwrites are dropped from the tail.

import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Matrix4,
  NearestFilter,
  Points,
  Ray,
  RGBAFormat,
  type ShaderMaterial,
} from "three";
import { BoxTester, RayTester, type BoxQuery } from "../pick.js";
import { SEGMENT_ROW_TEXELS, useSegmentTable } from "./points-material.js";

/** The default of the `maxPoints` option: the points a decaying display keeps, 18 bytes of CPU memory and as many of GPU memory per point. */
export const DEFAULT_MAX_POINTS = 1_000_000;

/** Floats per point in the ring: x, y, z and the colour value. */
export const RING_FLOATS = 4;

/** The most messages a ring keeps at once; a message beyond it drops the oldest. Each kept message is one row of 3 texels in the transform table. */
export const MAX_SEGMENTS = 4096;

const MAX_RANGES = 64;
/** The most contiguous runs the ring draws; live batches occupy one run, or two where they wrap. */
const MAX_RUNS = 4;
const TABLE_FLOATS = 12;

/** A rigid transform as a 3 x 4 matrix, row-major: the rotation's first row and the x translation, then the second row and y, then the third and z. */
export type Pose = [number, number, number, number, number, number, number, number, number, number, number, number];

/** The identity `Pose`. */
export function identityPose(): Pose {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
}

/** The `Pose` of a translation and a unit quaternion. */
export function poseOf(t: { x: number; y: number; z: number }, q: { x: number; y: number; z: number; w: number }): Pose {
  const xx = q.x * q.x;
  const yy = q.y * q.y;
  const zz = q.z * q.z;
  return [
    1 - 2 * (yy + zz),
    2 * (q.x * q.y - q.z * q.w),
    2 * (q.x * q.z + q.y * q.w),
    t.x,
    2 * (q.x * q.y + q.z * q.w),
    1 - 2 * (xx + zz),
    2 * (q.y * q.z - q.x * q.w),
    t.y,
    2 * (q.x * q.z - q.y * q.w),
    2 * (q.y * q.z + q.x * q.w),
    1 - 2 * (xx + yy),
    t.z,
  ];
}

const rings = new WeakMap<Points, PointRing>();

/** The ring a decaying display keeps below `root` (a child of it), or null where there is none. For tests and diagnostics. */
export function ringOf(root: { children: readonly object[] }): PointRing | null {
  for (const c of root.children) {
    const ring = rings.get(c as Points);
    if (ring) return ring;
  }
  return null;
}

/** The stride that keeps `points` drawn points within `budget`: 1 (every point) when `budget` is 0 or not exceeded, else `ceil(points / budget)`. */
export function budgetStride(budget: number, points: number): number {
  return budget > 0 && points > budget ? Math.ceil(points / budget) : 1;
}

/** An index buffer of every `stride`-th vertex (0, stride, 2 stride, ...) below `vertices`, so an indexed draw submits only those vertices. */
export function strideIndex(stride: number, vertices: number): BufferAttribute {
  const n = Math.ceil(vertices / stride);
  const index = new Uint32Array(n);
  for (let i = 0, v = 0; i < n; i++, v += stride) index[i] = v;
  return new BufferAttribute(index, 1);
}

/** A point in the fixed frame, metres. */
export interface FixedPoint {
  /** Metres along x of the fixed frame. */
  x: number;
  /** Metres along y of the fixed frame. */
  y: number;
  /** Metres along z of the fixed frame. */
  z: number;
}

/** One message in the ring. */
export interface RingSegment {
  /** Index of the first point in the ring. */
  start: number;
  /** The points of the message that the ring holds. */
  count: number;
  /** The message's time in seconds: its stamp, or the wall clock at its arrival when the stamp is zero. */
  timeS: number;
  /** Whether `timeS` is the message's own stamp. */
  stamped: boolean;
  /** The frame the message was expressed in, and its points are held in. */
  frame: string;
  /** The transform from `frame` to the fixed frame at the message's stamp. */
  pose: Pose;
  /** The message's row in the transform table. */
  slot: number;
  /** Lowest value of what the colormap ranges over (the colour value, or a fixed-frame coordinate), Infinity for none. */
  lo: number;
  /** Highest value of the same, -Infinity for none. */
  hi: number;
  /** Numbers the display keeps with the message for describing its points (the angles of a laser scan). */
  params: number[];
}

/** What `PointRing.commit` takes: a segment without the fields the ring assigns. */
export type RingSegmentInit = Omit<RingSegment, "start" | "slot">;

/** What `PointRing.reserve` hands out: where to write. */
export interface RingSlot {
  /** The ring's storage. */
  array: Float32Array;
  /** Index into `array` of the first float to write; points are `RING_FLOATS` floats each. */
  offset: number;
  /** The points that fit, at most the `maxPoints` of the ring. */
  count: number;
}

/** Counters of a ring, for tests and diagnostics. */
export interface RingStats {
  /** The points drawn. */
  points: number;
  /** The messages kept. */
  segments: number;
  /** The points the buffer holds room for. */
  capacity: number;
  /** Times the buffer was replaced after its first allocation (a change of `maxPoints`). */
  growths: number;
  /** Messages dropped from the tail, expired or overwritten. */
  evicted: number;
}

/**
 * A ring of message batches in one buffer, drawn by `object`. `material` is a points material of
 * `createPointsMaterial("segments")`; the ring binds its transform table to it and draws with it, so
 * style changes on the material apply to every batch at once.
 */
export class PointRing {
  /** The object to add to the scene; it sits at the fixed frame's origin and places each batch with its own transform. */
  readonly object: Points;
  private readonly geometry = new BufferGeometry();
  private buffer: InterleavedBuffer | null = null;
  private array: Float32Array | null = null;
  private ids: BufferAttribute | null = null;
  private readonly table: DataTexture;
  private capacity = 0;
  private head = 0;
  private live = 0;
  private maxPoints: number;
  private readonly queue: RingSegment[] = [];
  private nextSlot = 0;
  private growths = 0;
  private evicted = 0;
  /** The `pointBudget` (`setBudget`), 0 for none. */
  private budget = 0;
  /** Every `stride`-th point of the buffer is drawn. */
  private stride = 1;

  /** Creates a ring that holds at most `maxPoints` points and draws with `material`. Nothing is allocated before the first `reserve`. */
  constructor(material: ShaderMaterial, maxPoints: number = DEFAULT_MAX_POINTS) {
    this.maxPoints = Math.max(1, Math.floor(maxPoints));
    const rows = MAX_SEGMENTS / (SEGMENT_ROW_TEXELS / 3);
    this.table = new DataTexture(new Float32Array(SEGMENT_ROW_TEXELS * rows * 4), SEGMENT_ROW_TEXELS, rows, RGBAFormat, FloatType);
    this.table.minFilter = NearestFilter;
    this.table.magFilter = NearestFilter;
    this.table.generateMipmaps = false;
    this.table.needsUpdate = true;
    useSegmentTable(material, this.table);
    this.object = new Points(this.geometry, new Array<ShaderMaterial>(MAX_RUNS).fill(material));
    this.object.frustumCulled = false;
    this.object.userData["pickable"] = false;
    rings.set(this.object, this);
  }

  /** The points drawn. */
  get length(): number {
    return this.live;
  }

  /** The kept messages, oldest first. */
  get segments(): readonly RingSegment[] {
    return this.queue;
  }

  /** The buffer's storage (points in their message's frame), null before the first message; the same array until `maxPoints` changes. */
  get storage(): Float32Array | null {
    return this.array;
  }

  /** The transform table's storage: `MAX_SEGMENTS` rows of the 12 numbers of a `Pose`, at `slot * 12`. */
  get poses(): Float32Array {
    return this.table.image.data as Float32Array;
  }

  /** The batch index of every point of the buffer (the `slot` of its segment), null before the first message. */
  get slots(): Uint16Array | null {
    return this.ids ? (this.ids.array as Uint16Array) : null;
  }

  /**
   * Draws at most about `budget` points, 0 for all: when the buffer holds room for more, only every k-th point of it is drawn
   * (`budgetStride` of the capacity, `maxPoints` once allocated), through an index of those points. The points kept, picking and
   * the colour range are unchanged; only the vertices submitted to the GPU are fewer.
   */
  setBudget(budget: number): void {
    this.budget = Math.max(0, Math.floor(budget));
    const k = budgetStride(this.budget, this.capacity);
    if (k === this.stride) return;
    // A new index replaces the old one's GPU buffer only through a dispose; the attributes upload again on the next draw.
    this.geometry.dispose();
    this.applyStride();
    this.layout();
  }

  /** The stride of the drawn points: every `drawStride`-th point is drawn. */
  get drawStride(): number {
    return this.stride;
  }

  private applyStride(): void {
    this.stride = budgetStride(this.budget, this.capacity);
    this.geometry.setIndex(this.stride > 1 ? strideIndex(this.stride, this.capacity) : null);
  }

  /** Counters of the ring. */
  stats(): RingStats {
    return { points: this.live, segments: this.queue.length, capacity: this.capacity, growths: this.growths, evicted: this.evicted };
  }

  /** The most points the ring keeps. A lower value drops the oldest messages that no longer fit and cuts the newest one to the cap if it alone exceeds it; an allocated buffer is replaced by one of the new size. */
  setMaxPoints(maxPoints: number): void {
    const next = Math.max(1, Math.floor(maxPoints));
    if (next === this.maxPoints) return;
    this.maxPoints = next;
    if (!this.array) return;
    while (this.live > next && this.queue.length > 1) this.dropOldest();
    const only = this.queue[0];
    if (only && only.count > next) {
      this.live -= only.count - next;
      only.count = next;
    }
    this.resize(next);
  }

  /**
   * Makes room for a message of `n` points at the head of the ring, dropping the oldest messages it
   * overwrites (and the oldest message when `MAX_SEGMENTS` are kept), and returns where to write. The
   * first call allocates the buffer for `maxPoints` points. A message larger than the ring is cut to
   * what fits. Call `commit` after writing.
   */
  reserve(n: number): RingSlot {
    const count = Math.max(0, Math.min(n, this.maxPoints));
    if (!this.array) this.resize(this.maxPoints);
    if (this.head + count > this.capacity) this.head = 0;
    const start = this.head;
    while (this.queue.length >= MAX_SEGMENTS) this.dropOldest();
    // The oldest messages go first until nothing left overlaps the slot; after a wrap the slot can overlap newer messages than the oldest.
    while (this.queue.length > 0 && this.queue.some((s) => overlaps(s, start, count))) this.dropOldest();
    this.head = start;
    return { array: this.array as Float32Array, offset: start * RING_FLOATS, count };
  }

  /** Adds the message written into the slot of the last `reserve`, whose points number `init.count`, and uploads its points, batch index and transform. */
  commit(init: RingSegmentInit): RingSegment {
    const start = this.head;
    const slot = this.nextSlot;
    this.nextSlot = (slot + 1) % MAX_SEGMENTS;
    const segment: RingSegment = { ...init, start, slot };
    this.queue.push(segment);
    this.live += segment.count;
    this.head = start + segment.count;
    const poses = this.poses;
    poses.set(segment.pose, slot * TABLE_FLOATS);
    this.table.addUpdateRange(slot * TABLE_FLOATS, TABLE_FLOATS);
    this.table.needsUpdate = true;
    const buffer = this.buffer;
    const ids = this.ids;
    if (buffer && ids && segment.count > 0) {
      (ids.array as Uint16Array).fill(slot, start, start + segment.count);
      if (buffer.updateRanges.length >= MAX_RANGES) {
        buffer.clearUpdateRanges();
        ids.clearUpdateRanges();
      } else {
        buffer.addUpdateRange(start * RING_FLOATS, segment.count * RING_FLOATS);
        ids.addUpdateRange(start, segment.count);
      }
      buffer.needsUpdate = true;
      ids.needsUpdate = true;
    }
    this.layout();
    return segment;
  }

  /**
   * Drops the messages that are older than `decayS` seconds: a message with its own stamp against the
   * newest stamp in the ring, a message stamped by the wall clock against `nowS`. Returns true when
   * something was dropped.
   */
  expire(nowS: number, decayS: number): boolean {
    let newest = -Infinity;
    for (const s of this.queue) if (s.stamped && s.timeS > newest) newest = s.timeS;
    let dropped = false;
    while (this.queue.length > 0) {
      const s = this.queue[0] as RingSegment;
      const reference = s.stamped ? newest : nowS;
      if (reference - s.timeS <= decayS) break;
      this.dropOldest();
      dropped = true;
    }
    if (dropped) this.layout();
    return dropped;
  }

  /** The time in seconds, on the wall clock, at which the oldest message expires on its own; null when it expires only when a newer stamp arrives, or the ring is empty. */
  nextWallExpiryS(decayS: number): number | null {
    const s = this.queue[0];
    return s && !s.stamped ? s.timeS + decayS : null;
  }

  /** Drops every message. The buffer stays allocated for the next ones. */
  clear(): void {
    this.queue.length = 0;
    this.live = 0;
    this.head = 0;
    this.layout();
  }

  /** The range of the colormap's quantity over the kept messages (the union of their `lo` and `hi`); null when there is none. */
  range(): [number, number] | null {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of this.queue) {
      if (s.lo < lo) lo = s.lo;
      if (s.hi > hi) hi = s.hi;
    }
    return lo <= hi ? [lo, hi] : null;
  }

  /** Sets `lo` and `hi` of every kept message from `measure` (when the quantity the colormap ranges over changes). */
  remeasure(measure: (segment: RingSegment) => [number, number]): void {
    for (const s of this.queue) [s.lo, s.hi] = measure(s);
  }

  /** The fixed-frame position of the point at `slot` of the buffer, which belongs to `segment`. */
  pointAt(segment: RingSegment, slot: number): FixedPoint {
    const a = this.array as Float32Array;
    const k = slot * RING_FLOATS;
    return apply(segment.pose, a[k] as number, a[k + 1] as number, a[k + 2] as number);
  }

  /** Frees the CPU buffers and the GPU resources. */
  dispose(): void {
    this.object.removeFromParent();
    this.geometry.dispose();
    this.table.dispose();
    this.array = null;
    this.buffer = null;
    this.ids = null;
    this.queue.length = 0;
    this.live = 0;
  }

  private dropOldest(): void {
    const s = this.queue.shift() as RingSegment;
    this.live -= s.count;
    this.evicted++;
    if (this.queue.length === 0) this.head = 0;
  }

  /** Replaces the buffer by one for `capacity` points, keeping the live messages in order from the start. */
  private resize(capacity: number): void {
    const previous = this.array;
    this.geometry.dispose();
    for (const name of ["aX", "aY", "aZ", "aValue", "aSegment"]) this.geometry.deleteAttribute(name);
    const array = new Float32Array(capacity * RING_FLOATS);
    const ids = new Uint16Array(capacity);
    let at = 0;
    if (previous) {
      for (const s of this.queue) {
        array.set(previous.subarray(s.start * RING_FLOATS, (s.start + s.count) * RING_FLOATS), at * RING_FLOATS);
        ids.fill(s.slot, at, at + s.count);
        s.start = at;
        at += s.count;
      }
      this.growths++;
    }
    this.head = at;
    this.live = at;
    const buffer = new InterleavedBuffer(array, RING_FLOATS);
    buffer.setUsage(DynamicDrawUsage);
    ["aX", "aY", "aZ", "aValue"].forEach((name, i) => this.geometry.setAttribute(name, new InterleavedBufferAttribute(buffer, 1, i)));
    const idAttribute = new BufferAttribute(ids, 1);
    idAttribute.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("aSegment", idAttribute);
    this.array = array;
    this.buffer = buffer;
    this.ids = idAttribute;
    this.capacity = capacity;
    this.applyStride();
    this.layout();
  }

  /** Sets the draw ranges: one per contiguous run of live messages, in index entries when only every `stride`-th point is drawn. */
  private layout(): void {
    const g = this.geometry;
    g.clearGroups();
    let run = 0;
    let start = -1;
    let end = -1;
    const k = this.stride;
    const flush = (): void => {
      if (start < 0 || run >= MAX_RUNS) return;
      // The index entries i with start <= i * k < end.
      const first = Math.ceil(start / k);
      const last = Math.ceil(end / k);
      if (last > first) g.addGroup(first, last - first, run++);
    };
    for (const s of this.queue) {
      if (s.count === 0) continue;
      if (s.start === end) end = s.start + s.count;
      else {
        flush();
        start = s.start;
        end = s.start + s.count;
      }
    }
    flush();
  }
}

function overlaps(s: RingSegment, start: number, count: number): boolean {
  return count > 0 && s.start < start + count && s.start + s.count > start;
}

function apply(p: Pose, x: number, y: number, z: number): FixedPoint {
  return { x: p[0] * x + p[1] * y + p[2] * z + p[3], y: p[4] * x + p[5] * y + p[6] * z + p[7], z: p[8] * x + p[9] * y + p[10] * z + p[11] };
}

/** The lowest and highest fixed-frame coordinate on `axis` (0, 1, 2 for x, y, z) of `count` points of `array` from point `start`, placed by `pose`; non-finite points are skipped. */
export function axisRange(array: Float32Array, start: number, count: number, pose: Pose, axis: 0 | 1 | 2): [number, number] {
  const r = axis * 4;
  const a = pose[r] as number;
  const b = pose[r + 1] as number;
  const c = pose[r + 2] as number;
  const t = pose[r + 3] as number;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0, k = start * RING_FLOATS; i < count; i++, k += RING_FLOATS) {
    const v = a * (array[k] as number) + b * (array[k + 1] as number) + c * (array[k + 2] as number) + t;
    if (v - v !== 0) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

const LOCAL_RAY = new Ray();
const INVERSE = new Matrix4();
const SEGMENT_MATRIX = new Matrix4();
const VP = new Matrix4();

function matrixOf(p: Pose, out: Matrix4): Matrix4 {
  return out.set(p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11], 0, 0, 0, 1);
}

/**
 * The point of the ring nearest to the camera along `ray` (in the fixed frame) within `threshold` metres of it, or null. The ray
 * is moved into each message's frame, where the points are held; the transforms are rigid, so distances are the same in both.
 */
export function pickRing(
  ring: PointRing,
  ray: Ray,
  threshold: number,
): {
  /** The message the point belongs to. */
  segment: RingSegment;
  /** The point's index in its message. */
  index: number;
  /** The distance along the ray. */
  distance: number;
  /** The index of the point in the ring's storage. */
  slot: number;
  /** The point in the fixed frame. */
  point: FixedPoint;
} | null {
  const a = ring.storage;
  if (!a) return null;
  let best: { segment: RingSegment; index: number; distance: number; slot: number } | null = null;
  for (const segment of ring.segments) {
    INVERSE.copy(matrixOf(segment.pose, SEGMENT_MATRIX)).invert();
    const tester = new RayTester(LOCAL_RAY.copy(ray).applyMatrix4(INVERSE), threshold);
    for (let i = 0, k = segment.start * RING_FLOATS; i < segment.count; i++, k += RING_FLOATS) {
      const t = tester.test(a[k] as number, a[k + 1] as number, a[k + 2] as number);
      if (t >= 0 && (best === null || t < best.distance)) best = { segment, index: i, distance: t, slot: segment.start + i };
    }
  }
  return best ? { ...best, point: ring.pointAt(best.segment, best.slot) } : null;
}

/** Calls `visit` for the first `query.limit` points of the ring that project into the box, and returns how many there are in it. */
export function boxRing(ring: PointRing, query: BoxQuery, visit: (segment: RingSegment, index: number, slot: number) => void): number {
  const a = ring.storage;
  if (!a) return 0;
  let total = 0;
  for (const segment of ring.segments) {
    const tester = new BoxTester({ ...query, viewProjection: VP.copy(query.viewProjection).multiply(matrixOf(segment.pose, SEGMENT_MATRIX)) });
    for (let i = 0, k = segment.start * RING_FLOATS; i < segment.count; i++, k += RING_FLOATS) {
      if (!tester.test(a[k] as number, a[k + 1] as number, a[k + 2] as number)) continue;
      if (total < query.limit) visit(segment, i, segment.start + i);
      total++;
    }
  }
  return total;
}
