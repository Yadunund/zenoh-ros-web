// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A material for solid displays (markers, arrows, ellipsoids, loaded meshes). It carries its own
// lighting, so a scene needs no lights: a sky-and-ground hemisphere and a key light fixed in the
// world (+z up), and a dimmer light at the camera that keeps faces turned away from the key readable.
// It reads the per-instance matrix and colour of instanced meshes, an optional per-vertex rgba
// attribute (`aColor`) and an optional base-colour texture, and writes in the renderer's output
// colour space like three's own materials.

import { Color, ShaderMaterial, type Side, DoubleSide, FrontSide, type Texture } from "three";

const VERTEX = /* glsl */ `
uniform vec3 uColor;
out vec3 vNormal;
out vec4 vColor;
#ifdef USE_MAP
out vec2 vUv;
#endif
#ifdef VERTEX_COLORS
in vec4 aColor;
#endif
// Instance and vertex colours are ROS colours, shown as given (as RViz shows them): lighting works on linear values,
// and the output is encoded back to sRGB, so they are decoded first.
vec3 decodeSrgb(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
void main() {
  vec3 p = position;
  vec3 n = normal;
  vec4 c = vec4(uColor, 1.0);
#ifdef USE_INSTANCING
  mat4 m = instanceMatrix;
  n = transpose(inverse(mat3(m))) * n;
  p = (m * vec4(p, 1.0)).xyz;
#endif
#ifdef USE_INSTANCING_COLOR
  c.rgb *= decodeSrgb(instanceColor);
#endif
#ifdef VERTEX_COLORS
  c *= vec4(decodeSrgb(aColor.rgb), aColor.a);
#endif
#ifdef USE_MAP
  vUv = uv;
#endif
  vNormal = normalize(normalMatrix * n);
  vColor = c;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FRAGMENT = /* glsl */ `
uniform float uAlpha;
#ifdef USE_MAP
uniform sampler2D uMap;
in vec2 vUv;
#endif
in vec3 vNormal;
in vec4 vColor;
const vec3 KEY = vec3(0.37, 0.23, 0.9);
void main() {
  float side = gl_FrontFacing ? 1.0 : -1.0;
  vec3 n = normalize(vNormal) * side;
  // The view matrix is a rotation and a translation, so its transpose takes view normals to world normals.
  vec3 w = (vec4(n, 0.0) * viewMatrix).xyz;
  float hemisphere = mix(0.34, 0.5, 0.5 + 0.5 * w.z);
  float key = 0.45 * max(dot(w, KEY), 0.0);
  float head = 0.22 * max(n.z, 0.0);
  vec4 c = vColor;
#ifdef USE_MAP
  c *= texture(uMap, vUv);
#endif
  gl_FragColor = vec4(c.rgb * (hemisphere + key + head), c.a * uAlpha);
  #include <colorspace_fragment>
}`;

export interface ShadedOptions {
  /** Colour multiplied with the instance and vertex colours. Default white. */
  color?: number;
  alpha?: number;
  /** The material reads the `aColor` attribute (rgba per vertex). */
  vertexColors?: boolean;
  doubleSided?: boolean;
  /** A base-colour texture, multiplied with the colour; read through the geometry's `uv` attribute. */
  map?: Texture | null;
}

export function createShadedMaterial(options: ShadedOptions = {}): ShaderMaterial {
  const material = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines: { ...(options.vertexColors ? { VERTEX_COLORS: "" } : {}), ...(options.map ? { USE_MAP: "" } : {}) },
    uniforms: { uColor: { value: new Color(options.color ?? 0xffffff) }, uAlpha: { value: 1 }, uMap: { value: options.map ?? null } },
    side: (options.doubleSided ? DoubleSide : FrontSide) as Side,
  });
  setShadedStyle(material, { alpha: options.alpha ?? 1 });
  return material;
}

/** Changes the colour or the opacity of a shaded material; a translucent one does not write depth. */
export function setShadedStyle(material: ShaderMaterial, style: { color?: number; alpha?: number }): void {
  const u = material.uniforms as Record<string, { value: unknown }>;
  if (style.color !== undefined) (u["uColor"]!.value as Color).setHex(style.color);
  if (style.alpha !== undefined) {
    u["uAlpha"]!.value = style.alpha;
    material.transparent = style.alpha < 1;
    material.depthWrite = style.alpha >= 1;
  }
}
