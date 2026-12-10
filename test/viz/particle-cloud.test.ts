// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { InstancedMesh, LineSegments, type BufferAttribute, type Object3D } from "three";
import { describe, expect, test } from "vitest";
import { createNode } from "../../src/ros/index.js";
import { DisplayHost, particleLength, PARTICLE_CLOUD_TYPE, type TopicDisplay } from "../../src/viz/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";

const objectOf = (d: TopicDisplay): Object3D => (d as unknown as { object: Object3D }).object;
const yaw = (a: number) => ({ x: 0, y: 0, z: Math.sin(a / 2), w: Math.cos(a / 2) });
const cloud = {
  header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" },
  particles: [
    { pose: { position: { x: 1, y: 2, z: 0 }, orientation: yaw(0) }, weight: 0 },
    { pose: { position: { x: 0, y: 0, z: 0 }, orientation: yaw(Math.PI / 2) }, weight: 1 },
    { pose: { position: { x: 0, y: 0, z: 0 }, orientation: yaw(0) }, weight: 0.5 },
  ],
};

function display(options: Record<string, unknown> = {}): TopicDisplay {
  const h = new DisplayHost({ fixedFrame: "map" });
  const d = h.registry.create("particle-cloud", options) as TopicDisplay;
  h.add(d);
  return d;
}

describe("particle-cloud", () => {
  test("lengths follow the plugin: weight scaled between the minimum and the maximum, clamped", () => {
    expect(particleLength(0, 0.02, 0.3)).toBe(0.02);
    expect(particleLength(1, 0.02, 0.3)).toBeCloseTo(0.3, 12);
    expect(particleLength(0.5, 0.02, 0.3)).toBeCloseTo(0.16, 12);
    expect(particleLength(7, 0.02, 0.3)).toBe(0.3);
  });

  test("flat arrows: three segments per particle, the tip at the weighted length along the heading", () => {
    const d = display();
    d.feed(cloud);
    const lines = objectOf(d).children.find((o) => (o as LineSegments).isLineSegments) as LineSegments;
    expect(lines.visible).toBe(true);
    expect(lines.geometry.drawRange.count).toBe(18);
    const p = (lines.geometry.getAttribute("position") as BufferAttribute).array;
    // Particle 0 at (1, 2), weight 0: the tip is 0.02 ahead in +x; the barbs at 0.75 and +-0.2 of it.
    expect([p[0], p[1], p[3], p[4]]).toEqual([1, 2, expect.closeTo(1.02, 6), 2]);
    expect([p[9], p[10]]).toEqual([expect.closeTo(1.015, 6), expect.closeTo(2.004, 6)]);
    // Particle 1 faces +y with the maximum length.
    expect([p[18 + 3], p[18 + 4]]).toEqual([expect.closeTo(0, 6), expect.closeTo(0.3, 6)]);
  });

  test("3D arrows and axes are instanced, one glyph per particle; options switch the shape", () => {
    const d = display({ shape: "arrow-3d" });
    d.feed(cloud);
    const count = (): number => {
      let n = 0;
      objectOf(d).traverse((o) => {
        if ((o as InstancedMesh).isInstancedMesh) n += (o as InstancedMesh).count;
      });
      return n;
    };
    expect(count()).toBe(6);
    d.setOptions({ shape: "axes" });
    expect(count()).toBe(9);
    d.setOptions({ shape: "arrow-flat" });
    expect(count()).toBe(0);
  });

  test("registers the ParticleCloud definitions on the node when it subscribes", () => {
    const router = new MemoryRouter();
    const node = createNode(router.connect(), { name: "viz" });
    const h = new DisplayHost({ fixedFrame: "map", node });
    expect(node.context.registry.hasMessage(PARTICLE_CLOUD_TYPE)).toBe(false);
    h.add(h.registry.create("particle-cloud", { topic: "/particle_cloud" }));
    expect(node.context.registry.hasMessage(PARTICLE_CLOUD_TYPE)).toBe(true);
  });
});
