// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What a marker looks like, by type. A visual is created for a marker, updated in place when the
// marker is modified, placed from a base matrix (the fixed-frame pose of the marker) and disposed.
// Cubes, spheres, cylinders and arrows are instances in shared batches (one draw per shape and
// opacity, whatever the number of markers); line markers are segments of the display's `MergedLines`
// and text markers labels of its `MergedText` (one draw each); the list types have an instanced mesh
// of their own; points, triangles and meshes are objects under a group that carries the base matrix.

import { BufferGeometry, DynamicDrawUsage, Group, InterleavedBuffer, InterleavedBufferAttribute, Matrix4, Mesh, Points, Quaternion, Vector3, type Object3D, type ShaderMaterial } from "three";
import type { StandardMessages } from "../../../ros/index.js";
import { disposeObject, setAttribute } from "../../gpu.js";
import { InstancedShape, unitGeometry, type ShapeKind } from "../instances.js";
import { createPointsMaterial, setPointStyle, trackViewport } from "../points-material.js";
import { createShadedMaterial, setShadedStyle } from "../shaded-material.js";
import { LINE_POINT_FLOATS, type LineMember, type MergedLines } from "./merged-lines.js";
import type { MergedText, TextMember } from "./merged-text.js";
import { formatOf, resolveMeshUrl, type MeshLoader, type ResolveOptions } from "./mesh-loader.js";

export type Marker = StandardMessages["visualization_msgs/msg/Marker"];

/** The values of `visualization_msgs/msg/Marker.type`. */
export const MarkerType = {
  /** An arrow. */
  ARROW: 0,
  /** A cube. */
  CUBE: 1,
  /** A sphere. */
  SPHERE: 2,
  /** A cylinder. */
  CYLINDER: 3,
  /** A line through the points. */
  LINE_STRIP: 4,
  /** A line segment for each pair of points. */
  LINE_LIST: 5,
  /** A cube at each point. */
  CUBE_LIST: 6,
  /** A sphere at each point. */
  SPHERE_LIST: 7,
  /** A point at each point. */
  POINTS: 8,
  /** Text that faces the camera. */
  TEXT_VIEW_FACING: 9,
  /** A mesh loaded from `mesh_resource`. */
  MESH_RESOURCE: 10,
  /** A triangle for each three points. */
  TRIANGLE_LIST: 11,
  /** An arrow for each consecutive pair of points. */
  ARROW_STRIP: 12,
} as const;

/** What visuals need from the display that owns them. */
export interface VisualHost {
  readonly root: Group;
  readonly batches: BatchSet;
  /** The display's line markers. */
  readonly lines: MergedLines;
  /** The display's text markers. */
  readonly text: MergedText;
  readonly meshes: MeshLoader;
  readonly resolve: ResolveOptions;
  requestRender(): void;
  reportError(error: unknown): void;
}

export interface Visual {
  /** The marker type this visual draws; a marker of another type replaces it. */
  readonly type: number;
  /** Takes the marker's geometry and style; the visual is placed by the next `setBase`. */
  apply(marker: Marker): void;
  /** Places the visual at `base` (fixed frame from marker frame, times the marker pose); null hides it. */
  setBase(base: Matrix4 | null): void;
  /** Records which marker the visual draws, so that a pick of its geometry can name the marker. */
  tag(owner: MarkerOwner): void;
  dispose(): void;
}

/** The identity of a marker. */
export interface MarkerOwner {
  /** The marker's namespace. */
  ns: string;
  /** The marker's id. */
  id: number;
  /** The marker's type. */
  type: number;
}

const ONE = new Vector3(1, 1, 1);
const SCALE = new Vector3();
const tmpA = new Matrix4();
const tmpB = new Matrix4();
const tmpV = new Vector3();
const tmpQ = new Quaternion();
const X = new Vector3(1, 0, 0);
const ZERO_SCALE = new Matrix4().makeScale(0, 0, 0);

// ---- shared batches of single shapes ---------------------------------------------------------------

