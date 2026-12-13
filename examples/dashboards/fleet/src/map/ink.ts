// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What is drawn over the floor: breadcrumbs, the selection, uncertainty, aisle names, and the plates with the robots' numbers.
// The viewer draws the robots; this layer projects their TF poses with the viewer's camera so both agree on every frame.

import { createTransform } from "zenoh-ros-web/viz";
import { Vector3 } from "three";
import { clockSpan, fresh, h, text } from "../dom";
import type { Fleet, Robot, State } from "../fleet";
import { onTheme, palette } from "../theme";
import type { Floor } from "./floor";
import { covers, overlap, settle, type Body, type Box } from "./place";
import { AISLES } from "./places";
import { Trail } from "./trail";

/** Half the diagonal of a robot, metres. */
const BODY_M = 0.72;
const WORD: Partial<Record<State, string>> = { blocked: "Blocked", fault: "Lost", silent: "Silent", paused: "Paused", waiting: "", charging: "", stopped: "" };

interface Mark {
  x: number;
  y: number;
  yaw: number;
  seen: boolean;
  trail: Trail;
  plate: HTMLButtonElement;
  no: HTMLElement;
  word: HTMLElement;
  side: number;
}

export class Ink {
  private readonly marks = new Map<number, Mark>();
  private readonly v = new Vector3();
  private readonly pose = createTransform();
  /** Where station names stand; plates keep clear of them if they can. */
  names: Box[] = [];
  /** Robots and plates on the canvas, in its pixels. */
  readonly bodies = new Map<number, Body>();
  readonly plateBoxes = new Map<number, Box>();
  /** The box of the words about a lost robot; plates keep clear and a line ties it to its robot. */
  callout: Box | null = null;
  /** The goal mark of the selected robot. */
  private goal: Body | null = null;
  private dirty = true;
  private view = 0;
  private drawnAt = 0;

  constructor(
    private readonly floor: Floor,
    private readonly fleet: Fleet,
    private readonly canvas: HTMLCanvasElement,
    private readonly plates: HTMLElement,
    private readonly onPick: (id: number) => void,
  ) {
    floor.tf.onUpdate(() => (this.dirty = true));
    onTheme(() => (this.dirty = true));
  }

  /** Canvas pixels of a point on the floor; null behind the camera. */
  project(x: number, y: number, z = 0): [number, number] | null {
    const p = this.v.set(x, y, z).project(this.floor.local.camera as never);
    return p.z > 1 ? null : [((p.x + 1) / 2) * this.canvas.clientWidth, ((1 - p.y) / 2) * this.canvas.clientHeight];
  }

  /** Pixels per metre at a point of the floor. */
  private metre(x: number, y: number): number {
    const a = this.project(x, y);
    const b = this.project(x + 1, y);
    return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
  }

  nearest(x: number, y: number, within: number): number | null {
    let best: number | null = null;
    for (const [id, m] of this.marks) {
      const p = m.seen ? this.project(m.x, m.y) : null;
      const d = p ? Math.hypot(p[0] - x, p[1] - y) : Infinity;
      if (d < within) [best, within] = [id, d];
    }
    return best;
  }

  paint(now: number, selected: number): void {
    const cam = this.floor.local.camera;
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const q = cam.projectionMatrix.elements;
    const view = (e[12] ?? 0) + (e[13] ?? 0) * 7 + (e[0] ?? 0) * 31 + (e[5] ?? 0) * 17 + (e[14] ?? 0) * 3 + (q[0] ?? 0) * 1e3 + (q[5] ?? 0) * 1e3 + this.canvas.clientWidth + selected * 99;
    if (!this.dirty && view === this.view && now - this.drawnAt < 250) return;
    this.dirty = false;
    this.view = view;
    this.drawnAt = now;
    this.track(now);
    this.placePlates(selected);
    const aim = this.fleet.robots.get(selected)?.goalXy;
    const mark = aim ? this.project(aim[0], aim[1]) : null;
    this.goal = mark && { x: mark[0], y: mark[1], r: 7 };
    const { g } = fresh(this.canvas);
    this.drawAisles(g);
    for (const [id, m] of this.marks) if (m.seen) this.drawCrumbs(g, m, id === selected);
    this.drawWaits(g);
    this.drawNames(g);
    this.drawTies(g, selected);
    for (const [id, m] of this.marks) if (m.seen) this.drawRings(g, this.fleet.robots.get(id) as Robot, m, id === selected, now);
  }

