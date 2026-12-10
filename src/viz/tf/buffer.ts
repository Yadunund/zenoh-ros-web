// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The TF buffer: a tree of frames, each with the history of the transform to its parent, and
// lookups between any two connected frames at a time. It follows tf2's semantics (BufferCore): a
// lookup returns the transform that maps points of the source frame into the target frame,
// interpolating between the samples that bracket the time, slerping rotations, and failing rather
// than extrapolating. It imports nothing but this folder, so it is usable without three.js, a
// transport or a decoder.

import { TfError, TfExtrapolationError, TfFrameNotFoundError, TfNotConnectedError } from "./errors.js";
import { createTransform, stampToSeconds, type QuaternionLike, type TfMessageLike, type Transform, type Vector3Like } from "./types.js";

/** The time that asks for the latest time at which every edge of the path has data (tf2's time 0). */
export const LATEST = 0;

/** Options of `TfBuffer`. */
export interface TfBufferOptions {
  /** How long, in seconds, the history of each dynamic edge reaches back from its newest sample. Default 10. */
  cacheDurationS?: number;
}

interface Frame {
  name: string;
  /** The parent of the newest transform; null for a root. */
  latestParent: Frame | null;
  /**
   * Dynamic history: a ring of `count` samples from slot `head` (oldest first), 8 numbers per slot
   * (stamp, translation, quaternion), with each sample's parent in `ringParents`. Its capacity
   * (`ringParents.length`) is 0 or a power of two.
   */
  ring: Float64Array;
  ringParents: (Frame | null)[];
  head: number;
  count: number;
  /** The parent of a static edge, which replaces any history; null for a dynamic edge or a root. */
  fixed: Frame | null;
  /** The static edge's translation and quaternion. */
  fixedPose: Float64Array;
  mark: number;
  markIndex: number;
  /** Position in `frameList`: the frame's slot in each target cache. */
  index: number;
}

const enum PoseState {
  Ok = 0,
  /** In another tree than the target: every frame below it is too. */
  Disconnected = 1,
  /** The direct lookup failed for another reason; frames below it are looked up directly. */
  Failed = 2,
}

const enum Status {
  Ok = 0,
  NotFound = 1,
  NotConnected = 2,
  Extrapolation = 3,
  Invalid = 4,
}

/** How many lookup targets keep a latest-time pose cache at once. */
const MAX_TARGETS = 4;

/** The latest-time poses of frames in one target frame at one buffer version, by frame index. An entry is valid while its `seen` equals `gen`. */
class TargetCache {
  gen = 0;
  version = -1;
  /** The target's parent chain loops: lookups into it go the direct way. */
  broken = false;
  used = 0;
  private cap = 0;
  /** Translation and quaternion of each frame, 7 numbers per frame. */
  pose = new Float64Array(0);
  /** The latest common time of the path from the target; Infinity for a path of static edges only. */
  poseT = new Float64Array(0);
  state = new Uint8Array(0);
  seen = new Uint32Array(0);
  /** Frames on the target's parent chain have `chainSeen` = `gen`, and `chainChild` is the next frame down the chain. */
  chainSeen = new Uint32Array(0);
  chainChild: (Frame | null)[] = [];
  /** The last lookup of each frame at a stamp other than its latest common time. */
  stampPose = new Float64Array(0);
  stampT = new Float64Array(0);
  stampOk = new Uint8Array(0);
  stampSeen = new Uint32Array(0);

  constructor(readonly target: Frame) {}

  /** Makes room for `n` frames; growing drops every entry. */
  ensure(n: number): void {
    if (n <= this.cap) return;
    const cap = Math.max(n, this.cap * 2, 16);
    this.cap = cap;
    this.pose = new Float64Array(cap * 7);
    this.poseT = new Float64Array(cap);
    this.state = new Uint8Array(cap);
    this.seen = new Uint32Array(cap);
    this.chainSeen = new Uint32Array(cap);
    this.chainChild = new Array<Frame | null>(cap).fill(null);
    this.stampPose = new Float64Array(cap * 7);
    this.stampT = new Float64Array(cap);
    this.stampOk = new Uint8Array(cap);
    this.stampSeen = new Uint32Array(cap);
  }
}

/** Longest parent chain a lookup follows; a longer one is a loop. */
const MAX_DEPTH = 1024;

/** The transform tree: it keeps the history of each dynamic edge and the static edges, and looks transforms up between any two connected frames. It has no three.js dependency. */
export class TfBuffer {
  /** How many seconds of history each dynamic edge keeps. */
  readonly cacheDurationS: number;
  /** Counts accepted transforms; a consumer compares it with the value it saw last to know whether anything changed. */
  version = 0;
  /** Counts changes of the tree's shape: a frame seen for the first time, a frame whose parent changed, `clear`. A consumer that lists frames or parents compares it with the value it saw last. */
  structureVersion = 0;
  /** Samples refused because they are older than the history the cache keeps. */
  droppedOld = 0;
  private readonly frameByName = new Map<string, Frame>();
  private readonly listeners = new Set<() => void>();
  private batch = 0;
  private changedInBatch = false;
  private markCounter = 0;