export interface Part {
  batch: Batch;
  slot: number;
  /** The part's matrix in the marker's frame of reference (relative to the marker pose). */
  local: Matrix4;
  /** The part's matrix in the fixed frame, as last placed. */
  world: Matrix4;
  rgb: [number, number, number];
  /** The marker the part belongs to. */
  owner?: MarkerOwner;
}

export class Batch {
  readonly shape: InstancedShape;
  readonly parts: Part[] = [];
  private readonly material: ShaderMaterial;
  constructor(kind: ShapeKind, alpha: number, root: Group) {
    this.material = createShadedMaterial({ alpha });
    this.shape = new InstancedShape(unitGeometry(kind), this.material, (previous, next) => {
      previous?.removeFromParent();
      root.add(next);
    });
  }

  add(part: Part): void {
    part.slot = this.parts.length;
    this.parts.push(part);
    this.shape.ensure(this.parts.length);
    this.write(part);
  }

  remove(part: Part): void {
    const last = this.parts.pop() as Part;
    if (last !== part) {
      this.parts[part.slot] = last;
      last.slot = part.slot;
      this.write(last);
    }
  }

  write(part: Part): void {
    this.shape.setMatrixAt(part.slot, part.world);
    this.shape.setColorAt(part.slot, part.rgb[0], part.rgb[1], part.rgb[2]);
  }

  commit(): void {
    this.shape.commit(this.parts.length);
  }

  dispose(): void {
    this.shape.dispose();
  }
}

/** The batches of a display, one per shape and opacity. Batches that changed are committed once per update. */
export class BatchSet {
  private readonly map = new Map<string, Batch>();
  private readonly changed = new Set<Batch>();
  constructor(private readonly root: Group) {}

  get(kind: ShapeKind, alpha: number): Batch {
    const q = Math.round(Math.min(1, Math.max(0, alpha)) * 20) / 20;
    const key = `${kind}|${q}`;
    let b = this.map.get(key);
    if (!b) {
      b = new Batch(kind, q, this.root);
      this.map.set(key, b);
    }
    return b;
  }

  touch(batch: Batch): void {
    this.changed.add(batch);
  }

  /** The batch drawn by `mesh`, if it is one of this set's. */
  batchOf(mesh: object): Batch | undefined {
    for (const b of this.map.values()) if (b.shape.mesh === mesh) return b;
    return undefined;
  }

  /** Uploads the batches that changed since the last call; true when there were any. */
  flush(): boolean {
    for (const b of this.changed) b.commit();
    const any = this.changed.size > 0;
    this.changed.clear();
    return any;
  }

  /** The number of batches and of instances in them, for tests and diagnostics. */
  get stats(): { batches: number; instances: number } {
    let instances = 0;
    for (const b of this.map.values()) instances += b.parts.length;
    return { batches: this.map.size, instances };
  }

  dispose(): void {
    for (const b of this.map.values()) b.dispose();
    this.map.clear();
    this.changed.clear();
  }
}

/** `out` = `a` x `b` for matrices whose last row is (0, 0, 0, 1) (rotations, scales and translations); `out` may be `a` or `b`. Returns `out`. */
export function multiplyAffine(out: Matrix4, a: Matrix4, b: Matrix4): Matrix4 {
  const x = a.elements;
  const y = b.elements;
  const a0 = x[0] as number, a1 = x[1] as number, a2 = x[2] as number;
  const a4 = x[4] as number, a5 = x[5] as number, a6 = x[6] as number;
  const a8 = x[8] as number, a9 = x[9] as number, a10 = x[10] as number;
  const a12 = x[12] as number, a13 = x[13] as number, a14 = x[14] as number;
  const b0 = y[0] as number, b1 = y[1] as number, b2 = y[2] as number;
  const b4 = y[4] as number, b5 = y[5] as number, b6 = y[6] as number;
  const b8 = y[8] as number, b9 = y[9] as number, b10 = y[10] as number;
  const b12 = y[12] as number, b13 = y[13] as number, b14 = y[14] as number;
  const o = out.elements;
  o[0] = a0 * b0 + a4 * b1 + a8 * b2;
  o[1] = a1 * b0 + a5 * b1 + a9 * b2;
  o[2] = a2 * b0 + a6 * b1 + a10 * b2;
  o[3] = 0;
  o[4] = a0 * b4 + a4 * b5 + a8 * b6;
  o[5] = a1 * b4 + a5 * b5 + a9 * b6;
  o[6] = a2 * b4 + a6 * b5 + a10 * b6;
  o[7] = 0;
  o[8] = a0 * b8 + a4 * b9 + a8 * b10;
  o[9] = a1 * b8 + a5 * b9 + a9 * b10;
  o[10] = a2 * b8 + a6 * b9 + a10 * b10;
  o[11] = 0;
  o[12] = a0 * b12 + a4 * b13 + a8 * b14 + a12;
  o[13] = a1 * b12 + a5 * b13 + a9 * b14 + a13;
  o[14] = a2 * b12 + a6 * b13 + a10 * b14 + a14;
  o[15] = 1;
  return out;
}

