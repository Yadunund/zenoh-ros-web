// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Screen-space drawing for the select and measure tools: rings and dots of a constant size in pixels at
// world positions, a rectangle given in canvas pixels, and a text label anchored at a world position.
// None of it is pickable and none of it is hidden by scene geometry.

import { BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, LineLoop, Mesh, PlaneGeometry, Points, ShaderMaterial, Vector2, type Texture, type WebGLRenderer } from "three";
import type { PickPoint } from "./pick.js";

const SIZE = new Vector2();

/** Draws on top of the scene and never takes part in picking. */
function overlayMaterial(material: ShaderMaterial): ShaderMaterial {
  material.depthTest = false;
  material.depthWrite = false;
  material.transparent = true;
  return material;
}

/** The order overlays are drawn in, after every display. */
const RENDER_ORDER = 1000;

const RING_VERTEX = /* glsl */ `
uniform float uSize;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = uSize;
}`;

const RING_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uFilled;
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0);
  if (r > 1.0 || (uFilled < 0.5 && r < 0.68)) discard;
  gl_FragColor = vec4(uColor, 1.0);
}`;

/** Options of `RingMarkers`. */
export interface RingMarkerOptions {
  /** Colour as 0xRRGGBB. */
  color: number;
  /** Diameter in CSS pixels. */
  sizePx: number;
  /** A filled dot instead of a ring. Default false. */
  filled?: boolean;
  /** The most markers. */
  capacity: number;
}

/** Rings or dots of a constant pixel size at world positions: the highlight of a selection and the ends of a measurement. */
export class RingMarkers {
  /** The object to add to the scene. */
  readonly object: Points;
  private readonly positions: Float32Array;
  private readonly attribute: BufferAttribute;
  private readonly material: ShaderMaterial;

  /** Creates the markers, with none shown. */
  constructor(private readonly options: RingMarkerOptions) {
    this.positions = new Float32Array(options.capacity * 3);
    this.attribute = new BufferAttribute(this.positions, 3);
    this.attribute.setUsage(DynamicDrawUsage);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", this.attribute);
    geometry.setDrawRange(0, 0);
    this.material = overlayMaterial(
      new ShaderMaterial({ vertexShader: RING_VERTEX, fragmentShader: RING_FRAGMENT, uniforms: { uSize: { value: options.sizePx }, uColor: { value: new Color(options.color) }, uFilled: { value: options.filled ? 1 : 0 } } }),
    );
    this.object = new Points(geometry, this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = RENDER_ORDER;
    this.object.userData["pickable"] = false;
    this.object.onBeforeRender = (renderer: WebGLRenderer) => {
      (this.material.uniforms as Record<string, { value: number }>)["uSize"]!.value = options.sizePx * renderer.getPixelRatio();
    };
  }

  /** The number of markers shown. */
  get count(): number {
    return this.object.geometry.drawRange.count;
  }

  /** Shows a marker at each point, at most the capacity. */
  set(points: readonly PickPoint[]): void {
    const n = Math.min(points.length, this.options.capacity);
    for (let i = 0; i < n; i++) {
      const p = points[i] as PickPoint;
      this.positions[i * 3] = p.x;
      this.positions[i * 3 + 1] = p.y;
      this.positions[i * 3 + 2] = p.z;
    }
    this.attribute.clearUpdateRanges();
    this.attribute.addUpdateRange(0, n * 3);
    this.attribute.needsUpdate = true;
    this.object.geometry.setDrawRange(0, n);
    this.object.visible = n > 0;
  }

  /** Frees the GPU resources. */
  dispose(): void {
    this.object.removeFromParent();
    this.object.geometry.dispose();
    this.material.dispose();
  }
}

const RECT_VERTEX = /* glsl */ `
uniform vec2 uViewport;
void main() {
  gl_Position = vec4(position.x / uViewport.x * 2.0 - 1.0, 1.0 - position.y / uViewport.y * 2.0, 0.0, 1.0);
}`;

const RECT_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
void main() {
  gl_FragColor = vec4(uColor, 1.0);
}`;

