// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The ParticleCloud display of nav2_rviz_plugins: the particles of `nav2_msgs/ParticleCloud` (AMCL's
// `particle_cloud`) as flat arrows (three line segments each), solid 3D arrows or axes, each scaled by
// its weight: length = clamp(weight * (max - min) + min, min, max). The display registers the two
// nav2_msgs definitions it reads on the node when they are missing.

import { BufferGeometry, Group, LineBasicMaterial, LineSegments, Quaternion, Vector3, type Intersection } from "three";
import type { PickDetails } from "../pick.js";
import type { Converter } from "../registry.js";
import { setAttribute } from "../gpu.js";
import { PoseGlyphs, type GlyphOptions } from "./pose-glyphs.js";

/** The message type of the display. */
export const PARTICLE_CLOUD_TYPE = "nav2_msgs/msg/ParticleCloud";

/** The definitions of `nav2_msgs/msg/ParticleCloud` and `nav2_msgs/msg/Particle` (nav2_msgs, Apache-2.0), comments removed. */
export const PARTICLE_CLOUD_DEFINITIONS: Readonly<Record<string, string>> = {
  "nav2_msgs/msg/Particle": "geometry_msgs/Pose pose\nfloat64 weight",
  "nav2_msgs/msg/ParticleCloud": "std_msgs/Header header\nParticle[] particles",
};

/** Options of the `particle-cloud` display. */
export interface ParticleCloudOptions {
  /** `arrow-flat` (default; RViz's "Arrow (Flat)"), `arrow-3d` or `axes`. */
  shape?: "arrow-flat" | "arrow-3d" | "axes";
  /** Arrow colour as 0xRRGGBB. Default 0xff1900. Axes are red, green and blue. */
  color?: number;
  /** Arrow opacity from 0 to 1. Default 1. */
  alpha?: number;
  /** The length of a particle of weight 0, in metres. Default 0.02. */
  minLength?: number;
  /** The length of a particle of weight 1 and the longest drawn. Default 0.3. */
  maxLength?: number;
}

type Particle = { pose: { position: { x: number; y: number; z: number }; orientation: { x: number; y: number; z: number; w: number } }; weight: number };
type ParticleCloud = { header: unknown; particles: Particle[] };

// The proportions of rviz_rendering's arrow and axes in the plugin, relative to the shaft length.
const SHAFT_DIAMETER = 0.0435;
const HEAD_LENGTH = 0.3043;
const HEAD_DIAMETER = 0.1304;

interface State {
  options: Required<ParticleCloudOptions>;
  flat: LineSegments;
  positions: Float32Array;
  glyphs: PoseGlyphs;
  last: ParticleCloud | null;
}

const states = new WeakMap<Group, State>();
const q = new Quaternion();
const v = new Vector3();
const origin = new Vector3();

function resolve(o: ParticleCloudOptions): Required<ParticleCloudOptions> {
  const minLength = o.minLength ?? 0.02;
  return { shape: o.shape ?? "arrow-flat", color: o.color ?? 0xff1900, alpha: o.alpha ?? 1, minLength, maxLength: Math.max(minLength, o.maxLength ?? 0.3) };
}

/** The drawn length of a particle of `weight`, as the plugin computes it. */
export function particleLength(weight: number, minLength: number, maxLength: number): number {
  return Math.min(Math.max(weight * (maxLength - minLength) + minLength, minLength), maxLength);
}

function glyphOptions(o: Required<ParticleCloudOptions>): GlyphOptions {
  return { shape: o.shape === "axes" ? "axes" : "arrow", color: o.color, alpha: o.alpha, shaftLength: 1, shaftDiameter: SHAFT_DIAMETER, headLength: HEAD_LENGTH, headDiameter: HEAD_DIAMETER, axesLength: 1, axesDiameter: SHAFT_DIAMETER };
}

function style(s: State): void {
  const m = s.flat.material as LineBasicMaterial;
  m.color.setHex(s.options.color);
  m.opacity = s.options.alpha;
  m.transparent = s.options.alpha < 1;
  m.needsUpdate = true;
}

