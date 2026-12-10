// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A material for solid displays (markers, arrows, ellipsoids, loaded meshes). It shades from a
// light fixed relative to the camera, so a scene needs no lights, and it reads the per-instance
// matrix and colour of instanced meshes and an optional per-vertex rgba attribute (`aColor`).

import { Color, ShaderMaterial, type Side, DoubleSide, FrontSide } from "three";

const VERTEX = /* glsl */ `
uniform vec3 uColor;
out vec3 vNormal;
out vec4 vColor;
#ifdef VERTEX_COLORS
in vec4 aColor;
#endif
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
  c.rgb *= instanceColor;
#endif
#ifdef VERTEX_COLORS
  c *= aColor;
#endif
  vNormal = normalize(normalMatrix * n);
  vColor = c;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FRAGMENT = /* glsl */ `
uniform float uAlpha;
in vec3 vNormal;
in vec4 vColor;
void main() {
  vec3 n = normalize(vNormal);
  float light = 0.4 + 0.6 * abs(dot(n, normalize(vec3(0.25, 0.4, 1.0))));
  gl_FragColor = vec4(vColor.rgb * light, vColor.a * uAlpha);
}`;

export interface ShadedOptions {
  /** Colour multiplied with the instance and vertex colours. Default white. */
  color?: number;
  alpha?: number;
  /** The material reads the `aColor` attribute (rgba per vertex). */
  vertexColors?: boolean;
  doubleSided?: boolean;
}

export function createShadedMaterial(options: ShadedOptions = {}): ShaderMaterial {
  const material = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines: options.vertexColors ? { VERTEX_COLORS: "" } : {},
    uniforms: { uColor: { value: new Color(options.color ?? 0xffffff) }, uAlpha: { value: 1 } },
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