  // Scratch for lookups, so a lookup allocates nothing once the buffers are large enough.
  private edgesS = new Float64Array(7 * 16);
  private edgesT = new Float64Array(7 * 16);
  private stampsS = new Float64Array(16);
  private stampsT = new Float64Array(16);
  private readonly step = new Float64Array(7);
  private stepParent: Frame | null = null;
  private readonly accS = new Float64Array(7);
  private readonly accT = new Float64Array(7);
  private errFrame: Frame | null = null;
  private errName = "";
  private errRequested = 0;
  private errOldest = 0;
  private errNewest = 0;
  private ancestor: Frame | null = null;
  private countS = 0;
  private countT = 0;

  // Latest-time pose caches, one per recent lookup target (see `lookup`).
  private readonly frameList: Frame[] = [];
  private readonly caches: TargetCache[] = [];
  private lastCache: TargetCache | null = null;
  private cacheTick = 0;
  private readonly pending: Frame[] = [];
  /** The latest common time the last walk at `LATEST` found; Infinity for a path of static edges only. */
  private latestT = Infinity;
  private readonly direct = createTransform();

  /** Creates an empty buffer. */
  constructor(opts: TfBufferOptions = {}) {
    this.cacheDurationS = opts.cacheDurationS ?? 10;
    if (!(this.cacheDurationS > 0)) throw new RangeError("cacheDurationS must be positive");
  }

  // ---- writing -------------------------------------------------------------------------------

  /**
   * Records that `child` is at `translation`/`rotation` relative to `parent` at `stamp` (seconds).
   * A static transform replaces the edge's history and holds at every time; a dynamic transform after
   * it makes the edge dynamic again. Returns false when the sample is refused: the same frame twice, an
   * empty name, a non-finite value, a zero quaternion, or a stamp older than the cache reaches back.
   */
  setTransform(parent: string, child: string, stamp: number, translation: Vector3Like, rotation: QuaternionLike, isStatic = false): boolean {
    const ok = this.insert(canonical(parent), canonical(child), stamp, translation.x, translation.y, translation.z, rotation.x, rotation.y, rotation.z, rotation.w, isStatic);
    if (ok) this.changed();
    return ok;
  }

  /** Records every transform of a decoded `tf2_msgs/msg/TFMessage`; returns how many were accepted. */
  addMessage(message: TfMessageLike, isStatic = false): number {
    let accepted = 0;
    this.batch++;
    try {
      for (const t of message.transforms) {
        const { translation: p, rotation: q } = t.transform;
        if (this.insert(canonical(t.header.frame_id), canonical(t.child_frame_id), stampToSeconds(t.header.stamp), p.x, p.y, p.z, q.x, q.y, q.z, q.w, isStatic)) {
          accepted++;
          this.changedInBatch = true;
        }
      }
    } finally {
      if (--this.batch === 0 && this.changedInBatch) {
        this.changedInBatch = false;
        this.notify();
      }
    }
    return accepted;
  }

  /** Forgets every frame and sample (after a jump back in time, for example). */
  clear(): void {
    this.frameByName.clear();
    this.frameList.length = 0;
    this.caches.length = 0;
    this.lastCache = null;
    this.structureVersion++;
    this.version++;
    this.notify();
  }

