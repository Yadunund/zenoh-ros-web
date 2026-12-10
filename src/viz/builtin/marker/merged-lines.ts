// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The line markers (LINE_STRIP, LINE_LIST, ARROW_STRIP) of one display drawn as instanced meshes: each
// segment is an instance holding its two ends in the display's frame (the fixed frame), their colours
// and the line's width, so any number of line markers costs one draw call for the opaque ones and one
// for the translucent ones (which blend and do not write depth). Members keep their points in their
// own frame and are written, transformed by their base matrix, into the shared buffers when one of
// them changed. The segment -> member table names the marker of a picked segment.

import {
  BufferAttribute,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  ShaderMaterial,
  type Matrix4,
  type Ray,
} from "three";
import type { BoxTester } from "../../pick.js";
import type { MarkerOwner } from "./visuals.js";

/** Floats per segment: start (3), start colour (4), end (3), end colour (4), width (1). */
const STRIDE = 15;
/** Floats per point of a member: x, y, z, r, g, b, a. */
export const LINE_POINT_FLOATS = 7;

const VERTEX = /* glsl */ `
in vec3 iStart;
in vec3 iEnd;
in vec4 iColorA;
in vec4 iColorB;
in float iWidth;
out vec4 vColor;
void main() {
  vec4 a = modelViewMatrix * vec4(iStart, 1.0);
  vec4 b = modelViewMatrix * vec4(iEnd, 1.0);
  float along = position.x;
  float side = position.y;
  vec3 d = b.xyz - a.xyz;
  float len = length(d);
  vec3 dir = len > 1e-9 ? d / len : vec3(1.0, 0.0, 0.0);
  vec3 pos = mix(a.xyz, b.xyz, along);
  vec3 toPoint = projectionMatrix[3][3] == 1.0 ? vec3(0.0, 0.0, -1.0) : normalize(pos);
  vec3 s = cross(dir, toPoint);
  float sl = length(s);
  s = sl > 1e-6 ? s / sl : vec3(0.0, 1.0, 0.0);
  pos += s * side * iWidth * 0.5 + dir * (along * 2.0 - 1.0) * iWidth * 0.5;
  gl_Position = projectionMatrix * vec4(pos, 1.0);
  vColor = mix(iColorA, iColorB, along);
}`;

const FRAGMENT = /* glsl */ `
in vec4 vColor;
void main() {
  if (vColor.a <= 0.0) discard;
  gl_FragColor = vColor;
}`;

/** One line marker: its points in its own frame (`LINE_POINT_FLOATS` per point), how they join, its width and where it is placed. */
export interface LineMember {
  /** x, y, z, r, g, b, a per point, in the marker's frame. */
  points: Float32Array;
  /** The number of points used. */
  count: number;
  /** True: consecutive points join (LINE_STRIP); false: pairs of points are segments (LINE_LIST). */
  strip: boolean;
  /** The width in metres. */
  width: number;
  /** True when a point's alpha is below 1: the member is drawn with the translucent segments. */
  translucent: boolean;
  /** The fixed frame from the marker's frame, times the marker pose; null hides the member. */
  base: Matrix4 | null;
  /** The marker, for picks. */
  owner: MarkerOwner | null;
}

/** The segments of one kind (opaque or translucent) in one instanced mesh. */
class Layer {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly material: ShaderMaterial;
  array = new Float32Array(0);
  private buffer: InstancedInterleavedBuffer | null = null;
  /** The member each segment belongs to. */
  readonly owners: LineMember[] = [];
  segments = 0;

  constructor(translucent: boolean) {
    this.material = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, side: DoubleSide, transparent: translucent, depthWrite: !translucent });
    this.geometry.setAttribute("position", new BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    this.geometry.instanceCount = 0;
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.userData["pickable"] = false;
  }

  /** Makes room for `segments` segments; the contents are rewritten after a call. */
  reserve(segments: number): void {
    const need = segments * STRIDE;
    if (this.array.length >= need) return;
    this.array = new Float32Array(Math.max(need, Math.ceil(this.array.length * 1.5), 256 * STRIDE));
    if (this.buffer) this.geometry.dispose();
    const buffer = new InstancedInterleavedBuffer(this.array, STRIDE, 1);
    buffer.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("iStart", new InterleavedBufferAttribute(buffer, 3, 0));
    this.geometry.setAttribute("iColorA", new InterleavedBufferAttribute(buffer, 4, 3));
    this.geometry.setAttribute("iEnd", new InterleavedBufferAttribute(buffer, 3, 7));
    this.geometry.setAttribute("iColorB", new InterleavedBufferAttribute(buffer, 4, 10));
    this.geometry.setAttribute("iWidth", new InterleavedBufferAttribute(buffer, 1, 14));
    this.buffer = buffer;
  }

  /** Draws the first `segments` segments of the array. */
  commit(segments: number): void {
    this.segments = segments;
    this.owners.length = segments;
    const buffer = this.buffer;
    if (buffer) {
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, segments * STRIDE);
      buffer.needsUpdate = true;
    }
    this.geometry.instanceCount = segments;
    this.mesh.visible = segments > 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}

