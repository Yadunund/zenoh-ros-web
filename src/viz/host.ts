// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Group, type Intersection, type Object3D, type Raycaster } from "three";
import type { Node } from "../ros/index.js";
import { createDefaultRegistry } from "./builtin/index.js";
import type { Display, DisplayContext, DisplayHandle, DisplayInputContext, FrameInfo } from "./display.js";
import type { ViewInput } from "./input.js";
import { pickIntersections, type BoxPickResult, type BoxQuery, type DisplayPick, type PickDetails, type PickHit, type PickPoint } from "./pick.js";
import type { DisplayRegistry } from "./registry.js";
import type { DisplayStats } from "./stats.js";
import { TfBuffer } from "./tf/index.js";

/** Options of `DisplayHost`. */
export interface DisplayHostOptions {
  /** The object displays add theirs to. Default: a new group, available as `host.parent`. */
  parent?: Object3D;
  /** The TF buffer; default a new one. */
  tf?: TfBuffer;
  /** The ROS node displays subscribe through; default none. */
  node?: Node | null;
  /** The display types; default `createDefaultRegistry()`. */
  registry?: DisplayRegistry;
  /** The frame the scene is drawn in; default `map`. */
  fixedFrame?: string;
  /** Called when a display or a TF change makes a new render necessary. */
  requestRender?: () => void;
  /** Receives errors raised by displays; default `console.error`. */
  onError?: (error: unknown, display?: Display) => void;
}

/**
 * Hosts displays on a scene the caller owns, without a Viewer. The caller renders; before each
 * render it calls `update`, which lets every display apply its pending data and TF placement.
 * `requestRender` fires when something changed that a render should show.
 */
export class DisplayHost implements DisplayContext {
  readonly parent: Object3D;
  /** The TF buffer displays place their content with. */
  readonly tf: TfBuffer;
  /** The display types the host can create by name. */
  readonly registry: DisplayRegistry;
  node: Node | null;
  private fixed: string;
  private readonly displays = new Map<number, Display>();
  private nextId = 1;
  private readonly renderRequest: () => void;
  private readonly errorHandler: (error: unknown, display?: Display) => void;
  private readonly unsubscribeTf: () => void;
  private readonly info: FrameInfo;
  private disposed = false;
  /** The display that holds the pointer (its `input` took a press), until every button is released. */
  private grab: { id: number; display: Display } | null = null;

  /** Creates a host. */
  constructor(opts: DisplayHostOptions = {}) {
    this.parent = opts.parent ?? new Group();
    this.tf = opts.tf ?? new TfBuffer();
    this.node = opts.node ?? null;
    this.registry = opts.registry ?? createDefaultRegistry();
    this.fixed = opts.fixedFrame ?? "map";
    this.renderRequest = opts.requestRender ?? (() => undefined);
    this.errorHandler = opts.onError ?? ((e) => console.error(e));
    this.info = { nowMs: 0, tfVersion: this.tf.version, fixedFrame: this.fixed };
    this.unsubscribeTf = this.tf.onUpdate(() => {
      if (this.dependsOnTf()) this.renderRequest();
    });
  }

  get fixedFrame(): string {
    return this.fixed;
  }

  /** Sets the frame the scene is drawn in and requests a render. */
  setFixedFrame(frame: string): void {
    if (frame === this.fixed) return;
    this.fixed = frame;
    this.renderRequest();
  }

  requestRender(): void {
    this.renderRequest();
  }

  reportError(error: unknown, display?: Display): void {
    this.errorHandler(error, display);
  }

  /** Creates a display of a registered type and attaches it. */
  addDisplay(type: string, options: Record<string, unknown> = {}): DisplayHandle {
    return this.add(this.registry.create(type, options));
  }