const ARROW_KINDS: readonly ShapeKind[] = ["shaft", "head"];
const CUBE_KINDS: readonly ShapeKind[] = ["cube"];
const SPHERE_KINDS: readonly ShapeKind[] = ["sphere"];
const CYLINDER_KINDS: readonly ShapeKind[] = ["cylinder"];

/** Cube, sphere, cylinder and arrow markers: instances in shared batches, written when placed. */
export class ShapeVisual implements Visual {
  private parts: Part[] = [];
  private base: Matrix4 | null = null;
  private alphaKey = -1;
  private owner: MarkerOwner | null = null;

  constructor(
    readonly type: number,
    private readonly host: VisualHost,
  ) {}

  apply(m: Marker): void {
    const kinds = this.type === MarkerType.ARROW ? ARROW_KINDS : this.type === MarkerType.CUBE ? CUBE_KINDS : this.type === MarkerType.SPHERE ? SPHERE_KINDS : CYLINDER_KINDS;
    const alpha = Math.round(m.color.a * 20) / 20;
    if (alpha !== this.alphaKey || this.parts.length !== kinds.length) {
      this.release();
      this.alphaKey = alpha;
      this.parts = kinds.map((k) => ({ batch: this.host.batches.get(k, m.color.a), slot: 0, local: new Matrix4(), world: new Matrix4(), rgb: [1, 1, 1], ...(this.owner ? { owner: this.owner } : {}) }));
      for (const p of this.parts) p.batch.add(p);
    }
    const s = m.scale;
    if (this.type === MarkerType.ARROW) {
      const pts = m.points;
      if (pts.length >= 2) {
        const a = pts[0] as Marker["points"][number];
        const b = pts[1] as Marker["points"][number];
        const dir = tmpV.set(b.x - a.x, b.y - a.y, b.z - a.z);
        const length = dir.length();
        const headLength = s.z > 0 ? Math.min(s.z, length) : length * 0.23;
        const shaftLength = Math.max(0, length - headLength);
        tmpQ.setFromUnitVectors(X, length > 0 ? dir.multiplyScalar(1 / length) : X);
        tmpA.compose(tmpV.set(a.x, a.y, a.z), tmpQ, ONE);
        (this.parts[0] as Part).local.copy(tmpA).multiply(tmpB.makeScale(shaftLength, s.x, s.x));
        (this.parts[1] as Part).local.copy(tmpA).multiply(tmpB.makeTranslation(shaftLength, 0, 0)).multiply(tmpA.makeScale(headLength, s.y, s.y));
      } else {
        const shaft = s.x * 0.77;
        (this.parts[0] as Part).local.makeScale(shaft, s.y, s.y);
        (this.parts[1] as Part).local.makeTranslation(shaft, 0, 0).multiply(tmpA.makeScale(s.x * 0.23, s.z, s.z));
      }
    } else {
      (this.parts[0] as Part).local.makeScale(s.x, s.y, s.z);
    }
    for (const p of this.parts) {
      p.rgb[0] = m.color.r;
      p.rgb[1] = m.color.g;
      p.rgb[2] = m.color.b;
    }
  }

