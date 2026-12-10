// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Instanced solids: many copies of one unit shape, each with its own matrix and colour, drawn in
// one call. The set grows by doubling and keeps its GPU buffers while the number of instances
// fits; only the part of the matrix buffer in use is uploaded.

import { BoxGeometry, BufferGeometry, ConeGeometry, CylinderGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, SphereGeometry, type ShaderMaterial } from "three";

export type ShapeKind = "cube" | "sphere" | "cylinder" | "shaft" | "head";

/**
 * A new unit geometry. `cube` and `sphere` have unit extent, centred; `cylinder` has unit diameter
 * and height along z; `shaft` and `head` (a cylinder and a cone) have unit diameter and extend from
 * x = 0 to x = 1, so scaling x gives their length.
 */
export function unitGeometry(kind: ShapeKind): BufferGeometry {
  switch (kind) {
    case "cube":
      return new BoxGeometry(1, 1, 1);
    case "sphere":
      return new SphereGeometry(0.5, 20, 14);
    case "cylinder":
      return new CylinderGeometry(0.5, 0.5, 1, 24, 1).rotateX(Math.PI / 2);
    case "shaft":
      return new CylinderGeometry(0.5, 0.5, 1, 16, 1).rotateZ(-Math.PI / 2).translate(0.5, 0, 0);
    case "head":
      return new ConeGeometry(0.5, 1, 20, 1).rotateZ(-Math.PI / 2).translate(0.5, 0, 0);
  }
}

/** `count` instances of one geometry sharing one material. `mesh` is replaced when the set outgrows its capacity. */
export class InstancedShape {
  mesh: InstancedMesh;
  private capacity: number;
  /** Times a mesh with a larger capacity replaced the previous one. */
  growths = 0;
  /** The number of instances drawn. */
  count = 0;

  constructor(
    private readonly geometry: BufferGeometry,
    private readonly material: ShaderMaterial,
    private readonly onReplace: (previous: InstancedMesh | null, next: InstancedMesh) => void,
    capacity = 16,
  ) {
    this.capacity = capacity;
    this.mesh = this.make(capacity);
    this.onReplace(null, this.mesh);
  }

  private make(capacity: number): InstancedMesh {
    const mesh = new InstancedMesh(this.geometry, this.material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.count = 0;
    return mesh;
  }

  /** Makes room for `n` instances; the matrices and colours already set are kept. */
  ensure(n: number): void {
    if (n <= this.capacity) return;
    const capacity = Math.max(n, this.capacity * 2);
    const next = this.make(capacity);
    const old = this.mesh;
    next.instanceMatrix.array.set(old.instanceMatrix.array.subarray(0, this.count * 16));
    if (old.instanceColor) {
      next.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      next.instanceColor.array.set(old.instanceColor.array.subarray(0, this.count * 3));
    }
    this.mesh = next;
    this.capacity = capacity;
    this.growths++;
    this.onReplace(old, next);
    old.dispose();
  }

  setMatrixAt(i: number, m: Matrix4): void {
    m.toArray(this.mesh.instanceMatrix.array as unknown as number[], i * 16);
  }

  setColorAt(i: number, r: number, g: number, b: number): void {
    const mesh = this.mesh;
    if (!mesh.instanceColor) {
      mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(this.capacity * 3).fill(1), 3);
      mesh.instanceColor.setUsage(DynamicDrawUsage);
    }
    const a = mesh.instanceColor.array;
    a[i * 3] = r;
    a[i * 3 + 1] = g;
    a[i * 3 + 2] = b;
  }

  /** Drops the per-instance colours: the instances take the colour of the material. */
  clearColors(): void {
    this.mesh.instanceColor?.dispose?.();
    this.mesh.instanceColor = null;
  }

  /** Draws the first `n` instances and uploads what was written. */
  commit(n: number): void {
    this.count = n;
    const mesh = this.mesh;
    mesh.count = n;
    mesh.visible = n > 0;
    // The raycaster tests an instanced mesh against its bounding sphere first, which three computes once; instances that moved need a new one.
    mesh.boundingSphere = null;
    mesh.boundingBox = null;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, n * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, n * 3);
      mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