  /** Attaches a display the caller built. */
  add(display: Display): DisplayHandle {
    if (this.disposed) throw new Error("the host is disposed");
    const id = this.nextId++;
    this.displays.set(id, display);
    display.attach(this);
    const guard = (fn: () => void): void => {
      try {
        fn();
      } catch (e) {
        this.errorHandler(e, display);
      }
    };
    return {
      id,
      type: display.type,
      setTopic: (topic) => guard(() => display.setTopic?.(topic)),
      setFrame: (frame) => guard(() => display.setFrame?.(frame)),
      setOptions: (options) => guard(() => display.setOptions?.(options)),
      remove: () => {
        if (this.grab?.id === id) this.grab = null;
        if (this.displays.delete(id)) guard(() => display.dispose());
      },
    };
  }

  /** Whether some display has content in a frame other than the fixed frame, so a TF change can move it. */
  dependsOnTf(): boolean {
    for (const d of this.displays.values()) {
      if (d.followsTf) return true;
      const f = d.frame;
      if (f !== null && f !== "" && f !== this.fixed) return true;
    }
    return false;
  }

  /** The display of an id the host gave, or undefined. */
  display(id: number): Display | undefined {
    return this.displays.get(id);
  }

  /**
   * Offers a pointer, wheel or key event to the displays that take input (`Display.input`); true when one consumed it. `context`
   * makes the context a display sees. A display that consumes a press holds the pointer until every button is released: it gets every
   * pointer and wheel event meanwhile. Hover moves (no button) and key events go to every such display and are not consumed.
   */
  input(event: ViewInput, context: (id: number) => DisplayInputContext): boolean {
    const offer = (id: number, d: Display): boolean => {
      try {
        return d.input?.(event, context(id)) ?? false;
      } catch (e) {
        this.errorHandler(e, d);
        return false;
      }
    };
    const grab = this.grab;
    if (grab && event.type !== "keydown" && event.type !== "keyup" && event.type !== "blur") {
      offer(grab.id, grab.display);
      if (event.type === "pointerup" && event.buttons === 0) this.grab = null;
      return true;
    }
    if (event.type === "pointerdown") {
      for (const [id, d] of this.displays) {
        if (d.input && offer(id, d)) {
          this.grab = { id, display: d };
          return true;
        }
      }
      return false;
    }
    if (event.type === "wheel" || event.type === "dblclick") {
      for (const [id, d] of this.displays) if (d.input && offer(id, d)) return true;
      return false;
    }
    for (const [id, d] of this.displays) if (d.input) offer(id, d);
    if (event.type === "blur") this.grab = null;
    return false;
  }

  /** Lets every display apply what changed. Call once before each render. `extra` adds the camera and the interaction state. Allocates nothing. */
  update(nowMs: number, extra?: Pick<FrameInfo, "camera" | "interactive">): void {
    const info = this.info;
    info.nowMs = nowMs;
    info.tfVersion = this.tf.version;
    info.fixedFrame = this.fixed;
    info.camera = extra?.camera ?? null;
    info.interactive = extra?.interactive ?? true;
    for (const d of this.displays.values()) {
      try {
        d.update(info);
      } catch (e) {
        this.errorHandler(e, d);
      }
    }
  }

  /** The message counts of every display that has them, with its id, type and topic. */
  displayStats(): {
    /** The id the host gave the display. */
    id: number;
    /** The registered type name. */
    type: string;
    /** The topic the display is subscribed to. */
    topic: string | null;
    /** Counts of its messages. */
    stats: DisplayStats;
    /** Counts of its second stream (the updates of a map), when it has one. */
    updates?: DisplayStats;
  }[] {
    const out: { id: number; type: string; topic: string | null; stats: DisplayStats; updates?: DisplayStats }[] = [];
    for (const [id, d] of this.displays) if (d.stats) out.push({ id, type: d.type, topic: d.topic, stats: d.stats(), ...(d.updateStats ? { updates: d.updateStats() } : {}) });
    return out;
  }

