// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Camera-facing labels drawn from the thread's glyph atlas (`glyph-atlas.ts`): every character of every
// label is an instance of one quad, so any number of labels costs one draw call and no texture of its
// own. A label is centred on its anchor and `height` metres high per line (the height stands for 1.3 em,
// the line height); a line break starts a new, centred line. Labels are rebuilt as a whole between
// `begin` and `commit`. The fragment shader thresholds the atlas's signed distance field with a width of
// one screen pixel, so the edges stay sharp at any size.

import { BufferAttribute, DynamicDrawUsage, InstancedBufferGeometry, InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh, ShaderMaterial, Vector3, type Ray } from "three";
import { acquireGlyphAtlas, GLYPH_LINE_PX, releaseGlyphAtlas, type GlyphAtlas } from "./glyph-atlas.js";

/** Floats per glyph instance: anchor (3), atlas rectangle (4), offset in pixels (2), metres per pixel (1), colour (4). */
const STRIDE = 14;
/** Floats per label for picking: anchor (3), half width and half height in metres (2). */
const LABEL_STRIDE = 5;

const VERTEX = /* glsl */ `
uniform vec2 uAtlasSize;
in vec3 iAnchor;
in vec4 iRect;
in vec2 iOffset;
in float iScale;
in vec4 iColor;
out vec2 vUv;
out vec4 vColor;
void main() {
  vec4 mv = modelViewMatrix * vec4(iAnchor, 1.0);
  mv.xy += (iOffset + position.xy * iRect.zw) * iScale;
  gl_Position = projectionMatrix * mv;
  vUv = (iRect.xy + vec2(position.x, 1.0 - position.y) * iRect.zw) / uAtlasSize;
  vColor = iColor;
}`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uAtlas;
in vec2 vUv;
in vec4 vColor;
void main() {
  float d = texture(uAtlas, vUv).r;
  float w = max(fwidth(d), 1e-4) * 0.7;
  float a = smoothstep(0.5 - w, 0.5 + w, d) * vColor.a;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor.rgb, a);
}`;

/** Options of a `GlyphText`. */
export interface GlyphTextOptions {
  /** Hidden by geometry in front of it (true) or drawn over everything (false). Default true. */
  depthTest?: boolean;
  /** three's `renderOrder` of the mesh. Default 0. */
  renderOrder?: number;
}

const tmp = new Vector3();

/**
 * A set of camera-facing labels drawn as one instanced mesh from the shared glyph atlas. Call `begin`,
 * `add` each label, then `commit`; `dispose` releases the mesh and the use of the atlas.
 */
export class GlyphText {
  /** The mesh to add to a scene. */
  readonly object: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly material: ShaderMaterial;
  private readonly atlas: GlyphAtlas;
  private array = new Float32Array(0);
  private buffer: InstancedInterleavedBuffer | null = null;
  private n = 0;
  private labels = new Float32Array(64 * LABEL_STRIDE);
  private labelN = 0;
  private lineWidths: number[] = [];
  private disposed = false;

  /** Creates an empty label set; it takes a use of the thread's glyph atlas until `dispose`. */
  constructor(opts: GlyphTextOptions = {}) {
    this.atlas = acquireGlyphAtlas();
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: this.atlas.uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: opts.depthTest ?? true,
    });
    this.geometry.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    this.geometry.instanceCount = 0;
    this.object = new Mesh(this.geometry, this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = opts.renderOrder ?? 0;
    this.object.visible = false;
    this.object.userData["pickable"] = false;
  }

  /** Starts a new set of labels; the previous ones stay drawn until `commit`. */
  begin(): void {
    this.n = 0;
    this.labelN = 0;
  }

  /**
   * Adds `text` centred on (x, y, z), `height` metres per line, in colour r, gr (green), b with opacity a (0 to 1 each).
   * Returns the label's index in this set (its order of `add` since `begin`), or -1 for a label without glyphs.
   */
  add(text: string, x: number, y: number, z: number, height: number, r: number, gr: number, b: number, a: number): number {
    if (text.length === 0) return -1;
    const atlas = this.atlas;
    const widths = this.lineWidths;
    widths.length = 0;
    let width = 0;
    let glyphs = 0;
    for (let i = 0; i < text.length; i++) {
      const code = codePointAt(text, i);
      if (code > 0xffff) i++;
      if (code === 10) {
        widths.push(width);
        width = 0;
        continue;
      }
      const g = atlas.glyph(code);
      if (!g) continue;
      width += g.advance;
      if (g.w > 0) glyphs++;
    }
    widths.push(width);
    if (glyphs === 0) return -1;
    const need = (this.n + glyphs) * STRIDE;
    if (this.array.length < need) this.grow(need);
    const out = this.array;
    const scale = height / GLYPH_LINE_PX;
    const lines = widths.length;
    let line = 0;
    let pen = -(widths[0] as number) / 2;
    let top = (lines * GLYPH_LINE_PX) / 2;
    let widest = 0;
    for (const w of widths) if (w > widest) widest = w;
    for (let i = 0; i < text.length; i++) {
      const code = codePointAt(text, i);
      if (code > 0xffff) i++;
      if (code === 10) {
        line++;
        pen = -(widths[line] as number) / 2;
        top -= GLYPH_LINE_PX;
        continue;
      }
      const g = atlas.glyph(code);
      if (!g) continue;
      if (g.w > 0) {
        const o = this.n * STRIDE;
        out[o] = x;
        out[o + 1] = y;
        out[o + 2] = z;
        out[o + 3] = g.x;
        out[o + 4] = g.y;
        out[o + 5] = g.w;
        out[o + 6] = g.h;
        out[o + 7] = pen + g.left;
        // The glyph bitmap is a line high plus padding, with the line's middle at its centre.
        out[o + 8] = top - GLYPH_LINE_PX / 2 - g.h / 2;
        out[o + 9] = scale;
        out[o + 10] = r;
        out[o + 11] = gr;
        out[o + 12] = b;
        out[o + 13] = a;
        this.n++;
      }
      pen += g.advance;
    }
    if (this.labels.length < (this.labelN + 1) * LABEL_STRIDE) {
      const next = new Float32Array(this.labels.length * 2);
      next.set(this.labels);
      this.labels = next;
    }
    const l = this.labelN * LABEL_STRIDE;
    this.labels[l] = x;
    this.labels[l + 1] = y;
    this.labels[l + 2] = z;
    this.labels[l + 3] = (widest / 2) * scale;
    this.labels[l + 4] = (lines * GLYPH_LINE_PX * scale) / 2;
    return this.labelN++;
  }

  /** Uploads the labels added since `begin` and draws them. */
  commit(): void {
    this.atlas.flush();
    const buffer = this.buffer;
    if (buffer) {
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, this.n * STRIDE);
      buffer.needsUpdate = true;
    }
    this.geometry.instanceCount = this.n;
    this.object.visible = this.n > 0;
  }

  /** The number of glyph instances drawn. */
  get glyphCount(): number {
    return this.n;
  }

  /** The number of labels drawn. */
  get labelCount(): number {
    return this.labelN;
  }

  /**
   * The nearest label along `ray`: a label counts as hit when the ray passes within its half width
   * (horizontally, across the ray) and its half height of the anchor, or within `threshold` metres of it.
   */
  pickRay(ray: Ray, threshold: number): { index: number; distance: number } | null {
    let best: { index: number; distance: number } | null = null;
    const d = ray.direction;
    // The labels face the camera; across the ray, "right" is horizontal in a z-up world, and x when looking straight down.
    let rx = d.y;
    let ry = -d.x;
    const rl = Math.hypot(rx, ry);
    if (rl < 1e-6) {
      rx = 1;
      ry = 0;
    } else {
      rx /= rl;
      ry /= rl;
    }
    for (let i = 0; i < this.labelN; i++) {
      const l = i * LABEL_STRIDE;
      tmp.set(this.labels[l] as number, this.labels[l + 1] as number, this.labels[l + 2] as number).sub(ray.origin);
      const t = tmp.dot(d);
      if (t < 0 || (best && t >= best.distance)) continue;
      tmp.addScaledVector(d, -t);
      const across = Math.abs(tmp.x * rx + tmp.y * ry);
      const rest = Math.sqrt(Math.max(0, tmp.lengthSq() - across * across));
      const hit = (across <= (this.labels[l + 3] as number) && rest <= (this.labels[l + 4] as number)) || tmp.length() <= threshold;
      if (hit) best = { index: i, distance: t };
    }
    return best;
  }

  /** The anchor of label `index`, as last added. */
  anchorOf(index: number, out: Vector3): Vector3 {
    const l = index * LABEL_STRIDE;
    return out.set(this.labels[l] as number, this.labels[l + 1] as number, this.labels[l + 2] as number);
  }

  /** Removes the mesh, frees its buffers and releases the atlas. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.object.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    releaseGlyphAtlas();
  }

  private grow(need: number): void {
    const next = new Float32Array(Math.max(need, Math.ceil(this.array.length * 1.5), 256 * STRIDE));
    next.set(this.array.subarray(0, this.n * STRIDE));
    this.array = next;
    if (this.buffer) this.geometry.dispose();
    const buffer = new InstancedInterleavedBuffer(next, STRIDE, 1);
    buffer.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("iAnchor", new InterleavedBufferAttribute(buffer, 3, 0));
    this.geometry.setAttribute("iRect", new InterleavedBufferAttribute(buffer, 4, 3));
    this.geometry.setAttribute("iOffset", new InterleavedBufferAttribute(buffer, 2, 7));
    this.geometry.setAttribute("iScale", new InterleavedBufferAttribute(buffer, 1, 9));
    this.geometry.setAttribute("iColor", new InterleavedBufferAttribute(buffer, 4, 10));
    this.buffer = buffer;
  }
}

/** The code point at `i` of `s`, joining a surrogate pair. */
function codePointAt(s: string, i: number): number {
  const c = s.charCodeAt(i);
  if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
    const d = s.charCodeAt(i + 1);
    if (d >= 0xdc00 && d <= 0xdfff) return (c - 0xd800) * 0x400 + (d - 0xdc00) + 0x10000;
  }
  return c;
}