  /** Calls `listener` after transforms were accepted (once per message). Returns the function that removes it. */
  onUpdate(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- reading -------------------------------------------------------------------------------

  /**
   * The transform that maps points of `source` into `target` at `time` (seconds; `LATEST` for the
   * latest time at which the whole path has data). The result goes into `out` when given, so repeated
   * lookups allocate nothing. Throws a `TfError`: `TfFrameNotFoundError` for a frame never seen,
   * `TfNotConnectedError` for frames in different trees, `TfExtrapolationError` for a time outside the
   * history of an edge on the path.
   *
   * Lookups into one target share a cache, emptied whenever the buffer changes: the latest-time pose
   * of each frame looked up, computed from its neighbour on the path toward the target with one edge,
   * so a frame costs one edge per version however many callers look it up. A lookup at `LATEST`, at
   * a stamp equal to the frame's latest common time, or on a path of static edges only is answered
   * from it; the last lookup of each frame at another stamp is kept too. The four most recently used
   * targets keep a cache. Results equal those of the walk through the common ancestor up to rounding.
   */
  lookup(target: string, source: string, time: number = LATEST, out: Transform = createTransform()): Transform {
    const status = this.resolve(canonical(target), canonical(source), time, out);
    if (status !== Status.Ok) throw this.error(status, canonical(target), canonical(source));
    return out;
  }

  /** As `lookup`, but returns false instead of throwing. It allocates nothing, on success or failure. */
  tryLookup(target: string, source: string, time: number, out: Transform): boolean {
    return this.resolve(canonical(target), canonical(source), time, out, false, true) === Status.Ok;
  }

  /** Whether `lookup` would succeed. Allocates nothing. */
  canTransform(target: string, source: string, time: number = LATEST): boolean {
    return this.resolve(canonical(target), canonical(source), time, SCRATCH_OUT, false, true) === Status.Ok;
  }

  /**
   * The newest time at which every dynamic edge between the frames has data: the smallest of their
   * newest stamps; 0 when the whole path is static. Throws as `lookup` does for unknown or unconnected frames.
   */
  latestCommonTime(target: string, source: string): number {
    const status = this.resolve(canonical(target), canonical(source), LATEST, SCRATCH_OUT, true);
    if (status !== Status.Ok) throw this.error(status, canonical(target), canonical(source));
    return SCRATCH_OUT.stamp;
  }

  /** True when the frame has been seen as a parent or a child. */
  hasFrame(name: string): boolean {
    return this.frameByName.has(canonical(name));
  }

  /** Every frame name seen, in the order they first appeared. */
  frames(): string[] {
    return [...this.frameByName.keys()];
  }

  /** The parent of a frame as of its newest transform, or null for a root or an unknown frame. */
  parentOf(name: string): string | null {
    return this.frameByName.get(canonical(name))?.latestParent?.name ?? null;
  }

  /** Whether the edge from `name` to its parent is static. */
  isStatic(name: string): boolean {
    return this.frameByName.get(canonical(name))?.fixed != null;
  }

  /** The edges as of their newest transforms. */
  edges(): {
    /** The parent frame. */
    parent: string;
    /** The child frame. */
    child: string;
    /** True when the edge comes from `/tf_static`. */
    isStatic: boolean;
  }[] {
    const out: { parent: string; child: string; isStatic: boolean }[] = [];
    for (const f of this.frameByName.values()) if (f.latestParent) out.push({ parent: f.latestParent.name, child: f.name, isStatic: f.fixed !== null });
    return out;
  }

  /** The stamps of the oldest and newest dynamic samples of the edge from `name` to its parent; null for a static edge, a root or an unknown frame. */
  history(name: string): {
    /** Stamp of the oldest sample, in seconds. */
    oldest: number;
    /** Stamp of the newest sample, in seconds. */
    newest: number;
    /** The number of samples kept. */
    samples: number;
  } | null {
    const f = this.frameByName.get(canonical(name));
    if (!f || f.fixed || f.count === 0) return null;
    return { oldest: f.ring[f.head * 8]!, newest: newestStamp(f), samples: f.count };
  }

  // ---- internals: insertion ------------------------------------------------------------------

  private changed(): void {
    if (this.batch > 0) {
      this.changedInBatch = true;
      return;
    }
    this.notify();
  }

  private notify(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  private frame(name: string): Frame {
    let f = this.frameByName.get(name);
    if (!f) {
      f = {
        name,
        latestParent: null,
        ring: NO_SAMPLES,
        ringParents: [],
        head: 0,
        count: 0,
        fixed: null,
        fixedPose: NO_SAMPLES,
        mark: 0,
        markIndex: 0,
        index: this.frameList.length,
      };
      this.frameByName.set(name, f);
      this.frameList.push(f);
      this.structureVersion++;
    }
    return f;
  }

  private insert(parentName: string, childName: string, stamp: number, tx: number, ty: number, tz: number, qx: number, qy: number, qz: number, qw: number, isStatic: boolean): boolean {
    if (parentName === "" || childName === "" || parentName === childName) return false;
    if (!Number.isFinite(stamp) || !Number.isFinite(tx + ty + tz + qx + qy + qz + qw)) return false;
    const norm = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
    if (norm < 1e-9) return false;
    // A child mostly keeps its parent: comparing the name saves the second map lookup.
    let child = this.frameByName.get(childName);
    const known = child?.latestParent;
    const parent = known && known.name === parentName ? known : this.frame(parentName);
    child ??= this.frame(childName);
    if (isStatic) {
      child.count = 0;
      child.head = 0;
      if (child.fixedPose.length === 0) child.fixedPose = new Float64Array(7);
      const f = child.fixedPose;
      f[0] = tx;
      f[1] = ty;
      f[2] = tz;
      f[3] = qx / norm;
      f[4] = qy / norm;
      f[5] = qz / norm;
      f[6] = qw / norm;
      child.fixed = parent;
      if (child.latestParent !== parent) {
        child.latestParent = parent;
        this.structureVersion++;
      }
      return true;
    }
    child.fixed = null;
    const keep = this.cacheDurationS;
    if (child.count > 0) {
      const newest = newestStamp(child);
      if (stamp < newest - keep) {
        this.droppedOld++;
        return false;
      }
      // Expired samples go first, so a full ring takes the new one without growing.
      this.prune(child, (stamp > newest ? stamp : newest) - keep);
    }
    let ring = child.ring;
    let mask = child.ringParents.length - 1;
    const head = child.head;
    const count = child.count;
    // Samples mostly arrive in order; an out-of-order one is inserted at its place, an equal stamp replaces.
    let k = count;
    while (k > 0 && ring[((head + k - 1) & mask) * 8]! > stamp) k--;
    let slot: number;
    if (k > 0 && ring[((head + k - 1) & mask) * 8] === stamp) {
      slot = (head + k - 1) & mask;
    } else {
      if (count === child.ringParents.length) {
        grow(child);
        ring = child.ring;
        mask = child.ringParents.length - 1;
      }
      const h = child.head;
      for (let j = count; j > k; j--) {
        const to = (h + j) & mask;
        const from = (h + j - 1) & mask;
        ring.copyWithin(to * 8, from * 8, from * 8 + 8);
        child.ringParents[to] = child.ringParents[from] as Frame;
      }
      slot = (h + k) & mask;
      child.count = count + 1;
    }
    const o = slot * 8;
    ring[o] = stamp;
    ring[o + 1] = tx;
    ring[o + 2] = ty;
    ring[o + 3] = tz;
    ring[o + 4] = qx / norm;
    ring[o + 5] = qy / norm;
    ring[o + 6] = qz / norm;
    ring[o + 7] = qw / norm;
    child.ringParents[slot] = parent;
    const newestParent = child.ringParents[(child.head + child.count - 1) & mask] as Frame;
    if (child.latestParent !== newestParent) {
      child.latestParent = newestParent;
      this.structureVersion++;
    }
    this.prune(child, newestStamp(child) - keep);
    return true;
  }

  /** Drops the samples older than `horizon`, keeping at least the newest. */
  private prune(f: Frame, horizon: number): void {
    const ring = f.ring;
    const mask = f.ringParents.length - 1;
    while (f.count > 1 && ring[f.head * 8]! < horizon) {
      f.head = (f.head + 1) & mask;
      f.count--;
    }
  }

  // ---- internals: lookup ---------------------------------------------------------------------

  private error(status: Status, target: string, source: string): TfError {
    switch (status) {
      case Status.NotFound:
        return new TfFrameNotFoundError(this.errName);
      case Status.Extrapolation:
        return new TfExtrapolationError(this.errFrame?.name ?? "", this.errRequested, this.errOldest, this.errNewest);
      case Status.Invalid:
        return new TfError(`invalid time ${this.errRequested}`);
      default:
        return new TfNotConnectedError(target, source, this.errName || "no common ancestor");
    }
  }

  /** Walks the newest parents from `source` to its root, marking each frame, then from `target` until a marked frame: the common ancestor. */
  private findAncestor(target: Frame, source: Frame): boolean {
    const mark = ++this.markCounter;
    let f: Frame | null = source;
    for (let i = 0; f; i++) {
      if (i >= MAX_DEPTH) {
        this.errName = "the parent chain loops";
        return false;
      }
      f.mark = mark;
      f = f.latestParent;
    }
    f = target;
    for (let i = 0; f && i < MAX_DEPTH; i++) {
      if (f.mark === mark) {
        this.ancestor = f;
        return true;
      }
      f = f.latestParent;
    }
    this.errName = "no common ancestor";
    return false;
  }

  /**
   * Evaluates the edge from `f` to its parent at `t` (or at its newest sample when `latest`) into
   * `step`, and its parent into `stepParent`. A frame with no parent is a root.
   */
  private edgeAt(f: Frame, t: number, latest: boolean): Status {
    const step = this.step;
    if (f.fixed) {
      this.stepParent = f.fixed;
      step.set(f.fixedPose);
      return Status.Ok;
    }
    const count = f.count;
    if (count === 0) {
      this.stepParent = null;
      return Status.Ok;
    }
    const ring = f.ring;
    const parents = f.ringParents;
    const mask = parents.length - 1;
    const head = f.head;
    const lastSlot = (head + count - 1) & mask;
    if (latest) {
      this.stepParent = parents[lastSlot] as Frame;
      loadSlot(step, ring, lastSlot);
      return Status.Ok;
    }
    const first = ring[head * 8]!;
    const last = ring[lastSlot * 8]!;
    if (t < first || t > last) {
      this.errFrame = f;
      this.errRequested = t;
      this.errOldest = first;
      this.errNewest = last;
      return Status.Extrapolation;
    }
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ring[((head + mid) & mask) * 8]! >= t) hi = mid;
      else lo = mid + 1;
    }
    const b = (head + lo) & mask;
    const bStamp = ring[b * 8]!;
    if (bStamp === t || lo === 0) {
      this.stepParent = parents[b] as Frame;
      loadSlot(step, ring, b);
      return Status.Ok;
    }
    const a = (head + lo - 1) & mask;
    const aStamp = ring[a * 8]!;
    if (parents[a] !== parents[b]) {
      // The parent changed between the samples: there is nothing to interpolate, so the nearer one holds.
      const nearer = t - aStamp <= bStamp - t ? a : b;
      this.stepParent = parents[nearer] as Frame;
      loadSlot(step, ring, nearer);
      return Status.Ok;
    }
    const alpha = (t - aStamp) / (bStamp - aStamp);
    this.stepParent = parents[b] as Frame;
    const ao = a * 8;
    const bo = b * 8;
    step[0] = ring[ao + 1]! + (ring[bo + 1]! - ring[ao + 1]!) * alpha;
    step[1] = ring[ao + 2]! + (ring[bo + 2]! - ring[ao + 2]!) * alpha;
    step[2] = ring[ao + 3]! + (ring[bo + 3]! - ring[ao + 3]!) * alpha;
    slerp(step, ring, ao + 4, bo + 4, alpha);
    return Status.Ok;
  }

