// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The library's viewer, set up as the warehouse floor: which displays, in which colours, seen from where.

import { createViewer, TfBuffer, type CreatedViewer, type DisplayHandle, type MapColor, type ToolEvent, type ToolOptions, type Viewer } from "zenoh-ros-web/viz";
import type { Node } from "zenoh-ros-web/ros";
import { Vector3 } from "three";
import { hex, onTheme, palette, type Token } from "../theme";
import type { Fleet, Robot } from "../fleet";
import { amr } from "./amr";

export const FLOOR = { w: 48, h: 24 };
const rgb = (token: Token): MapColor => {
  const n = hex(token);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

export class Floor {
  readonly tf: TfBuffer;
  private readonly bodies = new Map<number, { handle: DisplayHandle; look: string }>();
  private readonly plans = new Map<number, DisplayHandle>();
  private readonly themed: (() => void)[] = [];
  private scan: DisplayHandle | null = null;
  private pallets: DisplayHandle | null = null;
  private palletLook = "";
  private selected = 0;
  tilted = false;
  /** The operator has moved the camera, so a resize keeps it. */
  moved = false;

  private constructor(
    readonly viewer: CreatedViewer,
    readonly local: Viewer,
    private readonly canvas: HTMLCanvasElement,
  ) {
    this.tf = local.tf;
  }

  static async create(canvas: HTMLCanvasElement, node: Node, onToolEvent: (e: ToolEvent) => void): Promise<Floor> {
    // Main-thread mode: the page and the viewer share one node, one TF buffer and the camera the plates are projected with.
    const viewer = await createViewer({ canvas, mode: "main", node, tf: new TfBuffer(), background: null, fixedFrame: "map", onToolEvent });
    const floor = new Floor(viewer, viewer.local as Viewer, canvas);
    floor.furnish();
    floor.fit();
    new ResizeObserver(() => !floor.moved && floor.fit()).observe(canvas);
    for (const type of ["wheel", "pointermove"] as const) canvas.addEventListener(type, (e) => (type === "wheel" || ((e as PointerEvent).buttons && !canvas.classList.contains("armed"))) && (floor.moved = true));
    return floor;
  }

  private furnish(): void {
    const { viewer } = this;
    const themed = (handle: DisplayHandle, options: () => Record<string, unknown>): void => void this.themed.push(() => handle.setOptions(options()));
    themed(viewer.addDisplay("map", { topic: "/map", alpha: 1 }), () => {
      const [free, wall] = [rgb("surface"), rgb("wall")];
      return { scheme: (c: number): MapColor => (c === 0 ? free : c === 255 ? [0, 0, 0, 0] : wall) };
    });
    const markers = (topic: string, namespaces: string[], token: Token): DisplayHandle => {
      const handle = viewer.addDisplay("marker-array", { topic, namespaces });
      themed(handle, () => ({ color: hex(token) }));
      return handle;
    };
    markers("/warehouse/layout", ["rack"], "rack");
    markers("/warehouse/layout", ["charger", "dock", "pick"], "line");
    this.pallets = markers("/fleet/obstacles", ["pallet"], "quiet");
    this.scan = viewer.addDisplay("laser-scan", { topic: null, size: 3 });
    themed(this.scan, () => ({ color: hex("accent") }));
    onTheme(() => {
      for (const apply of this.themed) apply();
      for (const b of this.bodies.values()) b.look = "";
    });
  }

  /** The whole floor, its long side along the long side of the canvas. */
  fit(): void {
    this.moved = false;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const portrait = h > w;
    const [across, up] = portrait ? [FLOOR.h, FLOOR.w] : [FLOOR.w, FLOOR.h];
    const target = { x: FLOOR.w / 2, y: FLOOR.h / 2, z: 0 };
    if (this.tilted) {
      const yaw = portrait ? Math.PI : -Math.PI / 2;
      // The nearest distance at which all four corners are in view; the camera looks a little short of the centre, as the near side is larger.
      const corner = new Vector3();
      const inView = (distance: number): boolean => {
        this.viewer.setView({ mode: "orbit", target: portrait ? { ...target, x: target.x - 1.6 } : { ...target, y: target.y - 1.6 }, distance, pitch: 1.08, yaw });
        const camera = this.local.camera;
        camera.updateMatrixWorld();
        return [0, FLOOR.w].every((x) => [0, FLOOR.h].every((y) => Math.max(...corner.set(x, y, 0).project(camera as never).toArray().slice(0, 2).map(Math.abs)) < 0.99));
      };
      let [near, far] = [5, 200];
      for (let i = 0; i < 16; i++) inView((near + far) / 2) ? (far = (near + far) / 2) : (near = (near + far) / 2);
      inView(far);
    } else this.viewer.setView({ mode: "topdown", target, scale: Math.min((w - 16) / across, (h - 12) / up), yaw: portrait ? 0 : Math.PI / 2 });
  }

  tilt(on: boolean): void {
    this.tilted = on;
    this.fit();
  }

  setTool(tool: ToolOptions | null): void {
    this.viewer.setTool(tool);
    this.canvas.classList.toggle("armed", tool !== null);
  }

  /** The robot under a point of the canvas: the viewer's pick says which display was hit, and each robot is a display. */
  robotAt(x: number, y: number): number | null {
    const hit = this.local.pick(x, y);
    if (hit) for (const [id, b] of this.bodies) if (b.handle.id === hit.displayId) return id;
    return null;
  }

  /** Brings bodies, plans and the scan in line with the fleet. Called once per frame; does nothing when nothing changed. */
  sync(fleet: Fleet, selected: number, linked: boolean): void {
    for (const r of fleet.robots.values()) {
      const look = this.lookOf(fleet, r, linked);
      const body = this.bodies.get(r.id);
      if (!body) this.bodies.set(r.id, { handle: this.viewer.addDisplay("robot-model", { description: amr(look), tfPrefix: `${r.name}/` }), look });
      else if (body.look !== look) {
        body.look = look;
        body.handle.setOptions({ description: amr(look) });
      }
      if (!this.plans.has(r.id)) this.plans.set(r.id, this.viewer.addDisplay("path", { topic: `/${r.name}/plan`, color: hex("ink-3"), width: 0.06, alpha: 0.6 }));
    }
    // A pallet is red while a robot stands in front of it waiting for a decision, and furniture after that.
    const pallet: Token = [...fleet.robots.values()].some((r) => fleet.stateOf(r) === "blocked") ? "bad" : "quiet";
    if (palette[pallet] !== this.palletLook) {
      this.palletLook = palette[pallet];
      this.pallets?.setOptions({ color: hex(pallet) });
    }
    const key = selected * 2 + (palette.canvas > "#8" ? 1 : 0);
    if (key === this.selected || this.plans.size === 0) return;
    this.selected = key;
    for (const [id, plan] of this.plans) plan.setOptions(id === selected ? { color: hex("accent"), width: 0.16, alpha: 0.9 } : { color: hex("ink-3"), width: 0.06, alpha: 0.6 });
    // Only the selected robot's laser is subscribed: the others cost nothing on the wire.
    this.scan?.setTopic(`/amr_${selected}/scan`);
  }

  private lookOf(fleet: Fleet, r: Robot, linked: boolean): string {
    const state = fleet.stateOf(r);
    if (!linked || state === "silent") return palette.calm;
    if (fleet.need(r) === 3) return palette.bad;
    if (fleet.need(r) >= 1) return palette.warn;
    return palette.body;
  }
}