  tag(owner: MarkerOwner): void {
    this.owner = owner;
    for (const p of this.parts) p.owner = owner;
  }

  setBase(base: Matrix4 | null): void {
    if (base) {
      this.base ??= new Matrix4();
      this.base.copy(base);
    } else this.base = null;
    this.place();
  }

  private place(): void {
    for (const p of this.parts) {
      if (this.base) multiplyAffine(p.world, this.base, p.local);
      else p.world.copy(ZERO_SCALE);
      p.batch.write(p);
      this.host.batches.touch(p.batch);
    }
  }

  private release(): void {
    for (const p of this.parts) {
      p.batch.remove(p);
      this.host.batches.touch(p.batch);
    }
    this.parts = [];
  }

  dispose(): void {
    this.release();
  }
}

// ---- visuals that own an object ------------------------------------------------------------------------

abstract class GroupVisual implements Visual {
  protected readonly group = new Group();
  constructor(
    readonly type: number,
    protected readonly host: VisualHost,
  ) {
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    host.root.add(this.group);
  }

  abstract apply(m: Marker): void;

  tag(owner: MarkerOwner): void {
    this.group.userData["marker"] = owner;
  }

  setBase(base: Matrix4 | null): void {
    if (!base) {
      this.group.visible = false;
      return;
    }
    this.group.matrix.copy(base);
    this.group.matrixWorldNeedsUpdate = true;
    this.group.visible = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    disposeObject(this.group);
  }
}

/** LINE_STRIP, LINE_LIST and ARROW_STRIP: segments of the display's merged lines, with a width in metres and optional per-point colours. */
export class LineVisual implements Visual {
  private readonly member: LineMember;
  constructor(
    readonly type: number,
    private readonly host: VisualHost,
  ) {
    this.member = { points: new Float32Array(0), count: 0, strip: type !== MarkerType.LINE_LIST, width: 0.02, translucent: false, base: null, owner: null };
    host.lines.add(this.member);
  }

  apply(m: Marker): void {
    const member = this.member;
    const pts = m.points;
    const n = pts.length;
    if (member.points.length < n * LINE_POINT_FLOATS) member.points = new Float32Array(n * LINE_POINT_FLOATS);
    const a = member.points;
    const perPoint = m.colors.length === n;
    let minAlpha = 1;
    for (let i = 0; i < n; i++) {
      const p = pts[i] as Marker["points"][number];
      const c = perPoint ? (m.colors[i] as Marker["colors"][number]) : m.color;
      const o = i * LINE_POINT_FLOATS;
      a[o] = p.x;
      a[o + 1] = p.y;
      a[o + 2] = p.z;
      a[o + 3] = c.r;
      a[o + 4] = c.g;
      a[o + 5] = c.b;
      a[o + 6] = c.a;
      if (c.a < minAlpha) minAlpha = c.a;
    }
    member.count = n;
    member.width = m.scale.x > 0 ? m.scale.x : 0.02;
    member.translucent = minAlpha < 1;
    this.host.lines.touch();
  }

  setBase(base: Matrix4 | null): void {
    const m = this.member;
    if (base) (m.base ??= new Matrix4()).copy(base);
    else m.base = null;
    this.host.lines.touch();
  }

  tag(owner: MarkerOwner): void {
    this.member.owner = owner;
  }

  dispose(): void {
    this.host.lines.remove(this.member);
  }
}

/** CUBE_LIST and SPHERE_LIST: one instanced mesh, one instance per point. */
export class ListVisual extends GroupVisual {
  private readonly material = createShadedMaterial();
  private readonly shape: InstancedShape;
  constructor(type: number, host: VisualHost) {
    super(type, host);
    this.shape = new InstancedShape(unitGeometry(type === MarkerType.CUBE_LIST ? "cube" : "sphere"), this.material, (previous, next) => {
      previous?.removeFromParent();
      this.group.add(next);
    });
  }