  /**
   * Collects the edges from `start` up to `stop` into `edges` (7 numbers each: translation, then
   * quaternion) and the newest stamp of each dynamic edge (Infinity for a static one) into `stamps`.
   * Returns the number of edges, or a negative Status.
   */
  private walk(start: Frame, stop: Frame, t: number, latest: boolean, side: 0 | 1): number {
    let n = 0;
    let cur = start;
    while (cur !== stop) {
      if (n >= MAX_DEPTH) {
        this.errName = "the parent chain loops";
        return -Status.NotConnected;
      }
      const st = this.edgeAt(cur, t, latest);
      if (st !== Status.Ok) return -st;
      const parent = this.stepParent;
      if (parent === null) {
        this.errName = "the path to the common ancestor changed with time";
        return -Status.NotConnected;
      }
      let edges = side === 0 ? this.edgesS : this.edgesT;
      let stamps = side === 0 ? this.stampsS : this.stampsT;
      if ((n + 1) * 7 > edges.length) {
        const grown = new Float64Array(edges.length * 2);
        grown.set(edges);
        const grownStamps = new Float64Array(stamps.length * 2);
        grownStamps.set(stamps);
        if (side === 0) {
          this.edgesS = edges = grown;
          this.stampsS = stamps = grownStamps;
        } else {
          this.edgesT = edges = grown;
          this.stampsT = stamps = grownStamps;
        }
      }
      edges.set(this.step, n * 7);
      stamps[n] = cur.fixed ? Infinity : latest ? newestStamp(cur) : t;
      cur = parent;
      n++;
    }
    return n;
  }