/** RViz's nav2 ParticleCloud: weighted arrows or axes at every particle of a `nav2_msgs/ParticleCloud`. */
export const particleCloudConverter: Converter<ParticleCloud, Group, ParticleCloudOptions> = {
  messageType: PARTICLE_CLOUD_TYPE,
  qos: { reliability: "best_effort", durability: "volatile", history: "keep_last", depth: 5 },
  create(options, context) {
    const registry = context.node?.context.registry;
    if (registry && !registry.hasMessage(PARTICLE_CLOUD_TYPE)) context.node?.context.registerDefinitions(PARTICLE_CLOUD_DEFINITIONS);
    const root = new Group();
    const flat = new LineSegments(new BufferGeometry(), new LineBasicMaterial());
    flat.frustumCulled = false;
    const o = resolve(options);
    const glyphs = new PoseGlyphs(glyphOptions(o));
    root.add(flat, glyphs.root);
    const s: State = { options: o, flat, positions: new Float32Array(0), glyphs, last: null };
    style(s);
    states.set(root, s);
    return root;
  },
  update(root, msg) {
    const s = states.get(root) as State;
    s.last = msg;
    const o = s.options;
    const n = msg.particles.length;
    if (o.shape === "arrow-flat") {
      s.glyphs.commit(0);
      s.glyphs.root.visible = false;
      s.flat.visible = true;
      const need = n * 18;
      if (s.positions.length < need) s.positions = new Float32Array(Math.max(need, s.positions.length * 2));
      const a = s.positions;
      for (let i = 0; i < n; i++) {
        const p = msg.particles[i] as Particle;
        const len = particleLength(p.weight, o.minLength, o.maxLength);
        const { x, y, z } = p.pose.position;
        q.set(p.pose.orientation.x, p.pose.orientation.y, p.pose.orientation.z, p.pose.orientation.w);
        origin.set(x, y, z);
        const tip = v.set(len, 0, 0).applyQuaternion(q).add(origin);
        const tx = tip.x;
        const ty = tip.y;
        const tz = tip.z;
        const k = i * 18;
        a[k] = x;
        a[k + 1] = y;
        a[k + 2] = z;
        a[k + 3] = a[k + 6] = a[k + 12] = tx;
        a[k + 4] = a[k + 7] = a[k + 13] = ty;
        a[k + 5] = a[k + 8] = a[k + 14] = tz;
        v.set(0.75 * len, 0.2 * len, 0).applyQuaternion(q).add(origin);
        a[k + 9] = v.x;
        a[k + 10] = v.y;
        a[k + 11] = v.z;
        v.set(0.75 * len, -0.2 * len, 0).applyQuaternion(q).add(origin);
        a[k + 15] = v.x;
        a[k + 16] = v.y;
        a[k + 17] = v.z;
      }
      setAttribute(s.flat.geometry, "position", a, 3);
      s.flat.geometry.setDrawRange(0, n * 6);
      return;
    }
    s.flat.visible = false;
    s.flat.geometry.setDrawRange(0, 0);
    s.glyphs.root.visible = true;
    s.glyphs.ensure(n);
    for (let i = 0; i < n; i++) {
      const p = msg.particles[i] as Particle;
      const { position: c, orientation: r } = p.pose;
      s.glyphs.set(i, c.x, c.y, c.z, r.x, r.y, r.z, r.w, particleLength(p.weight, o.minLength, o.maxLength));
    }
    s.glyphs.commit(n);
  },
  describePick(root, hit: Intersection): PickDetails | null {
    const s = states.get(root);
    const m = s?.last;
    if (!s || !m) return null;
    const i = hit.instanceId !== undefined ? s.glyphs.poseIndex(hit.object, hit.instanceId) : hit.object === s.flat && hit.index !== undefined ? Math.floor(hit.index / 6) : -1;
    const p = i >= 0 ? m.particles[i] : undefined;
    if (!p) return null;
    const { position: c, orientation: r } = p.pose;
    return { kind: "pose", index: i, pose: { position: { x: c.x, y: c.y, z: c.z }, orientation: { x: r.x, y: r.y, z: r.z, w: r.w } } };
  },
  setOptions(root, options) {
    const s = states.get(root) as State;
    const before = s.options.shape;
    s.options = resolve(options);
    s.glyphs.setOptions(glyphOptions(s.options));
    if (before !== s.options.shape) s.glyphs.commit(0);
    style(s);
    if (s.last) particleCloudConverter.update(root, s.last, undefined as never);
  },
  dispose(root) {
    const s = states.get(root);
    if (!s) return;
    s.glyphs.dispose();
    s.flat.geometry.dispose();
    (s.flat.material as LineBasicMaterial).dispose();
    s.last = null;
    states.delete(root);
  },
};
