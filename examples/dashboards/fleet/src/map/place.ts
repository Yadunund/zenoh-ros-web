// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Where labels go. Robots are never covered: their bodies weigh more than anything else a label can collide with.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Body {
  x: number;
  y: number;
  r: number;
}

const gap = (a: number, aw: number, b: number, bw: number): number => Math.max(0, Math.min(a + aw, b + bw) - Math.max(a, b));
export const overlap = (a: Box, b: Box): number => gap(a.x, a.w, b.x, b.w) * gap(a.y, a.h, b.y, b.h);
export const covers = (a: Box, c: Body): boolean => Math.hypot(c.x - Math.max(a.x, Math.min(c.x, a.x + a.w)), c.y - Math.max(a.y, Math.min(c.y, a.y + a.h))) < c.r;

const WAYS: [number, number][] = [
  [0, -1], [0, 1], [1, 0], [-1, 0], [0.8, -0.8], [-0.8, -0.8], [0.8, 0.8], [-0.8, 0.8],
];
const REACH = [3, 16, 34, 56, 80];

/**
 * The box for a label of size w x h beside `own`. `before` is the spot it had, kept while it is as good as any other, so labels do not
 * jump. Returns the spot's number and the box.
 */
export function settle(own: Body, w: number, h: number, bodies: Body[], taken: Box[], names: Box[], frame: { w: number; h: number }, before: number): { spot: number; box: Box } {
  let best = { spot: 0, box: { x: 0, y: 0, w, h } };
  let least = Infinity;
  for (let i = 0; i < WAYS.length * REACH.length; i++) {
    const [dx, dy] = WAYS[i % WAYS.length] as [number, number];
    const reach = REACH[Math.floor(i / WAYS.length)] as number;
    const box = { x: own.x + dx * (own.r + reach + w / 2) - w / 2, y: own.y + dy * (own.r + reach + h / 2) - h / 2, w, h };
    if (box.x < 2 || box.y < 2 || box.x + w > frame.w - 2 || box.y + h > frame.h - 2) continue;
    let cost = reach * 0.25 + (i % WAYS.length) * 0.4 - (i === before ? 6 : 0);
    for (const b of bodies) if (covers(box, b)) cost += 1000;
    for (const t of taken) if (overlap(box, t) > 0) cost += 300;
    for (const n of names) if (overlap(box, n) > 0) cost += 12;
    if (cost < least) [least, best] = [cost, { spot: i, box }];
  }
  return best;
}
