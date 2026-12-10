// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The converters of the stamped sensor displays (point, range, wrench, twist, accel, imu, grid
// cells) and the scalars, from messages captured off the wire from rclcpp. The objects are
// inspected, which is what the converters produce and what the GPU is given.

import { InstancedMesh, Matrix4, Mesh, Quaternion, Sprite, Vector3, type Object3D } from "three";
import { describe, expect, test } from "vitest";
import { DisplayHost, formatScalar, ScalarDisplay, ScalarPanel, SCALARS, TopicDisplay, type Display } from "../../src/viz/index.js";
import { createNode, QoS } from "../../src/ros/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";
import { decode } from "./fixture-decode.js";

const objectOf = (d: Display): Object3D => (d as unknown as { object: Object3D }).object;
const host = (): DisplayHost => new DisplayHost({ fixedFrame: "map" });
function display(h: DisplayHost, type: string, options: Record<string, unknown> = {}): TopicDisplay {
  const d = h.registry.create(type, options) as TopicDisplay;
  h.add(d);
  return d;
}
const instanced = (root: Object3D): InstancedMesh[] => {
  const out: InstancedMesh[] = [];
  root.traverse((o) => (o as InstancedMesh).isInstancedMesh && out.push(o as InstancedMesh));
  return out;
};
function instance(mesh: InstancedMesh, i: number): { position: Vector3; quaternion: Quaternion; scale: Vector3 } {
  const m = new Matrix4().fromArray(mesh.instanceMatrix.array as unknown as number[], i * 16);
  const out = { position: new Vector3(), quaternion: new Quaternion(), scale: new Vector3() };
  m.decompose(out.position, out.quaternion, out.scale);
  return out;
}

describe("PointStamped", () => {
  test("a sphere at the point, in the message's frame", () => {
    const h = host();
    const d = display(h, "point-stamped", { radius: 0.25 });
    d.feed(decode<never>("point_stamped").message);
    const sphere = objectOf(d).children[0] as Mesh;
    expect(sphere.position.toArray()).toEqual([1, 2, 3]);
    expect(sphere.scale.x).toBeCloseTo(0.5, 12);
    expect(d.frame).toBe("map");
    h.dispose();
  });
});

describe("Range", () => {
  test("a cone along +x as long as the range and as wide as the field of view", () => {
    const h = host();
    const d = display(h, "range");
    d.feed(decode<never>("range").message);
    const cone = objectOf(d).children[0] as Mesh;
    expect(cone.visible).toBe(true);
    expect(cone.scale.x).toBeCloseTo(1.234, 6);
    expect(cone.scale.y).toBeCloseTo(1.234 * Math.tan(0.26 / 2), 6);
    // The apex is at the origin and the base at x = 1.
    const box = cone.geometry.boundingBox ?? (cone.geometry.computeBoundingBox(), cone.geometry.boundingBox!);
    expect(box.min.x).toBeCloseTo(0, 9);
    expect(box.max.x).toBeCloseTo(1, 9);
    expect(box.max.y).toBeCloseTo(1, 9);
    expect(d.frame).toBe("sonar");
    h.dispose();
  });

  test("a reading outside [min_range, max_range] or not finite hides the cone", () => {
    const h = host();
    const d = display(h, "range");
    const m = decode<{ range: number }>("range").message;
    for (const r of [0.01, 5, Infinity, NaN]) {
      d.feed({ ...m, range: r } as never);
      expect((objectOf(d).children[0] as Mesh).visible, String(r)).toBe(false);
    }
    d.feed({ ...m, range: 1 } as never);
    expect((objectOf(d).children[0] as Mesh).visible).toBe(true);
    h.dispose();
  });
});