  /** Both walks at one time; false with `errFrame` or `errName` set on failure. */
  private walkBoth(target: Frame, source: Frame, ancestor: Frame, t: number, latest: boolean): Status {
    const s = this.walk(source, ancestor, t, latest, 0);
    if (s < 0) return -s as Status;
    const g = this.walk(target, ancestor, t, latest, 1);
    if (g < 0) return -g as Status;
    this.countS = s;
    this.countT = g;
    return Status.Ok;
  }

  /**
   * Resolves a lookup through the cache where it can answer, otherwise by the walk. `quiet` callers
   * do not read the error details, so a failure the cache already knows returns without the walk.
   * `timeOnly` stops after the latest common time is known (`out.stamp`).
   */
  private resolve(target: string, source: string, time: number, out: Transform, timeOnly = false, quiet = false): Status {
    const tf = this.frameByName.get(target);
    if (!tf) {
      this.errName = target;
      return Status.NotFound;
    }
    const sf = this.frameByName.get(source);
    if (!sf) {
      this.errName = source;
      return Status.NotFound;
    }
    if (!(time >= 0)) {
      this.errRequested = time;
      return Status.Invalid;
    }
    if (tf === sf) {
      setIdentity(out, time);
      return Status.Ok;
    }
    const c = this.cacheFor(tf);
    if (c.broken) return this.resolveDirect(tf, sf, time, out, timeOnly);
    const i = sf.index;
    const state = this.poseOf(c, sf);
    if (state === PoseState.Ok) {
      const pt = c.poseT[i]!;
      if (time === LATEST || time === pt || pt === Infinity) {
        if (!timeOnly) loadPose(out, c.pose, i * 7);
        out.stamp = time === LATEST ? (pt === Infinity ? 0 : pt) : time;
        return Status.Ok;
      }
    } else if (quiet && state === PoseState.Disconnected) {
      return Status.NotConnected;
    }
    if (time === LATEST || timeOnly) return this.resolveDirect(tf, sf, time, out, timeOnly);
    if (c.stampSeen[i] === c.gen && c.stampT[i] === time && (c.stampOk[i] === 1 || quiet)) {
      if (c.stampOk[i] !== 1) return Status.Extrapolation;
      loadPose(out, c.stampPose, i * 7);
      out.stamp = time;
      return Status.Ok;
    }
    const st = this.resolveDirect(tf, sf, time, out, false);
    c.stampSeen[i] = c.gen;
    c.stampT[i] = time;
    c.stampOk[i] = st === Status.Ok ? 1 : 0;
    if (st === Status.Ok) storePose(c.stampPose, i * 7, out);
    return st;
  }

  /** The cache of `target`, current with the buffer's version. */
  private cacheFor(target: Frame): TargetCache {
    let c = this.lastCache;
    if (c === null || c.target !== target) {
      c = null;
      for (const k of this.caches) if (k.target === target) c = k;
      if (c === null) {
        if (this.caches.length >= MAX_TARGETS) {
          let lru = 0;
          for (let k = 1; k < this.caches.length; k++) if ((this.caches[k] as TargetCache).used < (this.caches[lru] as TargetCache).used) lru = k;
          this.caches.splice(lru, 1);
        }
        c = new TargetCache(target);
        this.caches.push(c);
      }
      this.lastCache = c;
      c.used = ++this.cacheTick;
    }
    if (c.version !== this.version) this.restart(c);
    return c;
  }

  /** Empties a cache for the buffer's version and marks the target's parent chain. */
  private restart(c: TargetCache): void {
    c.version = this.version;
    c.ensure(this.frameList.length);
    const gen = ++c.gen;
    let child: Frame | null = null;
    let f: Frame | null = c.target;
    for (let n = 0; f && n < MAX_DEPTH; n++) {
      if (c.chainSeen[f.index] === gen) break;
      c.chainSeen[f.index] = gen;
      c.chainChild[f.index] = child;
      child = f;
      f = f.latestParent;
    }
    c.broken = f !== null;
    const i = c.target.index;
    const p = c.pose;
    p.fill(0, i * 7, i * 7 + 6);
    p[i * 7 + 6] = 1;
    c.poseT[i] = Infinity;
    c.state[i] = PoseState.Ok;
    c.seen[i] = gen;
  }

