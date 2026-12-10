// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Arrows for vectors (forces, velocities, accelerations): each is two instances (a shaft and a head)
// whose length follows the vector. The colour is per instance, so any number of arrows with
// different colours are two draw calls.

import { Group, Matrix4, Quaternion, Vector3, type InstancedMesh } from "three";
import { InstancedShape, unitGeometry } from "./instances.js";
import { createShadedMaterial, setShadedStyle } from "./shaded-material.js";

const X = new Vector3(1, 0, 0);
const m = new Matrix4();
const q = new Quaternion();
const dir = new Vector3();
const pos = new Vector3();
const scale = new Vector3();

export class VectorArrows {
  readonly root = new Group();
  private readonly shaft: InstancedShape;
  private readonly head: InstancedShape;
  private readonly material = createShadedMaterial();
  private count = 0;

  constructor() {
    const replace = (previous: InstancedMesh | null, next: InstancedMesh): void => {
      previous?.removeFromParent();
      this.root.add(next);
    };
    this.shaft = new InstancedShape(unitGeometry("shaft"), this.material, replace);
    this.head = new InstancedShape(unitGeometry("head"), this.material, replace);
  }

  /** Sets the opacity of every arrow, 0 to 1. */
  setAlpha(alpha: number): void {
    setShadedStyle(this.material, { alpha });
  }

  /** The number of arrows drawn. */
  get length(): number {
    return this.count;
  }

  ensure(n: number): void {
    this.shaft.ensure(n);
    this.head.ensure(n);
  }

  /**
   * Sets arrow `i` from (ox, oy, oz) along the vector (vx, vy, vz), `width` metres thick, in a colour
   * (0xRRGGBB). The head is a quarter of the length at most and `width * 3` long at most. A zero vector is not drawn.
   */
  set(i: number, ox: number, oy: number, oz: number, vx: number, vy: number, vz: number, width: number, color: number): void {
    const length = Math.hypot(vx, vy, vz);
    const r = ((color >> 16) & 255) / 255;
    const g = ((color >> 8) & 255) / 255;
    const b = (color & 255) / 255;
    this.shaft.setColorAt(i, r, g, b);
    this.head.setColorAt(i, r, g, b);
    if (!(length > 1e-9)) {
      m.makeScale(0, 0, 0);
      this.shaft.setMatrixAt(i, m);
      this.head.setMatrixAt(i, m);
      return;
    }
    dir.set(vx / length, vy / length, vz / length);
    q.setFromUnitVectors(X, dir);
    const headLength = Math.min(length * 0.25, width * 3);
    const shaftLength = length - headLength;
    pos.set(ox, oy, oz);
    m.compose(pos, q, scale.set(shaftLength, width, width));
    this.shaft.setMatrixAt(i, m);
    pos.set(ox + dir.x * shaftLength, oy + dir.y * shaftLength, oz + dir.z * shaftLength);
    m.compose(pos, q, scale.set(headLength, width * 2, width * 2));
    this.head.setMatrixAt(i, m);
  }

  commit(n: number): void {
    this.count = n;
    this.shaft.commit(n);
    this.head.commit(n);
  }

  dispose(): void {
    this.shaft.dispose();
    this.head.dispose();
    this.root.removeFromParent();
  }
}
