// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Group, Matrix4, Quaternion, Vector3, type Intersection, type Object3D, type Ray } from "three";
import type { StandardMessages } from "../../../ros/index.js";
import type { RosSubscription } from "../../../ros/index.js";
import type { DisplayContext, FrameInfo } from "../../display.js";
import { ObjectDisplay } from "../../object-display.js";
import { BoxTester, type BoxQuery, type DisplayBoxPick, type DisplayPick, type PickDetails } from "../../pick.js";
import { MessageStats, type DisplayStats } from "../../stats.js";
import { createTransform, LATEST } from "../../tf/index.js";
import { MergedLines } from "./merged-lines.js";
import { MergedText } from "./merged-text.js";
import { copyMarker, emptyMarker, MarkerReader } from "./marker-reader.js";
import { MeshLoader, type Fetch } from "./mesh-loader.js";
import { BatchSet, createVisual, MarkerType, multiplyAffine, type Marker, type MarkerOwner, type Visual, type VisualHost } from "./visuals.js";

type MarkerArray = StandardMessages["visualization_msgs/msg/MarkerArray"];

export const MarkerAction = { ADD: 0, MODIFY: 0, DELETE: 2, DELETEALL: 3 } as const;

/** Options of the `marker` and `marker-array` displays. */
export interface MarkerOptions {
  /** The topic of `Marker` or `MarkerArray` messages. */
  topic?: string | null;
  /** Where `package://pkg/path` and `file://` mesh resources are served over HTTP: `<meshBaseUrl>/pkg/path`. Without it only http(s) URLs load and other meshes show a placeholder. */
  meshBaseUrl?: string | null;
  /** Only markers of these namespaces are shown; every namespace by default. */
  namespaces?: string[] | null;
  /** Multiplies the opacity of every marker, from 0 to 1. Default 1. Changing it restyles the markers on screen without a new message. */
  alpha?: number;
  /** Replaces the colour of every marker (its points, and its per-point colours, included) with this 0xRRGGBB; each marker keeps its own alpha. Default none. `null` removes it. */
  color?: number | null;
  /** Replaces `fetch` for meshes (main-thread mode only: a function cannot be sent to a Worker). */
  fetch?: Fetch;
}

interface Entry {
  ns: string;
  id: number;
  visual: Visual;
  /** The identity the visual reports to picks; its `type` follows the marker's. */
  owner: MarkerOwner;
  frameId: string;
  stampS: number;
  frameLocked: boolean;
  pose: Matrix4;
  /** The time (the frame clock's, milliseconds) at which the marker expires; Infinity for none. */
  expiresMs: number;
  /** A copy of the marker as it arrived (owned by the entry and reused), restyled when `alpha` or `color` change. */
  last: Marker;
  /** The marker changed since it was last placed. */
  dirty: boolean;
  /** A marker that is not frame locked stays where its transform put it; this says that has happened. */
  resolved: boolean;
}

const base = new Matrix4();
const frameM = new Matrix4();
const position = new Vector3();
const rotation = new Quaternion();
const ONE = new Vector3(1, 1, 1);
/** The frame matrix of markers in the fixed frame; their base is their pose. */
const IDENTITY = new Matrix4();

/**
 * RViz's Marker and MarkerArray displays. Markers are keyed by namespace and id; a message adds,
 * modifies, deletes (`DELETE`) or clears everything (`DELETEALL`). Each marker has its own frame:
 * a frame-locked marker follows its frame as TF changes, any other marker is placed when its
 * transform is available and stays. A marker with a lifetime is removed when it runs out, even
 * with no messages arriving (the display asks the host for a frame at that time). All of the types
 * are drawn (see `visuals.ts`); cubes, spheres, cylinders and arrows of any number of markers go
 * to shared instanced batches, line markers to one instanced mesh of segments (two when some are
 * translucent) and text markers to one glyph batch, so a thousand cubes, lines or labels are one draw
 * call each. A marker is written to the GPU buffers once per frame, when the frame places it.
 */
export class MarkerDisplay extends ObjectDisplay {
  /** True: frame-locked markers follow their frames as TF changes. */
  readonly followsTf = true;
  private options: MarkerOptions;
  private readonly root = new Group();
  private readonly byNamespace = new Map<string, Map<number, Entry>>();
  private readonly host: VisualHost;
  private readonly resolve: { meshBaseUrl: string | null };
  private readonly batches: BatchSet;
  private readonly transform = createTransform();
  private subscription: RosSubscription | null = null;
  private readonly reader = new MarkerReader();
  private readonly counters = new MessageStats();
  private seenVersion = -1;
  private seenFixed = "";
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextExpiryMs = Infinity;
  /** The earliest expiry of any marker. */
  private minExpiryMs = Infinity;
  /** Markers drawn. */
  count = 0;

