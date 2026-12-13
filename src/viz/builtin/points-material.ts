// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The shader behind the point displays: point clouds, laser scans and POINTS markers. A point's
// position comes from three float attributes (`aX`, `aY`, `aZ`, which may be strided views of the
// received message), or, for a laser scan, from its range and its vertex index. With the `segments`
// layout (the rings of the `decay` option) the position is in its message's frame and is placed by
// that message's transform, a row of a table texture named by the point's `aSegment` attribute. Colour is a flat
// colour, an attribute mapped through a colormap, a packed rgb or rgba value, the position along
// an axis, or a per-vertex rgba attribute. The size is in pixels or in metres.

import { ShaderMaterial, Vector2, type DataTexture, type Object3D, type Texture, type WebGLRenderer } from "three";
import { createColormapTexture, lutHasAlpha, resolveColormap, updateColormapTexture, type Colormap, type OutOfRange } from "../colormap.js";
import { canvasColor } from "../gpu.js";

export type { Colormap } from "../colormap.js";

export type PointColorMode = "flat" | "scalar" | "rgb" | "rgba" | "axis" | "vertex";

/** Texels per row of the transform table of the `segments` layout: 256 transforms of 3 texels (one row of the 3 x 4 matrix each). */
export const SEGMENT_ROW_TEXELS = 768;

const MODES: Record<PointColorMode, number> = { flat: 0, scalar: 1, rgb: 2, rgba: 3, axis: 4, vertex: 5 };

const VERTEX = /* glsl */ `
uniform float uSize;
uniform float uSizeMetres;
uniform float uScale;
uniform int uMode;
uniform int uAxis;
uniform int uWrap;
uniform sampler2D uColormap;
uniform vec3 uColor;
uniform vec2 uRange;
#ifdef POLAR
uniform vec4 uScan;
in float aRange;
#else
in float aX;
in float aY;
in float aZ;
#endif
#ifdef SEGMENTS
uniform highp sampler2D uSegments;
in float aSegment;
#endif
in float aValue;
in vec4 aColor;
out vec4 vColor;

// The 256 entries of the colormap texture sit at t = i / 255; the texel centre of entry i is (i + 0.5) / 256.
vec4 colormap(float v) {
  float x = (v - uRange.x) / max(uRange.y - uRange.x, 1e-9);
  float t = uWrap == 1 ? x - floor(x) : clamp(x, 0.0, 1.0);
  return texture(uColormap, vec2((t * 255.0 + 0.5) / 256.0, 0.5));
}

void main() {
#ifdef POLAR
  float angle = uScan.x + float(gl_VertexID) * uScan.y;
  bool valid = aRange >= uScan.z && aRange <= uScan.w;
  vec3 p = vec3(aRange * cos(angle), aRange * sin(angle), 0.0);
#else
  vec3 p = vec3(aX, aY, aZ);
#ifdef SEGMENTS
  int texel = int(aSegment + 0.5) * 3;
  ivec2 at = ivec2(texel % SEGMENT_ROW_TEXELS, texel / SEGMENT_ROW_TEXELS);
  vec4 r0 = texelFetch(uSegments, at, 0);
  vec4 r1 = texelFetch(uSegments, at + ivec2(1, 0), 0);
  vec4 r2 = texelFetch(uSegments, at + ivec2(2, 0), 0);
  p = vec3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
#endif
  bool valid = !(isnan(p.x) || isnan(p.y) || isnan(p.z) || isinf(p.x) || isinf(p.y) || isinf(p.z));
#endif
  if (!valid) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec4(0.0);
    return;
  }
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float s = uSize;
  if (uSizeMetres > 0.5) s = uSize * uScale * projectionMatrix[1][1] / gl_Position.w;
  gl_PointSize = max(s, 1.0);
  vec4 c = vec4(uColor, 1.0);
  if (uMode == 1) c = colormap(aValue);
  else if (uMode == 2 || uMode == 3) {
    uint bits = floatBitsToUint(aValue);
    c.rgb = vec3(float((bits >> 16u) & 255u), float((bits >> 8u) & 255u), float(bits & 255u)) / 255.0;
    if (uMode == 3) c.a = float((bits >> 24u) & 255u) / 255.0;
  } else if (uMode == 4) c = colormap(uAxis == 0 ? p.x : (uAxis == 1 ? p.y : p.z));
  else if (uMode == 5) c = aColor;
  vColor = c;
}`;

const FRAGMENT = /* glsl */ `
uniform float uAlpha;
in vec4 vColor;
void main() {
  if (vColor.a <= 0.0) discard;
  gl_FragColor = vec4(vColor.rgb, vColor.a * uAlpha);
}`;