  /**
   * The latest-time pose of `f` in the cache's target. A frame's neighbour toward the target is its
   * child on the target's parent chain when it is on that chain, and its parent otherwise; the frames
   * between `f` and the nearest solved frame are solved in order from the solved one.
   */
  private poseOf(c: TargetCache, f: Frame): PoseState {
    const gen = c.gen;
    if (c.seen[f.index] === gen) return c.state[f.index] as PoseState;
    const pending = this.pending;
    pending.length = 0;
    let cur: Frame = f;
    while (c.seen[cur.index] !== gen) {
      if (pending.length >= MAX_DEPTH) {
        // A parent loop away from the target: each of these frames gets the walk's answer.
        for (const x of pending) if (c.seen[x.index] !== gen) this.solveDirect(c, x);
        pending.length = 0;
        return c.state[f.index] as PoseState;
      }
      pending.push(cur);
      const next: Frame | null = c.chainSeen[cur.index] === gen ? (c.chainChild[cur.index] as Frame | null) : cur.latestParent;
      if (next === null) {
        c.seen[cur.index] = gen;
        c.state[cur.index] = PoseState.Disconnected;
        break;
      }
      cur = next;
    }
    for (let k = pending.length - 1; k >= 0; k--) {
      const x = pending[k] as Frame;
      if (c.seen[x.index] !== gen) this.solveFromNeighbour(c, x);
    }
    pending.length = 0;
    return c.state[f.index] as PoseState;
  }

  /** Solves `x` from its neighbour toward the target, which is solved already. */
  private solveFromNeighbour(c: TargetCache, x: Frame): void {
    const xi = x.index;
    const up = c.chainSeen[xi] === c.gen;
    const p = (up ? c.chainChild[xi] : x.latestParent) as Frame;
    const pi = p.index;
    c.seen[xi] = c.gen;
    const ps = c.state[pi] as PoseState;
    if (ps !== PoseState.Ok) {
      if (ps === PoseState.Disconnected) c.state[xi] = PoseState.Disconnected;
      else this.solveDirect(c, x);
      return;
    }
    // Up the target's chain the edge is the neighbour's own (from p to its parent x), inverted.
    const e = up ? p : x;
    const fixed = e.fixed !== null;
    const newest = fixed ? Infinity : newestStamp(e);
    const pt = c.poseT[pi]!;
    const t = newest < pt ? newest : pt;
    // The latest common time of x's path is earlier than p's, so p's pose does not apply.
    if (t !== pt) return this.solveDirect(c, x);
    const step = this.step;
    if (fixed) step.set(e.fixedPose);
    else if (t === newest) loadSlot(step, e.ring, (e.head + e.count - 1) & (e.ringParents.length - 1));
    else if (this.edgeAt(e, t, false) !== Status.Ok || this.stepParent !== (up ? x : p)) return this.solveDirect(c, x);
    if (up) composeInverse(c.pose, xi * 7, pi * 7, step);
    else composeForward(c.pose, xi * 7, pi * 7, step);
    c.poseT[xi] = t;
    c.state[xi] = PoseState.Ok;
  }

  /** Solves `x` by the walk from the target. */
  private solveDirect(c: TargetCache, x: Frame): void {
    const d = this.direct;
    const xi = x.index;
    c.seen[xi] = c.gen;
    if (this.resolveDirect(c.target, x, LATEST, d, false) === Status.Ok) {
      storePose(c.pose, xi * 7, d);
      c.poseT[xi] = this.latestT;
      c.state[xi] = PoseState.Ok;
    } else c.state[xi] = PoseState.Failed;
  }

  /** The lookup by walking both frames' parent chains to their common ancestor. */
  private resolveDirect(tf: Frame, sf: Frame, time: number, out: Transform, timeOnly: boolean): Status {
    if (tf === sf) {
      setIdentity(out, time);
      return Status.Ok;
    }
    this.errName = "";
    if (!this.findAncestor(tf, sf)) return Status.NotConnected;
    const ancestor = this.ancestor as Frame;
    let stamp = time;
    let st: Status;
    if (time === LATEST) {
      st = this.walkBoth(tf, sf, ancestor, 0, true);
      if (st !== Status.Ok) return st;
      let newest = Infinity;
      for (let i = 0; i < this.countS; i++) if (this.stampsS[i]! < newest) newest = this.stampsS[i]!;
      for (let i = 0; i < this.countT; i++) if (this.stampsT[i]! < newest) newest = this.stampsT[i]!;
      this.latestT = newest;
      if (newest === Infinity) {
        stamp = 0;
      } else {
        stamp = newest;
        if (timeOnly) {
          out.stamp = stamp;
          return Status.Ok;
        }
        st = this.walkBoth(tf, sf, ancestor, newest, false);
        if (st !== Status.Ok) return st;
      }
    } else {
      st = this.walkBoth(tf, sf, ancestor, time, false);
      if (st !== Status.Ok) return st;
    }
    this.compose(out);
    out.stamp = stamp;
    return Status.Ok;
  }