  /** Creates the display: `marker` takes `Marker` messages and `marker-array` takes `MarkerArray` messages. `now` is the clock, in milliseconds, that lifetimes run on. */
  constructor(
    type: "marker" | "marker-array",
    options: MarkerOptions = {},
    private readonly now: () => number = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  ) {
    super(type);
    this.options = { ...options };
    this.topic = options.topic ?? null;
    this.batches = new BatchSet(this.root);
    this.resolve = { meshBaseUrl: options.meshBaseUrl ?? null };
    this.host = {
      root: this.root,
      batches: this.batches,
      lines: new MergedLines(this.root),
      text: new MergedText(this.root),
      meshes: new MeshLoader(options.fetch),
      resolve: this.resolve,
      requestRender: () => this.context?.requestRender(),
      reportError: (e) => this.context?.reportError(e, this),
    };
    this.setObject(this.root);
  }

  override get frame(): string | null {
    return null;
  }

  protected override onAttach(context: DisplayContext): void {
    if (this.topic) this.subscribe(this.topic, context);
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.subscription?.close();
    this.subscription = null;
    if (topic && this.context) this.subscribe(topic, this.context);
  }

  /** Applies new `namespaces`, `meshBaseUrl`, `alpha` or `color` options. */
  setOptions(options: Record<string, unknown>): void {
    const before = this.options;
    this.options = { ...this.options, ...(options as MarkerOptions) };
    if ((this.options.alpha ?? 1) !== (before.alpha ?? 1) || (this.options.color ?? null) !== (before.color ?? null)) this.restyle();
    this.resolve.meshBaseUrl = this.options.meshBaseUrl ?? null;
    const only = this.options.namespaces;
    if (only) for (const ns of [...this.byNamespace.keys()]) if (!only.includes(ns)) this.removeNamespace(ns);
    this.context?.requestRender();
  }

