// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Arrows or axes at a list of poses, drawn as instanced solids: an arrow is two instances (shaft and
// head), a set of axes three (one cylinder per axis).

import { Group, Matrix4, Quaternion, Vector3, type InstancedMesh } from "three";
import { InstancedShape, unitGeometry } from "./instances.js";
import { createShadedMaterial, setShadedStyle } from "./shaded-material.js";

export interface GlyphOptions {
  shape?: "arrow" | "axes";
  /** Arrow colour as 0xRRGGBB; axes are red, green and blue. */
  color?: number;
  alpha?: number;
  /** Arrow shaft length in metres. */
  shaftLength?: number;
  shaftDiameter?: number;
  headLength?: number;
  headDiameter?: number;
  /** Length and diameter of each axis. */
  axesLength?: number;
  axesDiameter?: number;
}

export const DEFAULT_ARROW = { shaftLength: 0.7, shaftDiameter: 0.05, headLength: 0.3, headDiameter: 0.12, axesLength: 1, axesDiameter: 0.1 };

const m = new Matrix4();
const base = new Matrix4();
const local = new Matrix4();
const pos = new Vector3();
const quat = new Quaternion();
const scale = new Vector3();
const AXIS_ROTATIONS = [new Quaternion(), new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2)];
const AXIS_COLORS = [
  [1, 0.1, 0.1],
  [0.1, 1, 0.1],
  [0.2, 0.3, 1],
] as const;

export class PoseGlyphs {
  readonly root = new Group();
  private options: Required<GlyphOptions>;
  private readonly shaft: InstancedShape;
  private readonly head: InstancedShape;
  private readonly material = createShadedMaterial();
  private count = 0;

  constructor(options: GlyphOptions = {}) {
    this.options = { shape: "arrow", color: 0xff5533, alpha: 1, ...DEFAULT_ARROW, ...stripUndefined(options) };
    const replace = (previous: InstancedMesh | null, next: InstancedMesh): void => {
      previous?.removeFromParent();
      this.root.add(next);
    };
    this.shaft = new InstancedShape(unitGeometry("shaft"), this.material, replace);
    this.head = new InstancedShape(unitGeometry("head"), this.material, replace);
    this.root.matrixAutoUpdate = true;
    this.apply();
  }

  /** The number of poses drawn. */
  get length(): number {
    return this.count;
  }

  /** The index of the pose that instance `instanceId` of `mesh` belongs to; -1 when `mesh` is not one of the glyphs'. */
  poseIndex(mesh: object, instanceId: number): number {
    if (mesh === this.shaft.mesh) return Math.floor(instanceId / (this.options.shape === "arrow" ? 1 : 3));
    if (mesh === this.head.mesh) return instanceId;
    return -1;
  }

  /** Instance sets that were replaced by larger ones, for diagnostics. */
  get growths(): number {
    return this.shaft.growths + this.head.growths;
  }

  setOptions(options: GlyphOptions): void {
    const before = this.options.shape;
    this.options = { ...this.options, ...stripUndefined(options) };
    if (before !== this.options.shape) {
      this.shaft.clearColors();
      this.shaft.commit(0);
      this.head.commit(0);
    }
    this.apply();
  }

  private apply(): void {
    setShadedStyle(this.material, { color: this.options.shape === "arrow" ? this.options.color : 0xffffff, alpha: this.options.alpha });
  }

  /** Makes room for `n` poses. */
  ensure(n: number): void {
    const per = this.options.shape === "arrow" ? 1 : 3;
    this.shaft.ensure(n * per);
    if (this.options.shape === "arrow") this.head.ensure(n);
  }

  /** Sets pose `i` (position and unit quaternion) in the frame of the glyphs; `size` scales that glyph uniformly (default 1). */
  set(i: number, px: number, py: number, pz: number, qx: number, qy: number, qz: number, qw: number, size = 1): void {
    const o = this.options;
    pos.set(px, py, pz);
    quat.set(qx, qy, qz, qw);
    base.compose(pos, quat, scale.set(size, size, size));
    if (o.shape === "arrow") {
      this.shaft.setMatrixAt(i, m.copy(base).multiply(local.makeScale(o.shaftLength, o.shaftDiameter, o.shaftDiameter)));
      this.head.setMatrixAt(i, m.copy(base).multiply(local.makeTranslation(o.shaftLength, 0, 0)).multiply(local.makeScale(o.headLength, o.headDiameter, o.headDiameter)));
    } else {
      for (let a = 0; a < 3; a++) {
        local.compose(pos.set(0, 0, 0), AXIS_ROTATIONS[a] as Quaternion, scale.set(o.axesLength, o.axesDiameter, o.axesDiameter));
        this.shaft.setMatrixAt(i * 3 + a, m.copy(base).multiply(local));
        const c = AXIS_COLORS[a] as readonly [number, number, number];
        this.shaft.setColorAt(i * 3 + a, c[0], c[1], c[2]);
      }
    }
  }

  /** Draws the first `n` poses. */
  commit(n: number): void {
    this.count = n;
    if (this.options.shape === "arrow") {
      this.shaft.commit(n);
      this.head.commit(n);
    } else {
      this.shaft.commit(n * 3);
      this.head.commit(0);
    }
  }

  dispose(): void {
    this.shaft.dispose();
    this.head.dispose();
    this.root.removeFromParent();
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] !== undefined) out[k] = o[k];
  return out;
}