  /** `out` = inverse(target to ancestor) composed with (source to ancestor). */
  private compose(out: Transform): void {
    accumulate(this.accS, this.edgesS, this.countS);
    accumulate(this.accT, this.edgesT, this.countT);
    const s = this.accS;
    const t = this.accT;
    // inverse of (tt, qt) is (-R(qt^-1) tt, qt^-1); result = (R(qt^-1) (ts - tt), qt^-1 * qs).
    const iqx = -t[3]!;
    const iqy = -t[4]!;
    const iqz = -t[5]!;
    const iqw = t[6]!;
    const dx = s[0]! - t[0]!;
    const dy = s[1]! - t[1]!;
    const dz = s[2]! - t[2]!;
    const cx = iqy * dz - iqz * dy;
    const cy = iqz * dx - iqx * dz;
    const cz = iqx * dy - iqy * dx;
    const tx = dx + 2 * (iqw * cx + iqy * cz - iqz * cy);
    const ty = dy + 2 * (iqw * cy + iqz * cx - iqx * cz);
    const tz = dz + 2 * (iqw * cz + iqx * cy - iqy * cx);
    const qx = iqw * s[3]! + iqx * s[6]! + iqy * s[5]! - iqz * s[4]!;
    const qy = iqw * s[4]! - iqx * s[5]! + iqy * s[6]! + iqz * s[3]!;
    const qz = iqw * s[5]! + iqx * s[4]! - iqy * s[3]! + iqz * s[6]!;
    const qw = iqw * s[6]! - iqx * s[3]! - iqy * s[4]! - iqz * s[5]!;
    const n = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) || 1;
    out.translation.x = tx;
    out.translation.y = ty;
    out.translation.z = tz;
    out.rotation.x = qx / n;
    out.rotation.y = qy / n;
    out.rotation.z = qz / n;
    out.rotation.w = qw / n;
  }
}

const SCRATCH_OUT: Transform = createTransform();

function canonical(name: string): string {
  return name.charCodeAt(0) === 47 ? name.slice(1) : name;
}

function setIdentity(out: Transform, stamp: number): void {
  out.translation.x = 0;
  out.translation.y = 0;
  out.translation.z = 0;
  out.rotation.x = 0;
  out.rotation.y = 0;
  out.rotation.z = 0;
  out.rotation.w = 1;
  out.stamp = stamp;
}

function loadPose(out: Transform, p: Float64Array, o: number): void {
  out.translation.x = p[o]!;
  out.translation.y = p[o + 1]!;
  out.translation.z = p[o + 2]!;
  out.rotation.x = p[o + 3]!;
  out.rotation.y = p[o + 4]!;
  out.rotation.z = p[o + 5]!;
  out.rotation.w = p[o + 6]!;
}

function storePose(p: Float64Array, o: number, t: Transform): void {
  p[o] = t.translation.x;
  p[o + 1] = t.translation.y;
  p[o + 2] = t.translation.z;
  p[o + 3] = t.rotation.x;
  p[o + 4] = t.rotation.y;
  p[o + 5] = t.rotation.z;
  p[o + 6] = t.rotation.w;
}

/** p[d..] = p[a..] composed with e: translation a.t + R(a.q) e.t, rotation a.q * e.q. */
function composeForward(p: Float64Array, d: number, a: number, e: Float64Array): void {
  const ax = p[a + 3]!;
  const ay = p[a + 4]!;
  const az = p[a + 5]!;
  const aw = p[a + 6]!;
  const vx = e[0]!;
  const vy = e[1]!;
  const vz = e[2]!;
  const cx = ay * vz - az * vy;
  const cy = az * vx - ax * vz;
  const cz = ax * vy - ay * vx;
  p[d] = p[a]! + vx + 2 * (aw * cx + ay * cz - az * cy);
  p[d + 1] = p[a + 1]! + vy + 2 * (aw * cy + az * cx - ax * cz);
  p[d + 2] = p[a + 2]! + vz + 2 * (aw * cz + ax * cy - ay * cx);
  setProduct(p, d, ax, ay, az, aw, e[3]!, e[4]!, e[5]!, e[6]!);
}

/** p[d..] = p[a..] composed with the inverse of e: rotation a.q * conj(e.q), translation a.t - R(that rotation) e.t. */
function composeInverse(p: Float64Array, d: number, a: number, e: Float64Array): void {
  setProduct(p, d, p[a + 3]!, p[a + 4]!, p[a + 5]!, p[a + 6]!, -e[3]!, -e[4]!, -e[5]!, e[6]!);
  const qx = p[d + 3]!;
  const qy = p[d + 4]!;
  const qz = p[d + 5]!;
  const qw = p[d + 6]!;
  const vx = e[0]!;
  const vy = e[1]!;
  const vz = e[2]!;
  const cx = qy * vz - qz * vy;
  const cy = qz * vx - qx * vz;
  const cz = qx * vy - qy * vx;
  p[d] = p[a]! - (vx + 2 * (qw * cx + qy * cz - qz * cy));
  p[d + 1] = p[a + 1]! - (vy + 2 * (qw * cy + qz * cx - qx * cz));
  p[d + 2] = p[a + 2]! - (vz + 2 * (qw * cz + qx * cy - qy * cx));
}