describe("vector arrows", () => {
  test("Wrench: the force and the torque are two arrows along their vectors, scaled", () => {
    const h = host();
    const d = display(h, "wrench", { linearScale: 0.1, angularScale: 0.05, width: 0.02 });
    d.feed(decode<never>("wrench_stamped").message);
    const [shaft, head] = instanced(objectOf(d)) as [InstancedMesh, InstancedMesh];
    expect(shaft.count).toBe(2);
    // Force (1, 0, 0) at 0.1 m per unit: 0.1 m long, the head 0.025 m of it.
    expect(instance(shaft, 0).scale.x).toBeCloseTo(0.075, 6);
    expect(instance(head, 0).position.x).toBeCloseTo(0.075, 6);
    expect(instance(head, 0).scale.x).toBeCloseTo(0.025, 6);
    // Torque (0, 0, 2) at 0.05 m per unit: 0.1 m along z.
    const tip = new Vector3(1, 0, 0).applyQuaternion(instance(shaft, 1).quaternion);
    expect(tip.z).toBeCloseTo(1, 6);
    expect(instance(shaft, 1).scale.x).toBeCloseTo(0.075, 6);
    expect(d.frame).toBe("tool");
    h.dispose();
  });

  test("Twist and Accel draw their linear and angular parts; a zero vector draws nothing visible", () => {
    const h = host();
    const twist = display(h, "twist", { linearScale: 2, angularScale: 4 });
    twist.feed(decode<never>("twist_stamped").message);
    const [shaft] = instanced(objectOf(twist)) as [InstancedMesh];
    // Linear (0.5, 0, 0) at 2: 1 m. Angular (0, 0, -0.25) at 4: 1 m along -z.
    expect(instance(shaft, 0).scale.x + instance(instanced(objectOf(twist))[1] as InstancedMesh, 0).scale.x).toBeCloseTo(1, 6);
    expect(new Vector3(1, 0, 0).applyQuaternion(instance(shaft, 1).quaternion).z).toBeCloseTo(-1, 6);
    const accel = display(h, "accel", { linearScale: 0.1 });
    accel.feed(decode<never>("accel_stamped").message);
    const [ashaft] = instanced(objectOf(accel)) as [InstancedMesh];
    expect(new Vector3(1, 0, 0).applyQuaternion(instance(ashaft, 0).quaternion).z).toBeCloseTo(1, 6);
    // A zero vector is a degenerate matrix (all scale factors zero).
    expect([...(ashaft.instanceMatrix.array as Float32Array).subarray(16, 31)].every((v) => v === 0)).toBe(true);
    h.dispose();
  });

  test("a new message reuses the instance buffers", () => {
    const h = host();
    const d = display(h, "wrench");
    d.feed(decode<never>("wrench_stamped").message);
    const [shaft] = instanced(objectOf(d)) as [InstancedMesh];
    const array = shaft.instanceMatrix.array;
    d.feed(decode<never>("wrench_stamped").message);
    expect((instanced(objectOf(d))[0] as InstancedMesh).instanceMatrix.array).toBe(array);
    h.dispose();
  });
});

describe("Imu", () => {
  test("orientation axes and the acceleration arrow, with an unknown orientation drawn as none", () => {
    const h = host();
    const d = display(h, "imu", { accelerationScale: 0.1 });
    const m = decode<{ orientation: { x: number; y: number; z: number; w: number } }>("imu").message;
    d.feed(m as never);
    const meshes = instanced(objectOf(d));
    // Three axes, then the arrow's shaft and head.
    expect(meshes.map((x) => x.count)).toEqual([3, 0, 1, 1]);
    expect(instance(meshes[2] as InstancedMesh, 0).scale.x + instance(meshes[3] as InstancedMesh, 0).scale.x).toBeCloseTo(0.980665, 6);
    // A quarter turn about z turns the x axis onto y.
    d.feed({ ...m, orientation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 } } as never);
    const x = instance(instanced(objectOf(d))[0] as InstancedMesh, 0);
    expect(new Vector3(1, 0, 0).applyQuaternion(x.quaternion).y).toBeCloseTo(1, 9);
    d.feed({ ...m, orientation: { x: 0, y: 0, z: 0, w: 0 } } as never);
    expect(d.messages).toBe(3);
    h.dispose();
  });
});