  /**
   * What is under the ray of `raycaster`: the nearest of the meshes and instanced solids below the displays' objects
   * and the points the displays that draw from raw buffers find within `raycaster.params.Points.threshold` metres of the ray.
   * The scene's world matrices must be current. Positions are in the fixed frame, which is taken to be the host's `parent` frame.
   */
  pick(raycaster: Raycaster): PickHit | null {
    const owners = this.owners();
    let best: PickHit | null = null;
    const mesh = pickIntersections(this.parent, raycaster)[0];
    if (mesh) best = this.meshHit(owners, mesh);
    const threshold = raycaster.params.Points?.threshold ?? 0.05;
    for (const [id, d] of this.displays) {
      const p = d.pickRay?.(raycaster.ray, threshold);
      if (p && (!best || p.distance < best.distance)) best = this.rayHit(id, d, p);
    }
    return best;
  }

  /**
   * What lies in a screen-space box: the points of the displays that draw from raw buffers that project into it, and the meshes
   * and instanced solids found along a grid of rays through it (`aim` sets the raycaster's ray for a pixel). At most `query.limit` hits.
   */
  pickBox(query: BoxQuery, aim: (x: number, y: number) => Raycaster): BoxPickResult {
    const hits: PickHit[] = [];
    let total = 0;
    for (const [id, d] of this.displays) {
      const r = d.pickBox?.(query);
      if (!r) continue;
      total += r.total;
      for (const p of r.hits) if (hits.length < query.limit) hits.push(this.rayHit(id, d, p));
    }
    const owners = this.owners();
    const seen = new Set<string>();
    const steps = Math.max(1, Math.min(12, Math.ceil(Math.max(Math.abs(query.x1 - query.x0), Math.abs(query.y1 - query.y0)) / 16)));
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const x = query.x0 + ((query.x1 - query.x0) * i) / steps;
        const y = query.y0 + ((query.y1 - query.y0) * j) / steps;
        const m = pickIntersections(this.parent, aim(x, y))[0];
        if (!m) continue;
        const hit = this.meshHit(owners, m);
        const key = `${hit.displayId}|${hit.details ? JSON.stringify(hit.details) : `${m.object.id}/${m.instanceId ?? -1}`}`;
        if (seen.has(key)) continue;
        seen.add(key);
        total++;
        if (hits.length < query.limit) hits.push(hit);
      }
    }
    return { hits, total };
  }

  private owners(): Map<Object3D, { id: number; display: Display }> {
    const owners = new Map<Object3D, { id: number; display: Display }>();
    for (const [id, display] of this.displays) if (display.pickRoot) owners.set(display.pickRoot, { id, display });
    return owners;
  }

  private meshHit(owners: Map<Object3D, { id: number; display: Display }>, hit: Intersection): PickHit {
    let owner: { id: number; display: Display } | undefined;
    for (let o: Object3D | null = hit.object; o && !owner; o = o.parent) owner = owners.get(o);
    const point: PickPoint = { x: hit.point.x, y: hit.point.y, z: hit.point.z };
    let details: PickDetails | null = null;
    if (owner) {
      try {
        details = owner.display.describePick?.(hit) ?? null;
      } catch (e) {
        this.errorHandler(e, owner.display);
      }
    }
    return this.describe(owner?.id ?? null, owner?.display ?? null, hit.distance, point, undefined, details);
  }

  private rayHit(id: number, display: Display, p: DisplayPick): PickHit {
    return this.describe(id, display, p.distance, p.point, p.frame, p.details);
  }

  private describe(id: number | null, display: Display | null, distance: number, point: PickPoint, frame: string | undefined, details: PickDetails | null): PickHit {
    return { x: point.x, y: point.y, z: point.z, distance, displayId: id, displayType: display?.type ?? null, topic: display?.topic ?? null, frame: frame ?? display?.frame ?? this.fixed, details };
  }

  /** The number of displays attached. */
  get displayCount(): number {
    return this.displays.size;
  }

  /** Disposes every display. The scene object and the TF buffer, if the caller supplied them, are left alone. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeTf();
    for (const d of this.displays.values()) {
      try {
        d.dispose();
      } catch (e) {
        this.errorHandler(e, d);
      }
    }
    this.displays.clear();
    this.grab = null;
    this.parent.removeFromParent();
  }
}