/** The number of segments a member draws. */
function segmentsOf(m: LineMember): number {
  return m.strip ? Math.max(0, m.count - 1) : m.count >> 1;
}

/** A ray hit on a segment. */
export interface LineHit {
  /** The member hit. */
  member: LineMember;
  /** The distance along the ray. */
  distance: number;
  /** The x of the segment's point nearest to the ray, in the display's frame. */
  x: number;
  /** The y of that point. */
  y: number;
  /** The z of that point. */
  z: number;
}

/**
 * The line markers of a display in two instanced meshes (opaque and translucent) under `object`.
 * Members are added, touched when their points, style or base change, and removed; `flush` rewrites the
 * segment buffers once after any change.
 */
export class MergedLines {
  /** The group holding the two meshes. */
  readonly object = new Group();
  private readonly opaque = new Layer(false);
  private readonly translucent = new Layer(true);
  private readonly members = new Set<LineMember>();
  private dirty = false;

  /** Creates the meshes under `root`. */
  constructor(root: Group) {
    this.object.add(this.opaque.mesh, this.translucent.mesh);
    this.object.userData["pickable"] = false;
    root.add(this.object);
  }

  /** Adds a member; it is drawn from the next `flush`. */
  add(m: LineMember): void {
    this.members.add(m);
    this.dirty = true;
  }

  /** Removes a member. */
  remove(m: LineMember): void {
    if (this.members.delete(m)) this.dirty = true;
  }

  /** Records that a member changed. */
  touch(): void {
    this.dirty = true;
  }

  /** The number of members. */
  get size(): number {
    return this.members.size;
  }

  /** The number of segments drawn, opaque plus translucent. */
  get segmentCount(): number {
    return this.opaque.segments + this.translucent.segments;
  }

  /** The two meshes, opaque then translucent. */
  get meshes(): [Mesh<InstancedBufferGeometry, ShaderMaterial>, Mesh<InstancedBufferGeometry, ShaderMaterial>] {
    return [this.opaque.mesh, this.translucent.mesh];
  }

  /** The member drawing segment `index` of the opaque (false) or translucent (true) mesh. */
  ownerOf(translucent: boolean, index: number): LineMember | undefined {
    return (translucent ? this.translucent : this.opaque).owners[index];
  }

  /** Rewrites the segment buffers when a member changed since the last call. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    let nOpaque = 0;
    let nTranslucent = 0;
    for (const m of this.members) {
      if (!m.base) continue;
      if (m.translucent) nTranslucent += segmentsOf(m);
      else nOpaque += segmentsOf(m);
    }
    this.opaque.reserve(nOpaque);
    this.translucent.reserve(nTranslucent);
    let so = 0;
    let st = 0;
    for (const m of this.members) {
      if (!m.base) continue;
      if (m.translucent) st = write(m, this.translucent, st);
      else so = write(m, this.opaque, so);
    }
    this.opaque.commit(so);
    this.translucent.commit(st);
  }

  /** The nearest segment that passes within `threshold` metres of the ray, or within half its width. */
  pickRay(ray: Ray, threshold: number): LineHit | null {
    let best: LineHit | null = null;
    for (const layer of [this.opaque, this.translucent]) {
      const a = layer.array;
      for (let s = 0; s < layer.segments; s++) {
        const o = s * STRIDE;
        const reach = Math.max(threshold, (a[o + 14] as number) / 2);
        const hit = raySegment(ray, a[o] as number, a[o + 1] as number, a[o + 2] as number, a[o + 7] as number, a[o + 8] as number, a[o + 9] as number);
        if (hit.dist2 > reach * reach || hit.t < 0 || (best && hit.t >= best.distance)) continue;
        best = { member: layer.owners[s] as LineMember, distance: hit.t, x: hit.x, y: hit.y, z: hit.z };
      }
    }
    return best;
  }

