// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Lines with a width in metres. WebGL draws lines one pixel wide, so each segment is an instance
// of a quad that the vertex shader stretches between its two end points and widens to face the
// camera. Points are packed as x, y, z, r, g, b, a in one instanced interleaved buffer; a strip
// reads its segment ends from consecutive points of the same buffer and a list from pairs.

import {
  BufferAttribute,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  ShaderMaterial,
} from "three";
import { canvasColor } from "../gpu.js";

const FLOATS = 7;

/**
 * GLSL that stretches a quad between the ends `iStart` and `iEnd` of a segment, `width` metres thick and facing
 * the camera, and writes `gl_Position`. `along` is 0 at the start and 1 at the end.
 */
export const segmentVertex = (width: string): string => /* glsl */ `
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
  pos += s * side * ${width} * 0.5 + dir * (along * 2.0 - 1.0) * ${width} * 0.5;
  gl_Position = projectionMatrix * vec4(pos, 1.0);`;

const VERTEX = /* glsl */ `
uniform float uWidth;
uniform vec4 uColor;
uniform int uVertexColors;
in vec3 iStart;
in vec3 iEnd;
in vec4 iColorA;
in vec4 iColorB;
out vec4 vColor;
void main() {
  ${segmentVertex("uWidth")}
  vColor = uVertexColors == 1 ? mix(iColorA, iColorB, along) : uColor;
}`;

export const LINE_FRAGMENT = /* glsl */ `
in vec4 vColor;
void main() {
  if (vColor.a <= 0.0) discard;
  gl_FragColor = vColor;
}`;

export interface LineStyle {
  /** Width in metres. */
  width?: number;
  /** Colour of lines without per-point colours, 0xRRGGBB. */
  color?: number;
  alpha?: number;
}

/**
 * A set of line segments drawn as one instanced mesh. `begin(points)` returns the array to fill
 * (seven floats per point), `commit` draws a strip or a list of what was written. The GPU buffer
 * is kept while the point count fits what it was made for.
 */
export class ThickLines {
  readonly object: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly material: ShaderMaterial;
  private array = new Float32Array(0);
  private buffer: InstancedInterleavedBuffer | null = null;
  private bufferMode: "strip" | "list" | null = null;
  /** Times the GPU buffer was allocated. */
  allocations = 0;
  private alphaSeen = 1;

  constructor(style: LineStyle = {}) {
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: LINE_FRAGMENT,
      uniforms: { uWidth: { value: style.width ?? 0.03 }, uColor: { value: [1, 1, 1, 1] }, uVertexColors: { value: 0 } },
      side: DoubleSide,
    });
    this.setStyle(style);
    const corners = new BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3);
    this.geometry.setAttribute("position", corners);
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    this.geometry.instanceCount = 0;
    this.object = new Mesh(this.geometry, this.material);
    this.object.frustumCulled = false;
    this.object.userData["pickable"] = false;
  }

  setStyle(style: LineStyle): void {
    const u = this.material.uniforms as Record<string, { value: unknown }>;
    if (style.width !== undefined) u["uWidth"]!.value = style.width;
    if (style.color !== undefined || style.alpha !== undefined) {
      if (style.alpha !== undefined) this.alphaSeen = style.alpha;
      const c = canvasColor(style.color ?? 0xffffff);
      const rgba = u["uColor"]!.value as number[];
      if (style.color !== undefined) {
        rgba[0] = c.r;
        rgba[1] = c.g;
        rgba[2] = c.b;
      }
      rgba[3] = this.alphaSeen;
      this.material.transparent = this.alphaSeen < 1;
    }
  }

  /** Returns an array with room for `points` points, to be filled before `commit`. */
  begin(points: number): Float32Array {
    const need = points * FLOATS;
    if (this.array.length < need) this.array = new Float32Array(Math.max(need, Math.ceil(this.array.length * 1.5), 64 * FLOATS));
    return this.array;
  }

  /** Draws the first `points` points as a strip (segments between neighbours) or a list (segments between pairs). */
  commit(points: number, mode: "strip" | "list", vertexColors: boolean): void {
    const segments = mode === "strip" ? Math.max(0, points - 1) : Math.floor(points / 2);
    const u = this.material.uniforms as Record<string, { value: unknown }>;
    u["uVertexColors"]!.value = vertexColors ? 1 : 0;
    if (!this.buffer || this.buffer.array !== this.array || this.bufferMode !== mode) {
      if (this.buffer) this.geometry.dispose();
      const stride = mode === "strip" ? FLOATS : FLOATS * 2;
      const buffer = new InstancedInterleavedBuffer(this.array, stride, 1);
      buffer.setUsage(DynamicDrawUsage);
      this.geometry.setAttribute("iStart", new InterleavedBufferAttribute(buffer, 3, 0));
      this.geometry.setAttribute("iColorA", new InterleavedBufferAttribute(buffer, 4, 3));
      this.geometry.setAttribute("iEnd", new InterleavedBufferAttribute(buffer, 3, FLOATS));
      this.geometry.setAttribute("iColorB", new InterleavedBufferAttribute(buffer, 4, FLOATS + 3));
      this.buffer = buffer;
      this.bufferMode = mode;
      this.allocations++;
    } else {
      this.buffer.needsUpdate = true;
    }
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, points * FLOATS);
    this.geometry.instanceCount = segments;
    this.object.visible = segments > 0;
  }
}