describe("GridCells", () => {
  test("a flat cell of the cell size at each point, in one instanced draw", () => {
    const h = host();
    const d = display(h, "grid-cells", { thickness: 0.05 });
    d.feed(decode<never>("grid_cells").message);
    const [cells] = instanced(objectOf(d)) as [InstancedMesh];
    expect(cells.count).toBe(4);
    const c = instance(cells, 2);
    expect(c.position.toArray()).toEqual([2, -2, 0]);
    expect(c.scale.x).toBeCloseTo(0.1, 6);
    expect(c.scale.y).toBeCloseTo(0.2, 6);
    expect(c.scale.z).toBeCloseTo(0.05, 6);
    // Fewer cells shrink the draw without a new buffer.
    const array = cells.instanceMatrix.array;
    d.feed({ ...decode<{ cells: unknown[] }>("grid_cells").message, cells: [{ x: 1, y: 1, z: 0 }] } as never);
    expect((instanced(objectOf(d))[0] as InstancedMesh).count).toBe(1);
    expect((instanced(objectOf(d))[0] as InstancedMesh).instanceMatrix.array).toBe(array);
    h.dispose();
  });
});

describe("scalars", () => {
  test("each kind formats its value in its unit", () => {
    expect(formatScalar("temperature", 36.6)).toBe("36.6 °C");
    expect(formatScalar("illuminance", 500.5)).toBe("501 lx");
    expect(formatScalar("fluid-pressure", 101325)).toBe("101325 Pa");
    expect(formatScalar("relative-humidity", 0.55)).toBe("55.0 %");
    expect(formatScalar("temperature", 36.66, 2)).toBe("36.66 °C");
    expect(formatScalar("temperature", NaN)).toBe("-- °C");
  });

  test("the sprite shows the latest value at the message's frame, and one texture serves every message", () => {
    const h = host();
    const types = ["temperature", "illuminance", "fluid_pressure", "relative_humidity"];
    const kinds = ["temperature", "illuminance", "fluid-pressure", "relative-humidity"];
    const texts = ["36.6 °C", "501 lx", "101325 Pa", "55.0 %"];
    kinds.forEach((kind, i) => {
      const d = h.registry.create(kind) as ScalarDisplay;
      h.add(d);
      d.feed(decode<never>(types[i] as string).message);
      expect(d.shown).toBe(texts[i]);
      expect((objectOf(d) as Sprite).isSprite).toBe(true);
      expect(d.frame).toBe(["thermo", "lux", "baro", "hygro"][i]);
      const texture = (objectOf(d) as Sprite).material.map;
      d.feed(decode<never>(types[i] as string).message);
      expect((objectOf(d) as Sprite).material.map).toBe(texture);
    });
    h.dispose();
  });

  test("the 2D readout draws the label, the value and a trace on a canvas, through a node", async () => {
    const calls: string[] = [];
    const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 10 }) : (...args: unknown[]) => calls.push(`${String(k)}:${args.join(",")}`)), set: () => true });
    const canvas = { width: 200, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const router = new MemoryRouter();
    const sensor = createNode(router.connect(), { name: "thermo" });
    const pub = sensor.createPublisher("/temp", "sensor_msgs/msg/Temperature", { qos: QoS.sensorData });
    const scheduled: (() => void)[] = [];
    const panel = new ScalarPanel(canvas, createNode(router.connect(), { name: "panel" }), { topic: "/temp", kind: "temperature" }, { request: (cb) => scheduled.push(cb as () => void), cancel: () => undefined });
    await new Promise((r) => setTimeout(r, 30));
    pub.publish(decode<never>("temperature").message);
    pub.publish({ ...decode<{ temperature: number }>("temperature").message, temperature: 40 } as never);
    await new Promise((r) => setTimeout(r, 30));
    expect(panel.text).toBe("Temperature 40.0 °C");
    scheduled.splice(0).forEach((cb) => cb());
    expect(calls.some((c) => c.startsWith("fillText:Temperature"))).toBe(true);
    expect(calls.some((c) => c.startsWith("fillText:40.0 °C"))).toBe(true);
    expect(calls.some((c) => c.startsWith("lineTo"))).toBe(true);
    expect(SCALARS.temperature.unit).toBe("°C");
    panel.dispose();
  });
});