  private subscribe(topic: string, context: DisplayContext): void {
    const node = context.node;
    if (!node) {
      context.reportError(new Error(`display "${this.type}" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    const guard = (fn: () => void): void => {
      try {
        fn();
      } catch (e) {
        context.reportError(e, this);
      }
    };
    // Raw payloads: the reader decodes each marker into one reused object (see `marker-reader.ts`).
    const array = this.type === "marker-array";
    this.subscription = node.createRawSubscription(topic, array ? "visualization_msgs/msg/MarkerArray" : "visualization_msgs/msg/Marker", (payload, info) =>
      this.handle(guard, () => this.feedPayload(payload, array), info),
    );
  }

  private handle(guard: (fn: () => void) => void, fn: () => void, info: Parameters<MessageStats["end"]>[0]): void {
    this.counters.begin();
    guard(fn);
    this.counters.end(info);
  }

  /** Names the marker whose geometry was hit. */
  describePick(hit: Intersection): PickDetails | null {
    let owner: MarkerOwner | undefined;
    const batch = hit.instanceId !== undefined ? this.batches.batchOf(hit.object) : undefined;
    if (batch) owner = batch.parts[hit.instanceId as number]?.owner;
    for (let o: Object3D | null = hit.object; o && !owner && o !== this.root; o = o.parent) owner = o.userData["marker"] as MarkerOwner | undefined;
    return owner ? markerDetails(owner) : null;
  }

  /** Tests the line and text markers (drawn by shaders the raycaster cannot read) against a ray in the fixed frame. */
  pickRay(ray: Ray, threshold: number): DisplayPick | null {
    const line = this.host.lines.pickRay(ray, threshold);
    const text = this.host.text.pickRay(ray, threshold);
    if (line?.member.owner && (!text || line.distance <= text.distance)) return { distance: line.distance, point: { x: line.x, y: line.y, z: line.z }, details: markerDetails(line.member.owner) };
    if (text?.member.owner) return { distance: text.distance, point: { x: text.point.x, y: text.point.y, z: text.point.z }, details: markerDetails(text.member.owner) };
    return null;
  }

  /** The line markers with a segment in the box and the text markers anchored in it, one hit each. */
  pickBox(query: BoxQuery): DisplayBoxPick | null {
    const tester = new BoxTester(query);
    const hits: DisplayPick[] = [];
    let total = 0;
    const visit = (owner: MarkerOwner | null, x: number, y: number, z: number): void => {
      if (!owner) return;
      total++;
      if (hits.length < query.limit) hits.push({ distance: 0, point: { x, y, z }, details: markerDetails(owner) });
    };
    this.host.lines.pickBox(tester, (m, x, y, z) => visit(m.owner, x, y, z));
    this.host.text.pickBox(tester, (m, x, y, z) => visit(m.owner, x, y, z));
    return total > 0 ? { hits, total } : null;
  }

  /** Counts of the messages handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  /** Applies a message as if it had arrived on the topic. */
  feed(message: Marker | MarkerArray): void {
    if ("markers" in message) this.feedArray(message);
    else this.feedMarker(message);
  }

  /** Applies the markers of an array. */
  feedArray(array: MarkerArray): void {
    for (const m of array.markers) this.apply(m);
    this.changed();
  }

  /** Applies one marker. */
  feedMarker(marker: Marker): void {
    this.apply(marker);
    this.changed();
  }

  /** Applies a CDR payload (with its 4-byte header) of a `MarkerArray` (`array` true) or of a `Marker`, as if it had arrived on the topic. */
  feedPayload(payload: Uint8Array, array: boolean): void {
    if (array) this.reader.readArray(payload, this.applyOne);
    else this.reader.readOne(payload, this.applyOne);
    this.changed();
  }

  private readonly applyOne = (m: Marker): void => this.apply(m);

  private changed(): void {
    this.context?.requestRender();
  }

  private apply(m: Marker): void {
    if (m.action === MarkerAction.DELETEALL) {
      this.removeAll();
      return;
    }
    const only = this.options.namespaces;
    if (only && !only.includes(m.ns)) return;
    if (m.action === MarkerAction.DELETE) {
      this.remove(m.ns, m.id);
      return;
    }
    if (m.action !== MarkerAction.ADD) return;
    let ids = this.byNamespace.get(m.ns);
    if (!ids) this.byNamespace.set(m.ns, (ids = new Map()));
    let entry = ids.get(m.id);
    if (entry && entry.visual.type !== m.type && !(m.type === MarkerType.ARROW_STRIP && entry.visual.type === MarkerType.LINE_STRIP)) {
      entry.visual.dispose();
      ids.delete(m.id);
      entry = undefined;
    }
    if (!entry) {
      const visual = createVisual(m.type, this.host);
      if (!visual) {
        this.host.reportError(new Error(`marker ${m.ns}/${m.id}: unknown type ${m.type}`));
        return;
      }
      const owner: MarkerOwner = { ns: m.ns, id: m.id, type: m.type };
      visual.tag(owner);
      entry = { ns: m.ns, id: m.id, visual, owner, frameId: "", stampS: 0, frameLocked: false, pose: new Matrix4(), expiresMs: Infinity, last: emptyMarker(), dirty: true, resolved: false };
      ids.set(m.id, entry);
    }
    copyMarker(m, entry.last);
    entry.owner.type = m.type;
    entry.visual.apply(this.styled(entry.last));
    entry.frameId = m.header.frame_id;
    entry.stampS = m.header.stamp.sec + m.header.stamp.nanosec * 1e-9;
    entry.frameLocked = m.frame_locked;
    const p = m.pose;
    entry.pose.compose(position.set(p.position.x, p.position.y, p.position.z), rotation.set(p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w).normalize(), ONE);
    const lifetime = m.lifetime.sec + m.lifetime.nanosec * 1e-9;
    entry.expiresMs = lifetime > 0 ? this.now() + lifetime * 1000 : Infinity;
    entry.resolved = false;
    entry.dirty = true;
    if (entry.expiresMs < this.minExpiryMs) {
      this.minExpiryMs = entry.expiresMs;
      this.scheduleExpiry(entry.expiresMs);
    }
  }

  /** The marker with the display's `alpha` and `color` applied; the marker itself when neither is set. */
  private styled(m: Marker): Marker {
    const a = this.options.alpha ?? 1;
    const c = this.options.color ?? null;
    if (a === 1 && c === null) return m;
    const r = c === null ? 0 : ((c >> 16) & 255) / 255;
    const g = c === null ? 0 : ((c >> 8) & 255) / 255;
    const b = c === null ? 0 : (c & 255) / 255;
    const tint = (x: Marker["color"]): Marker["color"] => (c === null ? { r: x.r, g: x.g, b: x.b, a: x.a * a } : { r, g, b, a: x.a * a });
    return { ...m, color: tint(m.color), colors: m.colors.map(tint) };
  }

  /** Draws every marker again with the current `alpha` and `color`. */
  private restyle(): void {
    for (const ids of this.byNamespace.values()) {
      for (const e of ids.values()) {
        e.visual.apply(this.styled(e.last));
        e.dirty = true;
      }
    }
  }

  private remove(ns: string, id: number): void {
    const ids = this.byNamespace.get(ns);
    const entry = ids?.get(id);
    if (!ids || !entry) return;
    entry.visual.dispose();
    ids.delete(id);
    if (ids.size === 0) this.byNamespace.delete(ns);
  }

  private removeNamespace(ns: string): void {
    const ids = this.byNamespace.get(ns);
    if (!ids) return;
    for (const e of ids.values()) e.visual.dispose();
    this.byNamespace.delete(ns);
  }

  private removeAll(): void {
    for (const ns of [...this.byNamespace.keys()]) this.removeNamespace(ns);
  }

  private scheduleExpiry(atMs: number): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.nextExpiryMs = atMs;
    this.expiryTimer = setTimeout(
      () => {
        this.expiryTimer = null;
        this.nextExpiryMs = Infinity;
        this.context?.requestRender();
      },
      Math.max(0, atMs - this.now()) + 1,
    );
  }

  override update(frame: FrameInfo): void {
    const context = this.context;
    if (!context) return;
    const now = this.now();
    if (this.minExpiryMs <= now) this.expire(now);
    const tfChanged = frame.tfVersion !== this.seenVersion;
    const fixedChanged = frame.fixedFrame !== this.seenFixed;
    this.seenVersion = frame.tfVersion;
    this.seenFixed = frame.fixedFrame;
    let n = 0;
    for (const ids of this.byNamespace.values()) {
      for (const e of ids.values()) {
        n++;
        const needs = e.dirty || fixedChanged || (tfChanged && (e.frameLocked || !e.resolved));
        if (!needs) continue;
        e.dirty = false;
        const frameMatrix = this.frameMatrix(context, frame.fixedFrame, e);
        if (!frameMatrix) {
          e.visual.setBase(null);
          continue;
        }
        e.visual.setBase(frameMatrix === IDENTITY ? e.pose : multiplyAffine(base, frameMatrix, e.pose));
      }
    }
    this.count = n;
    this.batches.flush();
    this.host.lines.flush();
    this.host.text.flush();
  }

  /** Removes the markers whose lifetime is over and schedules the next expiry. */
  private expire(now: number): void {
    let earliest = Infinity;
    for (const ids of this.byNamespace.values()) {
      for (const e of ids.values()) {
        if (e.expiresMs <= now) this.remove(e.ns, e.id);
        else if (e.expiresMs < earliest) earliest = e.expiresMs;
      }
    }
    this.minExpiryMs = earliest;
    if (earliest < Infinity) this.scheduleExpiry(earliest);
  }

  /** The matrix taking the marker's frame into the fixed frame, or null while no transform is available. */
  private frameMatrix(context: DisplayContext, fixed: string, e: Entry): Matrix4 | null {
    const frameId = e.frameId;
    if (frameId === "" || frameId === fixed) {
      e.resolved = true;
      return IDENTITY;
    }
    // Lookups of one frame repeat across markers; the buffer answers them from its per-version cache.
    const t = this.transform;
    if (e.frameLocked || e.stampS === 0 || !context.tf.tryLookup(fixed, frameId, e.stampS, t)) {
      if (!context.tf.tryLookup(fixed, frameId, LATEST, t)) return null;
    }
    e.resolved = true;
    return frameM.compose(position.set(t.translation.x, t.translation.y, t.translation.z), rotation.set(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w), ONE);
  }

  /** Counts for tests and diagnostics. */
  get inventory(): {
    /** Markers drawn. */
    markers: number;
    /** Instanced batches in use. */
    batches: number;
    /** Instances across the batches. */
    instances: number;
    /** Distinct meshes requested. */
    meshesRequested: number;
  } {
    const b = this.batches.stats;
    return { markers: this.count, batches: b.batches, instances: b.instances, meshesRequested: this.host.meshes.size };
  }

  /** The number of markers held, in a namespace or in all. */
  size(ns?: string): number {
    if (ns !== undefined) return this.byNamespace.get(ns)?.size ?? 0;
    let n = 0;
    for (const ids of this.byNamespace.values()) n += ids.size;
    return n;
  }

  protected override onDispose(): void {
    this.subscription?.close();
    this.subscription = null;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.removeAll();
    this.batches.dispose();
    this.host.lines.dispose();
    this.host.text.dispose();
    this.host.meshes.dispose();
  }
}

function markerDetails(owner: MarkerOwner): PickDetails {
  return { kind: "marker", ns: owner.ns, id: owner.id, markerType: owner.type };
}
