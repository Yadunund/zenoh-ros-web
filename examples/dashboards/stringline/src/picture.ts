// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The camera picture with a box around the person where the wheels last knew them to be.

import type { Node, StandardMessages } from "zenoh-ros-web/ros";
import { begin, inks, SIGN, span, TEXT } from "./canvas.js";
import { pageNow } from "./clock.js";
import { PICTURE } from "./config.js";
import { stampOf } from "./link.js";

type Image = StandardMessages["sensor_msgs/msg/Image"];
type Box = { x: number; y: number; z: number }[];

const KEEP = 60;

export class Picture {
  private readonly frames = new Map<string, { image: ImageData; takenAt: number }>();
  private readonly boxes = new Map<string, Box>();
  private latest = "";
  private k: ArrayLike<number> | null = null;
  private readonly store = document.createElement("canvas");
  private stored = "";
  /** Distance to the person as the wheels last knew it, metres. */
  distance = NaN;
  problem = "";

  constructor(private readonly canvas: HTMLCanvasElement) {}

  start(node: Node): void {
    node.createSubscription(PICTURE.image, "sensor_msgs/msg/Image", (m) => this.take(m));
    node.createSubscription(PICTURE.info, "sensor_msgs/msg/CameraInfo", (m) => (this.k = m.k));
    const type = "geometry_msgs/msg/PolygonStamped";
    node.createRawSubscription(PICTURE.belief, type, (p) => {
      const m = node.context.types.decode(type, p) as StandardMessages[typeof type];
      trim(this.boxes).set(stampOf(p).key, m.polygon.points.map((q) => ({ x: q.x, y: q.y, z: q.z })));
    });
  }

  private take(m: Image): void {
    if (m.encoding !== "rgb8") {
      this.problem = `Pictures in ${m.encoding} are not drawn here.`;
      return;
    }
    const image = new ImageData(m.width, m.height);
    const out = new Uint32Array(image.data.buffer);
    const d = m.data as Uint8Array;
    for (let i = 0, j = 0; i < out.length; i++, j += 3) out[i] = 0xff000000 | (d[j + 2]! << 16) | (d[j + 1]! << 8) | d[j]!;
    const { sec, nanosec } = m.header.stamp;
    this.latest = `${sec}.${nanosec}`;
    trim(this.frames).set(this.latest, { image, takenAt: pageNow() });
  }

  /** Paints the newest picture, or the one of `only`; the box is the belief of the frame `acted`. */
  paint(acted: string | null, actedAge: number, only: string | null): void {
    const { g, w, h } = begin(this.canvas);
    const c = inks();
    const key = only && this.frames.has(only) ? only : this.latest;
    const frame = this.frames.get(key);
    if (!frame) {
      g.font = TEXT;
      g.fillStyle = c.muted;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("No picture yet", w / 2, h / 2);
      return;
    }
    if (this.stored !== key) {
      this.store.width = frame.image.width;
      this.store.height = frame.image.height;
      this.store.getContext("2d")!.putImageData(frame.image, 0, 0);
      this.stored = key;
    }
    const scale = Math.max(w / frame.image.width, h / frame.image.height);
    const ox = (w - frame.image.width * scale) / 2;
    const oy = (h - frame.image.height * scale) / 2;
    const age = pageNow() - frame.takenAt;
    const stale = !only && age > 1000;
    g.filter = stale ? "grayscale(1) contrast(0.7)" : "none";
    g.imageSmoothingQuality = "high";
    g.drawImage(this.store, ox, oy, frame.image.width * scale, frame.image.height * scale);
    g.filter = "none";

    const box = this.boxes.get(only ?? acted ?? "");
    const held = acted ? this.boxes.get(acted) : undefined;
    this.distance = held?.[0]?.z ?? NaN;
    if (box && this.k) {
      const k = this.k;
      const u = box.map((p) => ox + (k[2]! + (k[0]! * p.x) / p.z) * scale);
      const v = box.map((p) => oy + (k[5]! + (k[4]! * p.y) / p.z) * scale);
      const [x0, x1, y0, y1] = [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)];
      g.lineJoin = "miter";
      for (const [colour, width] of [["rgba(255,255,255,0.9)", 5.5], [c.accent, 3]] as const) {
        g.strokeStyle = colour;
        g.lineWidth = width;
        g.strokeRect(x0, y0, x1 - x0, y1 - y0);
      }
      tag(g, only ? "this frame" : `${span(actedAge)} ago`, x0 - 2.5, y0, c.accent);
    }
    if (stale) tag(g, `Received ${span(age)} ago`, 10, h - 10, c.stop);
  }
}

/** A caption set on a filled plate whose lower left corner is at x, y. */
function tag(g: CanvasRenderingContext2D, text: string, x: number, y: number, colour: string): void {
  g.font = SIGN;
  const w = g.measureText(text).width + 12;
  g.fillStyle = colour;
  g.fillRect(x, y - 21, w, 21);
  g.fillStyle = "#fff";
  g.textBaseline = "middle";
  g.textAlign = "left";
  g.fillText(text, x + 6, y - 10);
}

/** Drops the oldest entry when the map is full, and returns the map. */
function trim<V>(map: Map<string, V>): Map<string, V> {
  if (map.size >= KEEP) map.delete(map.keys().next().value!);
  return map;
}