export interface PointStyle {
  mode?: PointColorMode;
  colormap?: Colormap;
  /** What a value outside `min` to `max` does: hold the end colours (`clamp`) or repeat the colormap (`wrap`). */
  outOfRange?: OutOfRange;
  /** Colour of the `flat` mode. */
  color?: number;
  /** Size in pixels, or in metres when `sizeMetres`. */
  size?: number;
  sizeMetres?: boolean;
  /** Range the `scalar` and `axis` modes map to the colormap. */
  min?: number;
  max?: number;
  axis?: "x" | "y" | "z";
  alpha?: number;
}

/**
 * Where a points material takes a point's position from: `xyz` the attributes `aX`, `aY`, `aZ` in the object's frame;
 * `polar` a laser scan's range attribute and the scan geometry; `segments` the attributes `aX`, `aY`, `aZ` in their
 * message's frame, placed by the transform of the table row that `aSegment` names (`useSegmentTable`).
 */
export type PointLayout = "xyz" | "polar" | "segments";

/** The material of a point display, for positions of the given layout. */
export function createPointsMaterial(layout: PointLayout = "xyz"): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines: layout === "polar" ? { POLAR: "" } : layout === "segments" ? { SEGMENTS: "", SEGMENT_ROW_TEXELS } : {},
    uniforms: {
      uSize: { value: 3 },
      uSizeMetres: { value: 0 },
      uScale: { value: 400 },
      uMode: { value: 0 },
      uAxis: { value: 2 },
      uWrap: { value: 0 },
      uColormap: { value: createColormapTexture(resolveColormap("rainbow")) },
      uColor: { value: canvasColor(0xffffff) },
      uRange: { value: [0, 1] },
      uScan: { value: [0, 0, 0, 0] },
      uSegments: { value: null },
      uAlpha: { value: 1 },
    },
    transparent: false,
    depthWrite: true,
  });
}

/** Applies a style to a points material; fields left out keep their value. */
export function setPointStyle(material: ShaderMaterial, style: PointStyle): void {
  const u = material.uniforms as Record<string, { value: unknown }>;
  if (style.mode !== undefined) u["uMode"]!.value = MODES[style.mode];
  if (style.colormap !== undefined) {
    const lut = resolveColormap(style.colormap);
    updateColormapTexture(u["uColormap"]!.value as DataTexture, lut);
    material.userData["colormapAlpha"] = lutHasAlpha(lut);
  }
  if (style.outOfRange !== undefined) u["uWrap"]!.value = style.outOfRange === "wrap" ? 1 : 0;
  if (style.color !== undefined) u["uColor"]!.value = canvasColor(style.color);
  if (style.size !== undefined) u["uSize"]!.value = style.size;
  if (style.sizeMetres !== undefined) u["uSizeMetres"]!.value = style.sizeMetres ? 1 : 0;
  if (style.min !== undefined || style.max !== undefined) {
    const r = u["uRange"]!.value as number[];
    if (style.min !== undefined) r[0] = style.min;
    if (style.max !== undefined) r[1] = style.max;
  }
  if (style.axis !== undefined) u["uAxis"]!.value = style.axis === "x" ? 0 : style.axis === "y" ? 1 : 2;
  if (style.alpha !== undefined) u["uAlpha"]!.value = style.alpha;
  if (style.alpha !== undefined || style.colormap !== undefined) {
    const blend = (u["uAlpha"]!.value as number) < 1 || material.userData["colormapAlpha"] === true;
    material.transparent = blend;
    material.depthWrite = !blend;
  }
}

/** Sets the scalar range of the colormap without touching the rest of the style. */
export function setPointRange(material: ShaderMaterial, min: number, max: number): void {
  const r = (material.uniforms as Record<string, { value: number[] }>)["uRange"]!.value;
  r[0] = min;
  r[1] = max;
}

/** Sets the geometry of a laser scan: the angle of the first beam, the angle between beams, and the valid range. */
export function setScanGeometry(material: ShaderMaterial, angleMin: number, angleIncrement: number, rangeMin: number, rangeMax: number): void {
  const s = (material.uniforms as Record<string, { value: number[] }>)["uScan"]!.value;
  s[0] = angleMin;
  s[1] = angleIncrement;
  s[2] = rangeMin;
  s[3] = rangeMax;
}

/** Binds the transform table of a `segments` material: RGBA float texels, `SEGMENT_ROW_TEXELS` per row, three per transform. */
export function useSegmentTable(material: ShaderMaterial, table: Texture): void {
  (material.uniforms as Record<string, { value: unknown }>)["uSegments"]!.value = table;
}

const SIZE = new Vector2();

/** Makes a points object tell its material the height of the drawing buffer, which sizes points given in metres. */
export function trackViewport(object: Object3D, material: ShaderMaterial): void {
  object.onBeforeRender = (renderer: WebGLRenderer) => {
    renderer.getDrawingBufferSize(SIZE);
    (material.uniforms as Record<string, { value: number }>)["uScale"]!.value = SIZE.y / 2;
  };
}