  apply(m: Marker): void {
    const pts = m.points;
    const n = pts.length;
    this.shape.ensure(n);
    const perPoint = m.colors.length === n;
    const s = m.scale;
    let alpha = m.color.a;
    for (let i = 0; i < n; i++) {
      const p = pts[i] as Marker["points"][number];
      this.shape.setMatrixAt(i, tmpA.compose(tmpV.set(p.x, p.y, p.z), tmpQ.set(0, 0, 0, 1), SCALE.set(s.x, s.y, s.z)));
      const c = perPoint ? (m.colors[i] as Marker["colors"][number]) : m.color;
      this.shape.setColorAt(i, c.r, c.g, c.b);
      if (perPoint && i === 0) alpha = c.a;
    }
    setShadedStyle(this.material, { alpha });
    this.shape.commit(n);
  }

  override dispose(): void {
    this.shape.dispose();
    super.dispose();
  }
}

/** POINTS: square points of the marker's width in metres, with per-point colours. */
export class PointsVisual extends GroupVisual {
  private readonly material = createPointsMaterial();
  private readonly geometry = new BufferGeometry();
  private readonly points: Points;
  private array = new Float32Array(0);
  private buffer: InterleavedBuffer | null = null;
  constructor(type: number, host: VisualHost) {
    super(type, host);
    setPointStyle(this.material, { mode: "vertex", sizeMetres: true });
    this.points = new Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    trackViewport(this.points, this.material);
    this.group.add(this.points);
  }

  apply(m: Marker): void {
    const pts = m.points;
    const n = pts.length;
    if (this.array.length < n * 7) this.array = new Float32Array(Math.max(n * 7, Math.ceil(this.array.length * 1.5), 64 * 7));
    const array = this.array;
    const perPoint = m.colors.length === n;
    let minAlpha = 1;
    for (let i = 0; i < n; i++) {
      const p = pts[i] as Marker["points"][number];
      const c = perPoint ? (m.colors[i] as Marker["colors"][number]) : m.color;
      const o = i * 7;
      array[o] = p.x;
      array[o + 1] = p.y;
      array[o + 2] = p.z;
      array[o + 3] = c.r;
      array[o + 4] = c.g;
      array[o + 5] = c.b;
      array[o + 6] = c.a;
      if (c.a < minAlpha) minAlpha = c.a;
    }
    if (!this.buffer || this.buffer.array !== array) {
      if (this.buffer) this.geometry.dispose();
      const buffer = new InterleavedBuffer(array, 7);
      buffer.setUsage(DynamicDrawUsage);
      this.geometry.setAttribute("aX", new InterleavedBufferAttribute(buffer, 1, 0));
      this.geometry.setAttribute("aY", new InterleavedBufferAttribute(buffer, 1, 1));
      this.geometry.setAttribute("aZ", new InterleavedBufferAttribute(buffer, 1, 2));
      this.geometry.setAttribute("aColor", new InterleavedBufferAttribute(buffer, 4, 3));
      this.buffer = buffer;
    } else {
      this.buffer.needsUpdate = true;
    }
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, n * 7);
    this.geometry.setDrawRange(0, n);
    setPointStyle(this.material, { size: m.scale.x > 0 ? m.scale.x : 0.05 });
    this.material.transparent = minAlpha < 1;
  }
}

/** TEXT_VIEW_FACING: a label of the display's merged text that faces the camera, centred on the marker's position, `scale.z` metres high per line. */
export class TextVisual implements Visual {
  private readonly member: TextMember = { text: "", height: 0.1, rgba: [1, 1, 1, 1], base: null, owner: null };
  constructor(
    readonly type: number,
    private readonly host: VisualHost,
  ) {
    host.text.add(this.member);
  }

  apply(m: Marker): void {
    const t = this.member;
    t.text = m.text;
    t.height = m.scale.z > 0 ? m.scale.z : 0.1;
    t.rgba[0] = m.color.r;
    t.rgba[1] = m.color.g;
    t.rgba[2] = m.color.b;
    t.rgba[3] = m.color.a;
    this.host.text.touch();
  }