/** A rectangle outline given in canvas pixels. */
export class ScreenRect {
  /** The object to add to the scene. */
  readonly object: LineLoop;
  private readonly corners = new Float32Array(12);
  private readonly attribute: BufferAttribute;
  private readonly material: ShaderMaterial;

  /** Creates a hidden rectangle of `color` (0xRRGGBB). */
  constructor(color: number) {
    this.attribute = new BufferAttribute(this.corners, 3);
    this.attribute.setUsage(DynamicDrawUsage);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", this.attribute);
    this.material = overlayMaterial(new ShaderMaterial({ vertexShader: RECT_VERTEX, fragmentShader: RECT_FRAGMENT, uniforms: { uViewport: { value: new Vector2(1, 1) }, uColor: { value: new Color(color) } } }));
    this.object = new LineLoop(geometry, this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = RENDER_ORDER;
    this.object.visible = false;
    this.object.userData["pickable"] = false;
    this.object.onBeforeRender = (renderer: WebGLRenderer) => {
      renderer.getSize(SIZE);
      (this.material.uniforms as Record<string, { value: Vector2 }>)["uViewport"]!.value.copy(SIZE);
    };
  }

  /** Shows the rectangle between two corners in canvas pixels. */
  set(x0: number, y0: number, x1: number, y1: number): void {
    this.corners.set([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0]);
    this.attribute.needsUpdate = true;
    this.object.visible = true;
  }

  /** Hides the rectangle. */
  hide(): void {
    this.object.visible = false;
  }

  /** Frees the GPU resources. */
  dispose(): void {
    this.object.removeFromParent();
    this.object.geometry.dispose();
    this.material.dispose();
  }
}

const LABEL_VERTEX = /* glsl */ `
uniform vec2 uPixels;
uniform vec2 uOffset;
uniform vec2 uViewport;
out vec2 vUv;
void main() {
  vUv = uv;
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec2 px = position.xy * uPixels + uOffset;
  clip.xy += px / uViewport * 2.0 * clip.w;
  gl_Position = clip;
}`;

const LABEL_FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
in vec2 vUv;
void main() {
  vec4 t = texture(uMap, vUv);
  if (t.a < 0.02) discard;
  gl_FragColor = t;
}`;

/** A text texture drawn at a constant size in pixels, anchored at a world position. */
export class ScreenLabel {
  /** The object to add to the scene; set its `position` to anchor the label. */
  readonly object: Mesh;
  private readonly material: ShaderMaterial;

  /** Creates a label of `heightPx` CSS pixels showing `texture` (width over height `aspect`), `offsetYPx` pixels above its anchor. */
  constructor(texture: Texture, aspect: number, heightPx = 18, offsetYPx = 16) {
    this.material = overlayMaterial(
      new ShaderMaterial({
        vertexShader: LABEL_VERTEX,
        fragmentShader: LABEL_FRAGMENT,
        uniforms: { uMap: { value: texture }, uPixels: { value: new Vector2(heightPx * aspect, heightPx) }, uOffset: { value: new Vector2(0, offsetYPx) }, uViewport: { value: new Vector2(1, 1) } },
      }),
    );
    this.object = new Mesh(new PlaneGeometry(1, 1), this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = RENDER_ORDER + 1;
    this.object.userData["pickable"] = false;
    this.object.onBeforeRender = (renderer: WebGLRenderer) => {
      renderer.getSize(SIZE);
      (this.material.uniforms as Record<string, { value: Vector2 }>)["uViewport"]!.value.copy(SIZE);
    };
  }

  /** Frees the GPU resources; the texture belongs to the caller. */
  dispose(): void {
    this.object.removeFromParent();
    this.object.geometry.dispose();
    this.material.dispose();
  }
}
