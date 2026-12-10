// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The latest-time pose cache of TfBuffer against the walk through the common ancestor, which it
// must equal: random forests of static and dynamic edges, reparenting, frames appearing, `clear`,
// history expiry, loops and switching between more targets than the cache keeps.

import { describe, expect, test } from "vitest";
import { createTransform, LATEST, TfBuffer, type Transform } from "../../src/viz/tf/index.js";

/** The buffer's own walk, which bypasses the cache. */
interface Walk {
  frameByName: Map<string, unknown>;
  resolveDirect(tf: unknown, sf: unknown, time: number, out: Transform, timeOnly: boolean): number;
  error(status: number, target: string, source: string): Error;
}

function direct(tf: TfBuffer, target: string, source: string, time: number, out: Transform, timeOnly = false): number {
  const w = tf as unknown as Walk;
  return w.resolveDirect(w.frameByName.get(target), w.frameByName.get(source), time, out, timeOnly);
}

function directError(tf: TfBuffer, target: string, source: string, time: number): string | null {
  const st = direct(tf, target, source, time, createTransform());
  return st === 0 ? null : (tf as unknown as Walk).error(st, target, source).message;
}

/** Deterministic generator, so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectSame(a: Transform, b: Transform, where: string): void {
  const close = (x: number, y: number): boolean => Math.abs(x - y) < 1e-9;
  const ok =
    a.stamp === b.stamp &&
    close(a.translation.x, b.translation.x) &&
    close(a.translation.y, b.translation.y) &&
    close(a.translation.z, b.translation.z) &&
    // q and -q are the same rotation.
    (Math.abs(a.rotation.x * b.rotation.x + a.rotation.y * b.rotation.y + a.rotation.z * b.rotation.z + a.rotation.w * b.rotation.w) > 1 - 1e-9);
  if (!ok) expect.fail(`${where}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

/** Compares every query kind the buffer offers between `target` and `source` at `time` with the walk. */
function check(tf: TfBuffer, target: string, source: string, time: number, where: string, counts: { ok: number; fail: number }): void {
  const want = createTransform();
  const st = direct(tf, target, source, time, want);
  const got = createTransform();
  const found = tf.tryLookup(target, source, time, got);
  if (found !== (st === 0)) expect.fail(`${where}: tryLookup ${found}, walk status ${st}`);
  expect(tf.canTransform(target, source, time), where).toBe(st === 0);
  if (st === 0) {
    counts.ok++;
    expectSame(got, want, where);
    expectSame(tf.lookup(target, source, time), want, `${where} lookup`);
  } else {
    counts.fail++;
    let message = "";
    try {
      tf.lookup(target, source, time);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message, where).toBe(directError(tf, target, source, time));
  }
  if (time === LATEST) {
    let latest: number | string;
    try {
      latest = tf.latestCommonTime(target, source);
    } catch (e) {
      latest = (e as Error).message;
    }
    const w = createTransform();
    const ts = direct(tf, target, source, LATEST, w, true);
    expect(latest, `${where} latestCommonTime`).toBe(ts === 0 ? w.stamp : directError(tf, target, source, LATEST));
  }
}

interface World {
  tf: TfBuffer;
  names: string[];
  now: number;
  r: () => number;
  /** Stamp spread within one update; 0 when every edge of an update carries the same stamp, as one publisher of a whole tree sends. */
  jitter: number;
}

function randomQuat(r: () => number): { x: number; y: number; z: number; w: number } {
  return { x: r() - 0.5, y: r() - 0.5, z: r() - 0.5, w: r() - 0.5 + 0.1 };
}

function setRandom(w: World, parent: string, child: string, isStatic: boolean, stamp: number): void {
  const r = w.r;
  w.tf.setTransform(parent, child, stamp, { x: r() * 4 - 2, y: r() * 4 - 2, z: r() - 0.5 }, randomQuat(r), isStatic);
}

/** A random forest: each frame's parent is an earlier frame or none; edges are static or dynamic, the dynamic ones at their own rates. */
function build(seed: number, cacheDurationS: number): World {
  const r = rng(seed);
  const tf = new TfBuffer({ cacheDurationS });
  const n = 2 + Math.floor(r() * 25);
  const names = Array.from({ length: n }, (_, i) => `f${i}`);
  const w: World = { tf, names, now: 100, r, jitter: seed % 2 === 0 ? 0 : 0.03 };
  const parents: (string | null)[] = names.map((_, i) => (i === 0 || r() < 0.1 ? null : (names[Math.floor(r() * i)] as string)));
  const statics = names.map(() => r() < 0.3);
  // Feed in a shuffled order so frame indices do not follow the tree.
  const order = names.map((_, i) => i).sort(() => r() - 0.5);
  for (let step = 0; step < 20; step++) {
    w.now += 0.05 + r() * 0.1;
    tf.addMessage({ transforms: [] });
    for (const i of order) {
      const p = parents[i];
      if (p === null || p === undefined) continue;
      if (statics[i]) {
        if (step === 0) setRandom(w, p, names[i] as string, true, 0);
      } else if (r() < 0.7) setRandom(w, p, names[i] as string, false, w.now - r() * w.jitter);
    }
  }
  return w;
}

