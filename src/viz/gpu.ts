// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BufferAttribute, Color, DynamicDrawUsage, LinearSRGBColorSpace, type BufferGeometry, type InstancedMesh, type Material, type Object3D, type Texture } from "three";

/**
 * A 0xRRGGBB colour for a shader that writes it to the canvas as it is. three's `new Color(hex)` converts
 * to linear values, which only a shader that ends in `#include <colorspace_fragment>` turns back.
 */
export function canvasColor(hex: number): Color {
  return new Color().setHex(hex, LinearSRGBColorSpace);
}

type AttributeArray = Float32Array | Uint8Array | Uint16Array | Uint32Array | Int8Array | Int16Array | Int32Array;

/**
 * Sets a geometry's attribute from `array` and reuses the GPU buffer when the size is unchanged:
 * the attribute then takes the array itself (no copy) and is flagged for upload, and three uploads
 * with a sub-data call into the buffer it already has. A new size, type or item size needs a new
 * buffer: the geometry's GPU resources are released and the attribute is created afresh. Returns
 * true when the buffer was reused.
 */
export function setAttribute(geometry: BufferGeometry, name: string, array: AttributeArray, itemSize: number): boolean {
  const existing = geometry.getAttribute(name);
  if (existing instanceof BufferAttribute && existing.itemSize === itemSize && existing.array.constructor === array.constructor && existing.array.length === array.length) {
    (existing as { array: ArrayLike<number> }).array = array;
    existing.needsUpdate = true;
    return true;
  }
  if (existing) geometry.dispose();
  const attribute = new BufferAttribute(array, itemSize);
  attribute.setUsage(DynamicDrawUsage);
  geometry.setAttribute(name, attribute);
  return false;
}

/**
 * Releases the GPU resources of an object tree: geometries, the per-instance buffers of instanced
 * meshes, materials and the textures of the materials (a property of the material or the value of
 * a shader uniform).
 */
export function disposeObject(root: Object3D): void {
  root.traverse((o) => {
    const mesh = o as Object3D & { geometry?: BufferGeometry; material?: Material | Material[] };
    mesh.geometry?.dispose();
    if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of materials) disposeMaterial(m);
  });
}

/** Releases a material and the textures it holds, as a property or as the value of a shader uniform. */
export function disposeMaterial(m: Material): void {
  for (const value of Object.values(m)) if ((value as Texture | null)?.isTexture === true) (value as Texture).dispose();
  const uniforms = (m as Material & { uniforms?: Record<string, { value?: unknown }> }).uniforms;
  if (uniforms) for (const u of Object.values(uniforms)) if ((u.value as Texture | null)?.isTexture === true) (u.value as Texture).dispose();
  m.dispose();
}