  private track(now: number): void {
    for (const r of this.fleet.robots.values()) {
      let m = this.marks.get(r.id);
      if (!m) {
        const no = h("b", {}, r.no);
        const word = h("span");
        const plate = h("button.plate", { type: "button", "aria-label": `Select AMR ${r.no}`, click: () => this.onPick(r.id) }, no, word);
        this.plates.append(plate);
        m = { x: 0, y: 0, yaw: 0, seen: false, trail: new Trail(), plate, no, word, side: 0 };
        this.marks.set(r.id, m);
      }
      if (!this.floor.tf.tryLookup("map", `${r.name}/base_link`, 0, this.pose)) continue;
      m.seen = true;
      m.x = this.pose.translation.x;
      m.y = this.pose.translation.y;
      m.yaw = 2 * Math.atan2(this.pose.rotation.z, this.pose.rotation.w);
      m.trail.add(now, m.x, m.y);
    }
  }

  private drawAisles(g: CanvasRenderingContext2D): void {
    const held = new Map(this.fleet.queues().map(([aisle, line]) => [aisle, line.length]));
    for (const [name, x, y, half, way] of AISLES) {
      const c = this.project(x, y);
      const a = this.project(x - half, y);
      const b = this.project(x + half, y);
      if (!c || !a || !b) continue;
      const waiting = held.get(name) ?? 0;
      if (waiting) {
        g.strokeStyle = palette.warn;
        g.lineWidth = 3;
        for (const dy of [-0.93, 0.93]) {
          const p = this.project(x - half, y + dy);
          const q = this.project(x + half, y + dy);
          if (!p || !q) continue;
          g.beginPath();
          g.moveTo(...p);
          g.lineTo(...q);
          g.stroke();
        }
      }
      // One-way arrows at the entry end of the aisle, where a driver would look for them.
      const t = way > 0 ? 0.06 : 0.94;
      const [ax, ay] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      g.fillStyle = palette["ink-3"];
      g.save();
      g.translate(ax, ay);
      g.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]) + (way > 0 ? 0 : Math.PI));
      g.beginPath();
      g.moveTo(5, 0);
      g.lineTo(-3, -4);
      g.lineTo(-3, 4);
      g.fill();
      g.restore();
    }
  }

  /** The names go over the arrows, so a queue's count stays readable. */
  private drawNames(g: CanvasRenderingContext2D): void {
    const held = new Map(this.fleet.queues().map(([aisle, line]) => [aisle, line.length]));
    g.font = "600 12px Barlow, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (const [name, x, y, half] of AISLES) {
      const c = this.project(x, y);
      const a = this.project(x - half, y);
      const b = this.project(x + half, y);
      if (!c || !a || !b) continue;
      const waiting = held.get(name) ?? 0;
      const label = waiting ? (this.frame().w < 600 ? `${name}: ${waiting}` : `${name}: ${waiting} waiting`) : name;
      const wide = g.measureText(label).width + 10;
      const box = { x: c[0] - wide / 2, y: c[1] - 9, w: wide, h: 18 };
      // The name slides along its aisle to where no robot and no plate stands, and goes when the aisle is full.
      const along = [0, 0.3, -0.3, 0.6, -0.6].map((t) => ({ ...box, x: box.x + ((b[0] - a[0]) / 2) * t, y: box.y + ((b[1] - a[1]) / 2) * t }));
      const spot = along.find((q) => !this.crowded(q));
      if (!spot) continue;
      if (waiting || (!this.floor.tilted && this.metre(x, y) > 14)) {
        g.fillStyle = waiting ? palette.warn : palette.surface;
        g.beginPath();
        g.roundRect(spot.x, spot.y, spot.w, spot.h, 3);
        g.fill();
      }
      g.fillStyle = waiting ? "#14100a" : palette["ink-3"];
      g.fillText(label, spot.x + wide / 2, spot.y + 9.5);
    }
  }

  private crowded(box: Box): boolean {
    for (const b of this.bodies.values()) if (covers(box, b)) return true;
    if (this.goal && covers(box, this.goal)) return true;
    for (const p of this.plateBoxes.values()) if (overlap(box, p) > 0) return true;
    return this.callout !== null && overlap(box, this.callout) > 0;
  }

  /** A lost robot can believe itself inside a rack, which hides its model: its footprint is drawn over the rack. */
  private drawFootprint(g: CanvasRenderingContext2D, m: Mark): void {
    const [c, s] = [Math.cos(m.yaw), Math.sin(m.yaw)];
    const at = (f: number, l: number): [number, number] | null => this.project(m.x + f * c - l * s, m.y + f * s + l * c);
    const trace = (points: [number, number][], colour: string): void => {
      g.beginPath();
      for (const [f, l] of points) {
        const p = at(f, l);
        if (p) g.lineTo(...p);
      }
      g.closePath();
      g.fillStyle = colour;
      g.fill();
    };
    trace([[-0.58, -0.4], [0.58, -0.4], [0.58, 0.4], [-0.58, 0.4]], palette.bad);
    trace([[-0.45, -0.28], [0.18, -0.28], [0.18, 0.28], [-0.45, 0.28]], palette.deck);
    trace([[0.37, -0.28], [0.47, -0.28], [0.47, 0.28], [0.37, 0.28]], palette.surface);
  }

  /** An arrow from every waiting robot to the one it waits for. */
  private drawWaits(g: CanvasRenderingContext2D): void {
    g.strokeStyle = g.fillStyle = palette.warn;
    g.lineWidth = 2.5;
    for (const r of this.fleet.robots.values()) {
      if (this.fleet.stateOf(r) !== "waiting") continue;
      const a = this.bodies.get(r.id);
      const b = this.bodies.get(r.waitingOn);
      if (!a || !b) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d < a.r + b.r + 8) continue;
      const [ux, uy] = [(b.x - a.x) / d, (b.y - a.y) / d];
      const [tx, ty] = [b.x - ux * (b.r + 4), b.y - uy * (b.r + 4)];
      g.beginPath();
      g.moveTo(a.x + ux * (a.r + 2), a.y + uy * (a.r + 2));
      g.lineTo(tx - ux * 7, ty - uy * 7);
      g.stroke();
      g.beginPath();
      g.moveTo(tx, ty);
      g.lineTo(tx - ux * 10 - uy * 5, ty - uy * 10 + ux * 5);
      g.lineTo(tx - ux * 10 + uy * 5, ty - uy * 10 - ux * 5);
      g.fill();
    }
  }

  /** A hairline from a robot to a plate that had to stand away from it, and to the words about it. */
  private drawTies(g: CanvasRenderingContext2D, selected: number): void {
    const tie = (b: Body, p: Box, colour: string): void => {
      const [x, y] = [Math.max(p.x, Math.min(b.x, p.x + p.w)), Math.max(p.y, Math.min(b.y, p.y + p.h))];
      const d = Math.hypot(x - b.x, y - b.y);
      if (d < b.r + 10) return;
      g.strokeStyle = colour;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(b.x + ((x - b.x) / d) * b.r, b.y + ((y - b.y) / d) * b.r);
      g.lineTo(x, y);
      g.stroke();
    };
    for (const [id, p] of this.plateBoxes) {
      const b = this.bodies.get(id);
      if (b) tie(b, p, palette.quiet);
    }
    const b = this.bodies.get(selected);
    if (b && this.callout) tie(b, this.callout, palette.accent);
  }

  frame(): { w: number; h: number } {
    return { w: this.canvas.clientWidth, h: this.canvas.clientHeight };
  }

  /** The labels that cover a robot at this moment; the checks read it. */
  covering(): string[] {
    const out: string[] = [];
    const look = (what: string, box: Box): void => {
      for (const [id, b] of this.bodies) if (covers(box, { ...b, r: b.r * 0.8 })) out.push(`${what} over ${id}`);
    };
    for (const [id, p] of this.plateBoxes) look(`plate ${id}`, p);
    for (const n of this.names) look("station", n);
    if (this.callout) look("callout", this.callout);
    return out;
  }

  private drawCrumbs(g: CanvasRenderingContext2D, m: Mark, mine: boolean): void {
    g.fillStyle = mine ? palette.accent : palette["ink-3"];
    const { crumbs } = m.trail;
    const n = crumbs.length;
    for (let i = 0; i < n - 1; i++) {
      const c = crumbs[i] as { x: number; y: number };
      const p = this.project(c.x, c.y);
      if (!p) continue;
      g.globalAlpha = (mine ? 0.25 : 0.15) + (0.6 * i) / n;
      g.beginPath();
      g.arc(p[0], p[1], mine ? 1.8 : 1.4, 0, 7);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  private drawRings(g: CanvasRenderingContext2D, r: Robot, m: Mark, mine: boolean, now: number): void {
    const p = this.project(m.x, m.y, 0.2);
    const edge = this.project(m.x + 1, m.y, 0.2);
    if (!p || !edge) return;
    const px = Math.hypot(edge[0] - p[0], edge[1] - p[1]);
    const need = this.fleet.need(r);
    const circle = (radius: number, colour: string, width: number, dash: number[] = []): void => {
      g.beginPath();
      g.setLineDash(dash);
      g.arc(p[0], p[1], radius, 0, 7);
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.stroke();
      g.setLineDash([]);
    };
    if (need === 3) {
      const beat = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.3 : (now % 1800) / 1800;
      g.globalAlpha = 1 - beat;
      circle(px * 0.9 + beat * 26, palette.bad, 2.5);
      g.globalAlpha = 1;
    }
    if (this.fleet.silent(r) && r.heard > 0) {
      // It may have driven on: the circle is as far as it could be by now, at most 10 m.
      g.globalAlpha = 0.6;
      circle(px * Math.min(10, 0.7 + 1.3 * this.fleet.age(r)), palette.bad, 1.5, [2, 5]);
      g.globalAlpha = 1;
    }
    if (r.sigma > 0.3) this.drawFootprint(g, m);
    if (r.sigma > 0.3 && !this.fleet.silent(r)) circle(Math.max(px * 2 * r.sigma, 24), palette.bad, 1.5, [5, 4]);
    if (mine) circle(Math.max(px * 0.95, 13), palette.accent, 2.5);
    if (mine && r.goalXy && !this.fleet.silent(r) && Math.hypot(r.goalXy[0] - m.x, r.goalXy[1] - m.y) > 1) {
      const c = this.project(r.goalXy[0], r.goalXy[1]);
      if (!c) return;
      g.beginPath();
      g.arc(c[0], c[1], 5, 0, 7);
      g.fillStyle = palette.surface;
      g.fill();
      g.lineWidth = 3;
      g.strokeStyle = palette.accent;
      g.stroke();
    }
  }

  /** Plates stand beside their robots and never on one, those in trouble choosing first. */
  private placePlates(selected: number): void {
    const frame = this.frame();
    this.bodies.clear();
    this.plateBoxes.clear();
    for (const [id, m] of this.marks) {
      const p = m.seen ? this.project(m.x, m.y, 0.2) : null;
      m.plate.hidden = !p;
      if (p) this.bodies.set(id, { x: p[0], y: p[1], r: BODY_M * this.metre(m.x, m.y) });
    }
    const taken: Box[] = this.callout ? [this.callout] : [];
    const bodies = [...this.bodies.values()];
    const order = [...this.marks].sort(([a], [b]) => this.fleet.need(this.fleet.robots.get(b) as Robot) - this.fleet.need(this.fleet.robots.get(a) as Robot) || a - b);
    for (const [id, m] of order) {
      const r = this.fleet.robots.get(id) as Robot;
      const own = this.bodies.get(id);
      if (!own) continue;
      const state = this.fleet.stateOf(r);
      const need = this.fleet.need(r);
      m.plate.dataset["need"] = String(need);
      m.plate.dataset["state"] = state;
      m.plate.classList.toggle("mine", id === selected);
      const word = need === 2 || state === "fault" ? this.fleet.word(r) : (WORD[state] ?? "");
      text(m.word, word && `${word}${need === 3 ? ` ${clockSpan(this.fleet.age(r))}` : ""}`);
      const { spot, box } = settle({ ...own, r: own.r + (id === selected || need === 3 ? 5 : 0) }, m.plate.offsetWidth, m.plate.offsetHeight, bodies, taken, this.names, frame, m.side);
      m.side = spot;
      taken.push(box);
      this.plateBoxes.set(id, box);
      m.plate.style.transform = `translate(${Math.round(box.x)}px, ${Math.round(box.y)}px)`;
    }
  }
}