/** dst[o + 3..o + 6] = (ax, ay, az, aw) * (bx, by, bz, bw), normalised. */
function setProduct(dst: Float64Array, o: number, ax: number, ay: number, az: number, aw: number, bx: number, by: number, bz: number, bw: number): void {
  const x = aw * bx + ax * bw + ay * bz - az * by;
  const y = aw * by - ax * bz + ay * bw + az * bx;
  const z = aw * bz + ax * by - ay * bx + az * bw;
  const w = aw * bw - ax * bx - ay * by - az * bz;
  const n = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
  dst[o + 3] = x / n;
  dst[o + 4] = y / n;
  dst[o + 5] = z / n;
  dst[o + 6] = w / n;
}

const NO_SAMPLES = new Float64Array(0);

/** The stamp of the newest sample of a frame with a dynamic history. */
function newestStamp(f: Frame): number {
  return f.ring[((f.head + f.count - 1) & (f.ringParents.length - 1)) * 8]!;
}

/** Doubles a frame's ring (16 slots at first), oldest sample at slot 0. */
function grow(f: Frame): void {
  const cap = f.ringParents.length;
  const next = Math.max(16, cap * 2);
  const ring = new Float64Array(next * 8);
  const parents = new Array<Frame | null>(next).fill(null);
  for (let k = 0; k < f.count; k++) {
    const from = (f.head + k) & (cap - 1);
    ring.set(f.ring.subarray(from * 8, from * 8 + 8), k * 8);
    parents[k] = f.ringParents[from] as Frame;
  }
  f.ring = ring;
  f.ringParents = parents;
  f.head = 0;
}

/** The translation and quaternion of ring slot `slot` into dst[0..6]. */
function loadSlot(dst: Float64Array, ring: Float64Array, slot: number): void {
  const o = slot * 8;
  dst[0] = ring[o + 1]!;
  dst[1] = ring[o + 2]!;
  dst[2] = ring[o + 3]!;
  dst[3] = ring[o + 4]!;
  dst[4] = ring[o + 5]!;
  dst[5] = ring[o + 6]!;
  dst[6] = ring[o + 7]!;
}

/** Shortest-path spherical interpolation of the quaternions at q[a..a+3] and q[b..b+3] into dst[3..6]. */
function slerp(dst: Float64Array, q: Float64Array, a: number, b: number, alpha: number): void {
  const ax = q[a]!;
  const ay = q[a + 1]!;
  const az = q[a + 2]!;
  const aw = q[a + 3]!;
  let bx = q[b]!;
  let by = q[b + 1]!;
  let bz = q[b + 2]!;
  let bw = q[b + 3]!;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let wa: number;
  let wb: number;
  if (dot > 0.9995) {
    wa = 1 - alpha;
    wb = alpha;
  } else {
    const theta = Math.acos(dot);
    const sin = Math.sin(theta);
    wa = Math.sin((1 - alpha) * theta) / sin;
    wb = Math.sin(alpha * theta) / sin;
  }
  const x = wa * ax + wb * bx;
  const y = wa * ay + wb * by;
  const z = wa * az + wb * bz;
  const w = wa * aw + wb * bw;
  const n = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
  dst[3] = x / n;
  dst[4] = y / n;
  dst[5] = z / n;
  dst[6] = w / n;
}

/** Composes `count` edges, each from a frame to its parent, into the transform from the first frame to the last parent. */
function accumulate(acc: Float64Array, edges: Float64Array, count: number): void {
  acc[0] = 0;
  acc[1] = 0;
  acc[2] = 0;
  acc[3] = 0;
  acc[4] = 0;
  acc[5] = 0;
  acc[6] = 1;
  for (let k = 0; k < count; k++) {
    const o = k * 7;
    const ex = edges[o + 3]!;
    const ey = edges[o + 4]!;
    const ez = edges[o + 5]!;
    const ew = edges[o + 6]!;
    // translation = e.t + R(e.q) acc.t
    const vx: number = acc[0]!;
    const vy: number = acc[1]!;
    const vz: number = acc[2]!;
    const cx = ey * vz - ez * vy;
    const cy = ez * vx - ex * vz;
    const cz = ex * vy - ey * vx;
    acc[0] = edges[o]! + vx + 2 * (ew * cx + ey * cz - ez * cy);
    acc[1] = edges[o + 1]! + vy + 2 * (ew * cy + ez * cx - ex * cz);
    acc[2] = edges[o + 2]! + vz + 2 * (ew * cz + ex * cy - ey * cx);
    // rotation = e.q * acc.q
    const ax: number = acc[3]!;
    const ay: number = acc[4]!;
    const az: number = acc[5]!;
    const aw: number = acc[6]!;
    acc[3] = ew * ax + ex * aw + ey * az - ez * ay;
    acc[4] = ew * ay - ex * az + ey * aw + ez * ax;
    acc[5] = ew * az + ex * ay - ey * ax + ez * aw;
    acc[6] = ew * aw - ex * ax - ey * ay - ez * az;
  }
}