  /** Calls `visit` once for each member with the middle or an end of a segment inside the box of `tester`, with that point. */
  pickBox(tester: BoxTester, visit: (member: LineMember, x: number, y: number, z: number) => void): void {
    const seen = new Set<LineMember>();
    for (const layer of [this.opaque, this.translucent]) {
      const a = layer.array;
      for (let s = 0; s < layer.segments; s++) {
        const member = layer.owners[s] as LineMember;
        if (seen.has(member)) continue;
        const o = s * STRIDE;
        const ax = a[o] as number;
        const ay = a[o + 1] as number;
        const az = a[o + 2] as number;
        const bx = a[o + 7] as number;
        const by = a[o + 8] as number;
        const bz = a[o + 9] as number;
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2;
        const mz = (az + bz) / 2;
        if (tester.test(mx, my, mz)) visit(member, mx, my, mz);
        else if (tester.test(ax, ay, az)) visit(member, ax, ay, az);
        else if (tester.test(bx, by, bz)) visit(member, bx, by, bz);
        else continue;
        seen.add(member);
      }
    }
  }

  /** Removes the meshes and frees their buffers. */
  dispose(): void {
    this.object.removeFromParent();
    this.opaque.dispose();
    this.translucent.dispose();
    this.members.clear();
  }
}

/** Writes the segments of `m` into `layer` from segment `s`; returns the next free segment. */
function write(m: LineMember, layer: Layer, s: number): number {
  const e = (m.base as Matrix4).elements;
  const e0 = e[0] as number;
  const e1 = e[1] as number;
  const e2 = e[2] as number;
  const e4 = e[4] as number;
  const e5 = e[5] as number;
  const e6 = e[6] as number;
  const e8 = e[8] as number;
  const e9 = e[9] as number;
  const e10 = e[10] as number;
  const e12 = e[12] as number;
  const e13 = e[13] as number;
  const e14 = e[14] as number;
  const p = m.points;
  const out = layer.array;
  const owners = layer.owners;
  const step = m.strip ? 1 : 2;
  const last = m.count - 1;
  for (let i = 0; i < last; i += step) {
    let o = s * STRIDE;
    for (let k = i * LINE_POINT_FLOATS, end = k + 2 * LINE_POINT_FLOATS; k < end; k += LINE_POINT_FLOATS) {
      const x = p[k] as number;
      const y = p[k + 1] as number;
      const z = p[k + 2] as number;
      out[o] = e0 * x + e4 * y + e8 * z + e12;
      out[o + 1] = e1 * x + e5 * y + e9 * z + e13;
      out[o + 2] = e2 * x + e6 * y + e10 * z + e14;
      out[o + 3] = p[k + 3] as number;
      out[o + 4] = p[k + 4] as number;
      out[o + 5] = p[k + 5] as number;
      out[o + 6] = p[k + 6] as number;
      o += 7;
    }
    out[o] = m.width;
    owners[s] = m;
    s++;
  }
  return s;
}

const closest = { t: 0, dist2: 0, x: 0, y: 0, z: 0 };

/** The closest approach of `ray` (unit direction) and the segment a-b: the distance along the ray, the squared distance between them and the segment's point. */
function raySegment(ray: Ray, ax: number, ay: number, az: number, bx: number, by: number, bz: number): typeof closest {
  const ox = ray.origin.x;
  const oy = ray.origin.y;
  const oz = ray.origin.z;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const wx = ox - ax;
  const wy = oy - ay;
  const wz = oz - az;
  const uu = ux * ux + uy * uy + uz * uz;
  const ud = ux * dx + uy * dy + uz * dz;
  const uw = ux * wx + uy * wy + uz * wz;
  const dw = dx * wx + dy * wy + dz * wz;
  const den = uu - ud * ud;
  // s is the parameter of the nearest point on the segment, clamped to its ends.
  let s = den > 1e-12 ? (uw - ud * dw) / den : 0;
  s = uu > 0 ? Math.min(1, Math.max(0, s)) : 0;
  const px = ax + ux * s;
  const py = ay + uy * s;
  const pz = az + uz * s;
  const t = (px - ox) * dx + (py - oy) * dy + (pz - oz) * dz;
  const qx = ox + dx * t - px;
  const qy = oy + dy * t - py;
  const qz = oz + dz * t - pz;
  closest.t = t;
  closest.dist2 = qx * qx + qy * qy + qz * qz;
  closest.x = px;
  closest.y = py;
  closest.z = pz;
  return closest;
}