  setBase(base: Matrix4 | null): void {
    const m = this.member;
    if (base) (m.base ??= new Matrix4()).copy(base);
    else m.base = null;
    this.host.text.touch();
  }

  tag(owner: MarkerOwner): void {
    this.member.owner = owner;
  }

  dispose(): void {
    this.host.text.remove(this.member);
  }
}

/** TRIANGLE_LIST: three points per triangle, flat shaded, with a colour per vertex, per triangle or for the whole marker. */
export class TriangleVisual extends GroupVisual {
  private readonly geometry = new BufferGeometry();
  private readonly material = createShadedMaterial({ vertexColors: true, doubleSided: true });
  private positions: Float32Array | null = null;
  private normals: Float32Array | null = null;
  private colors: Float32Array | null = null;
  constructor(type: number, host: VisualHost) {
    super(type, host);
    const mesh = new Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  apply(m: Marker): void {
    const pts = m.points;
    const n = pts.length - (pts.length % 3);
    if (!this.positions || this.positions.length !== n * 3) {
      this.positions = new Float32Array(n * 3);
      this.normals = new Float32Array(n * 3);
      this.colors = new Float32Array(n * 4);
    }
    const pos = this.positions;
    const nor = this.normals as Float32Array;
    const col = this.colors as Float32Array;
    const perVertex = m.colors.length === pts.length;
    // RViz's triangle list also takes one colour per triangle.
    const perFace = !perVertex && n > 0 && m.colors.length === n / 3;
    let minAlpha = 1;
    for (let i = 0; i < n; i++) {
      const p = pts[i] as Marker["points"][number];
      pos[i * 3] = p.x;
      pos[i * 3 + 1] = p.y;
      pos[i * 3 + 2] = p.z;
      const c = perVertex ? (m.colors[i] as Marker["colors"][number]) : perFace ? (m.colors[(i / 3) | 0] as Marker["colors"][number]) : m.color;
      col[i * 4] = c.r;
      col[i * 4 + 1] = c.g;
      col[i * 4 + 2] = c.b;
      col[i * 4 + 3] = c.a;
      if (c.a < minAlpha) minAlpha = c.a;
    }
    for (let t = 0; t + 2 < n; t += 3) {
      const o = t * 3;
      const ux = (pos[o + 3] as number) - (pos[o] as number);
      const uy = (pos[o + 4] as number) - (pos[o + 1] as number);
      const uz = (pos[o + 5] as number) - (pos[o + 2] as number);
      const vx = (pos[o + 6] as number) - (pos[o] as number);
      const vy = (pos[o + 7] as number) - (pos[o + 1] as number);
      const vz = (pos[o + 8] as number) - (pos[o + 2] as number);
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      for (let k = 0; k < 3; k++) {
        nor[o + k * 3] = nx;
        nor[o + k * 3 + 1] = ny;
        nor[o + k * 3 + 2] = nz;
      }
    }
    setAttribute(this.geometry, "position", pos, 3);
    setAttribute(this.geometry, "normal", nor, 3);
    setAttribute(this.geometry, "aColor", col, 4);
    this.geometry.setDrawRange(0, n);
    this.material.transparent = minAlpha < 1;
    this.material.depthWrite = minAlpha >= 1;
  }
}

/** MESH_RESOURCE: a mesh fetched from a URL or embedded in the marker, loaded once and shared. */
export class MeshVisual extends GroupVisual {
  private key = "";
  private object: Object3D | null = null;
  private placeholder: Mesh | null = null;
  private materials: ShaderMaterial[] = [];
  private generation = 0;
  private marker: Marker | null = null;

