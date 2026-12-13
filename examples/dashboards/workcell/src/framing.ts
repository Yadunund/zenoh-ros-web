// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { ViewOptions } from "zenoh-ros-web/viz";

/** Vertical field of view of the viewer's orbit camera, radians. */
const FOV = (60 * Math.PI) / 180;

type Point = readonly [number, number, number];

/** An orbit view that fits `points` into a canvas, with `margin` shares of its width and height left free: left, right, top, bottom. */
export function fit(points: readonly Point[], yaw: number, pitch: number, width: number, height: number, margin: readonly [number, number, number, number]): ViewOptions {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const right: Point = [-sy, cy, 0];
  const up: Point = [-sp * cy, -sp * sy, cp];
  const back: Point = [cp * cy, cp * sy, sp];
  const along = (p: Point, axis: Point): number => p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
  const half = { y: Math.tan(FOV / 2), x: (Math.tan(FOV / 2) * width) / height };
  const want = { l: -1 + 2 * margin[0], r: 1 - 2 * margin[1], t: 1 - 2 * margin[2], b: -1 + 2 * margin[3] };
  let target: Point = [0.2, 0, 0.3];
  let distance = 2;
  for (let i = 0; i < 60; i++) {
    let [l, r, b, t] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of points) {
      const d: Point = [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
      const depth = Math.max(0.05, distance - along(d, back));
      const x = along(d, right) / depth / half.x;
      const y = along(d, up) / depth / half.y;
      [l, r, b, t] = [Math.min(l, x), Math.max(r, x), Math.min(b, y), Math.max(t, y)];
    }
    const size = Math.max((r - l) / (want.r - want.l), (t - b) / (want.t - want.b));
    const dx = ((l + r) / 2 - (want.l + want.r) / 2) * half.x * distance;
    const dy = ((b + t) / 2 - (want.b + want.t) / 2) * half.y * distance;
    target = [target[0] + right[0] * dx + up[0] * dy, target[1] + right[1] * dx + up[1] * dy, target[2] + up[2] * dy];
    distance *= 1 + (size - 1) * 0.7;
  }
  return { mode: "orbit", follow: null, yaw, pitch, distance, target: { x: target[0], y: target[1], z: target[2] } };
}