/** Applies one random change: samples, reparenting, a new frame, a static/dynamic switch, a loop, a jump ahead in time (expiry) or `clear`. */
function mutate(w: World): string {
  const { tf, names, r } = w;
  const pick = (): string => names[Math.floor(r() * names.length)] as string;
  const k = r();
  if (k < 0.45) {
    w.now += 0.02 + r() * 0.1;
    for (const c of names) {
      const p = tf.parentOf(c);
      if (p !== null && !tf.isStatic(c) && r() < 0.6) setRandom(w, p, c, false, w.now - r() * w.jitter);
    }
    return "samples";
  }
  if (k < 0.6) {
    const c = pick();
    const p = pick();
    if (c !== p) setRandom(w, p, c, r() < 0.3, r() < 0.3 ? 0 : (w.now += 0.01));
    return `reparent ${c} under ${p}`;
  }
  if (k < 0.7) {
    const name = `n${names.length}`;
    setRandom(w, pick(), name, r() < 0.5, w.now);
    names.push(name);
    return `new ${name}`;
  }
  if (k < 0.78) {
    const c = pick();
    const p = tf.parentOf(c);
    if (p !== null) setRandom(w, p, c, !tf.isStatic(c), tf.isStatic(c) ? (w.now += 0.01) : 0);
    return `switch ${c}`;
  }
  if (k < 0.82) {
    // A parent loop: a frame under one of its descendants.
    const c = pick();
    const below = names.filter((d) => {
      for (let f: string | null = d, i = 0; f !== null && i < 64; f = tf.parentOf(f), i++) if (tf.parentOf(f) === c) return true;
      return false;
    });
    if (below.length > 0) setRandom(w, below[Math.floor(r() * below.length)] as string, c, false, (w.now += 0.01));
    return `loop at ${c}`;
  }
  if (k < 0.92) {
    w.now += 1 + r() * 3;
    const c = pick();
    const p = tf.parentOf(c);
    if (p !== null && !tf.isStatic(c)) setRandom(w, p, c, false, w.now);
    return "jump ahead";
  }
  if (k < 0.95) {
    tf.clear();
    names.length = 0;
    names.push("f0");
    setRandom(w, "f0", "f1", false, w.now);
    names.push("f1");
    return "clear";
  }
  return "nothing";
}

/** Lookup times worth testing for a pair: LATEST, the latest common time, stamps of the edges, between them, and outside. */
function times(w: World, target: string, source: string): number[] {
  const out = [LATEST, w.now + 5, w.now - 100];
  const t = createTransform();
  if (direct(w.tf, target, source, LATEST, t, true) === 0 && t.stamp > 0) out.push(t.stamp, t.stamp - 0.01, t.stamp + 0.01);
  for (const f of [source, target]) {
    const h = w.tf.history(f);
    if (h) out.push(h.oldest, h.newest, (h.oldest + h.newest) / 2, h.oldest + w.r() * (h.newest - h.oldest));
  }
  return out;
}

describe("latest-time pose cache", () => {
  test("equals the walk on random forests under random changes", () => {
    const counts = { ok: 0, fail: 0 };
    for (let seed = 1; seed <= 25; seed++) {
      const w = build(seed, seed % 3 === 0 ? 1 : 10);
      for (let round = 0; round < 12; round++) {
        const what = round === 0 ? "build" : mutate(w);
        // More targets than the cache keeps, revisited, with repeats inside one version.
        const known = w.tf.frames();
        const targets = Array.from({ length: 1 + Math.floor(w.r() * 6) }, () => known[Math.floor(w.r() * known.length)] as string);
        for (let pass = 0; pass < 2; pass++) {
          for (const target of targets) {
            const sources = [...known].sort(() => w.r() - 0.5);
            for (const source of sources) {
              for (const time of times(w, target, source)) check(w.tf, target, source, time, `seed ${seed} round ${round} (${what}) ${target} <- ${source} @ ${time}`, counts);
            }
          }
        }
      }
    }
    // Both outcomes occur often enough to mean something.
    expect(counts.ok).toBeGreaterThan(50_000);
    expect(counts.fail).toBeGreaterThan(10_000);
  }, 60_000);

  test("a lookup from the cache follows a change of the buffer", () => {
    const tf = new TfBuffer();
    tf.setTransform("map", "odom", 1, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    tf.setTransform("odom", "base", 1, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    expect(tf.lookup("map", "base").translation).toEqual({ x: 1, y: 1, z: 0 });
    tf.setTransform("odom", "base", 2, { x: 0, y: 2, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    // The path's latest common time is still 1 (odom has nothing newer), so base is interpolated there.
    expect(tf.lookup("map", "base").translation).toEqual({ x: 1, y: 1, z: 0 });
    tf.setTransform("map", "odom", 2, { x: 3, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    expect(tf.lookup("map", "base")).toMatchObject({ translation: { x: 3, y: 2, z: 0 }, stamp: 2 });
    tf.setTransform("map", "base", 3, { x: 0, y: 0, z: 5 }, { x: 0, y: 0, z: 0, w: 1 });
    expect(tf.lookup("map", "base")).toMatchObject({ translation: { x: 0, y: 0, z: 5 }, stamp: 3 });
    tf.clear();
    expect(tf.canTransform("map", "base")).toBe(false);
  });

  test("structureVersion counts new frames and new parents, not new samples", () => {
    const tf = new TfBuffer();
    const id = { x: 0, y: 0, z: 0, w: 1 };
    const v0 = tf.structureVersion;
    tf.setTransform("map", "a", 1, { x: 0, y: 0, z: 0 }, id);
    const v1 = tf.structureVersion;
    expect(v1).toBeGreaterThan(v0);
    tf.setTransform("map", "a", 2, { x: 1, y: 0, z: 0 }, id);
    expect(tf.structureVersion).toBe(v1);
    tf.setTransform("map", "b", 2, { x: 1, y: 0, z: 0 }, id);
    const v2 = tf.structureVersion;
    expect(v2).toBeGreaterThan(v1);
    tf.setTransform("b", "a", 3, { x: 1, y: 0, z: 0 }, id);
    expect(tf.structureVersion).toBeGreaterThan(v2);
    const v3 = tf.structureVersion;
    tf.clear();
    expect(tf.structureVersion).toBeGreaterThan(v3);
  });
});