  apply(m: Marker): void {
    this.marker = m;
    const embedded = m.mesh_file.data.length > 0;
    const url = embedded ? null : resolveMeshUrl(m.mesh_resource, this.host.resolve);
    const key = embedded ? `embedded:${m.mesh_file.filename}:${m.mesh_file.data.length}:${m.ns}/${m.id}` : (url ?? `unresolved:${m.mesh_resource}`);
    if (key !== this.key) {
      this.key = key;
      this.clear();
      const generation = ++this.generation;
      let loading: Promise<Object3D> | null = null;
      if (embedded) {
        const bytes = new Uint8Array(m.mesh_file.data);
        if (formatOf(m.mesh_file.filename, bytes) === "unknown") this.fail(new Error(`marker mesh "${m.mesh_file.filename}" has an unknown format`));
        else loading = this.host.meshes.fromBytes(key, m.mesh_file.filename, bytes);
      } else if (url) loading = this.host.meshes.load(url, m.mesh_resource);
      else this.fail(new Error(`mesh resource "${m.mesh_resource}" cannot be fetched: set the meshBaseUrl option for package:// and file:// URIs`));
      loading
        ?.then((template) => {
          if (generation !== this.generation) return;
          this.show(template);
        })
        .catch((e: unknown) => {
          if (generation === this.generation) this.fail(e);
        });
    } else {
      this.style();
    }
    this.scaleTo(m);
  }

  private show(template: Object3D): void {
    const object = template.clone(true);
    this.object = object;
    this.materials = [];
    const embedded = this.marker?.mesh_use_embedded_materials === true;
    object.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      if (!embedded) {
        const material = createShadedMaterial({ doubleSided: true });
        mesh.material = material;
        this.materials.push(material);
      }
    });
    this.group.add(object);
    this.style();
    if (this.marker) this.scaleTo(this.marker);
    this.host.requestRender();
  }

  private style(): void {
    const m = this.marker;
    if (!m) return;
    for (const material of this.materials) setShadedStyle(material, { color: ((Math.round(m.color.r * 255) << 16) | (Math.round(m.color.g * 255) << 8) | Math.round(m.color.b * 255)) >>> 0, alpha: m.color.a });
  }

  private scaleTo(m: Marker): void {
    const s = m.scale;
    const x = s.x || 1;
    const y = s.y || 1;
    const z = s.z || 1;
    this.object?.scale.set(x, y, z);
    this.placeholder?.scale.set(x, y, z);
  }

  /** Shows a translucent cube where the mesh would be, and reports why. */
  private fail(e: unknown): void {
    this.host.reportError(e);
    if (this.placeholder) return;
    const material = createShadedMaterial({ color: 0xcccccc, alpha: 0.4 });
    this.materials.push(material);
    this.placeholder = new Mesh(unitGeometry("cube"), material);
    this.group.add(this.placeholder);
    if (this.marker) this.scaleTo(this.marker);
    this.host.requestRender();
  }

  private clear(): void {
    this.object?.removeFromParent();
    this.object = null;
    if (this.placeholder) {
      this.placeholder.removeFromParent();
      this.placeholder.geometry.dispose();
      this.placeholder = null;
    }
    for (const m of this.materials) m.dispose();
    this.materials = [];
  }

  /** The geometry belongs to the loader's template and is freed with it. */
  override dispose(): void {
    this.generation++;
    this.clear();
    this.group.removeFromParent();
  }
}

export function createVisual(type: number, host: VisualHost): Visual | null {
  switch (type) {
    case MarkerType.ARROW:
    case MarkerType.CUBE:
    case MarkerType.SPHERE:
    case MarkerType.CYLINDER:
      return new ShapeVisual(type, host);
    case MarkerType.LINE_STRIP:
    case MarkerType.LINE_LIST:
    case MarkerType.ARROW_STRIP:
      return new LineVisual(type === MarkerType.ARROW_STRIP ? MarkerType.LINE_STRIP : type, host);
    case MarkerType.CUBE_LIST:
    case MarkerType.SPHERE_LIST:
      return new ListVisual(type, host);
    case MarkerType.POINTS:
      return new PointsVisual(type, host);
    case MarkerType.TEXT_VIEW_FACING:
      return new TextVisual(type, host);
    case MarkerType.TRIANGLE_LIST:
      return new TriangleVisual(type, host);
    case MarkerType.MESH_RESOURCE:
      return new MeshVisual(type, host);
    default:
      return null;
  }
}
