// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The image pipeline shared by the 3D Image display, the Camera display and the 2D panel: a
// ShaderMaterial and the texture behind it. The bytes of a `sensor_msgs/Image` go to the GPU as they
// arrived (a view of the received buffer) whenever the layout allows: rgb8 and bgr8 rows are an
// 8-bit single-channel texture three times as wide as the image, the shader picks the three bytes
// of a pixel; rgba8 and bgra8 are RGBA texels; mono8 is one channel; mono16 and 16UC1 are R16UI;
// 32FC1 is R32F; Bayer mosaics are one channel that the shader demosaics. A buffer whose
// alignment does not fit its element type, or a big-endian one, is copied into a buffer the
// surface keeps and reuses. A JPEG decoded to its YCbCr planes is one single-channel texture per
// plane (two for NV12, whose chroma is interleaved), which the shader samples at the image's
// coordinates, chroma scaled to its subsampled size, and converts to RGB with the frame's colour
// matrix and range. Any other decoded JPEG, PNG or WebP (an ImageBitmap) is a texture of its own.

import { DataTexture, FloatType, LinearFilter, Matrix3, NearestFilter, RGBAFormat, RGFormat, RedFormat, RedIntegerFormat, ShaderMaterial, Texture, UnsignedByteType, UnsignedShortType, Vector3, type Side, DoubleSide } from "three";
import type { StandardMessages } from "../../../ros/index.js";
import { createColormapTexture, lutHasAlpha, resolveColormap, updateColormapTexture, type Colormap, type OutOfRange } from "../../colormap.js";
import { defaultRange, describeEncoding, type EncodingInfo, type ImageKind } from "./encoding.js";

/** A decoded `sensor_msgs/msg/Image`. */
export type ImageMessage = StandardMessages["sensor_msgs/msg/Image"];

/** The colour matrix of a YCbCr image: BT.601 (JPEG), BT.709 or BT.2020 (non-constant luminance). */
export type PlanarMatrix = "bt601" | "bt709" | "bt2020";

/** A YCbCr image as separate planes of 8-bit samples, each a tightly packed view (row length = plane width). */
export interface PlanarImage {
  /** `planar`: three planes Y, Cb, Cr. `nv12`: Y and one plane of interleaved Cb, Cr pairs. */
  layout: "planar" | "nv12";
  /** Width of the image (and of the Y plane) in pixels. */
  width: number;
  /** Height of the image (and of the Y plane) in pixels. */
  height: number;
  /** Width of each chroma plane in samples: `width` for 4:4:4, `ceil(width / 2)` for 4:2:2 and 4:2:0. */
  chromaWidth: number;
  /** Height of each chroma plane in samples: `height` for 4:4:4 and 4:2:2, `ceil(height / 2)` for 4:2:0. */
  chromaHeight: number;
  /** The planes: Y, Cb, Cr (`planar`), or Y, CbCr (`nv12`). */
  planes: Uint8Array[];
  /** The colour matrix. */
  matrix: PlanarMatrix;
  /** Samples span 0 to 255 (JPEG) rather than 16 to 235 (luma) and 16 to 240 (chroma). */
  fullRange: boolean;
}

/** How the pixel values of an image are shown. */
export interface ImageStyle {
  /** The range the colour scale maps to its ends: raw units for `mono16`, metres for depth (`16UC1` is millimetres). Defaults 0 to 65535 and 0.2 to 5. */
  minValue?: number;
  /** The upper end of the colour scale; see `minValue`. */
  maxValue?: number;
  /** The colour scale of `mono16` and of depth: a built-in name, `{ stops }` or `{ lut }`. Default `gray` for `mono16`, `depth-rainbow` for depth. Changing it re-uploads no pixels. */
  colormap?: Colormap;
  /** A value outside `minValue` to `maxValue`: `clamp` holds the end colours, `wrap` repeats the colormap. Default `clamp`. */
  outOfRange?: OutOfRange;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
}

const VERTEX = /* glsl */ `
out vec2 vUv;
#ifdef PANEL
uniform vec2 uScale;
#endif
void main() {
  vUv = uv;
#ifdef PANEL
  gl_Position = vec4(position.xy * uScale, 0.0, 1.0);
#else
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
#endif
}`;

const FRAGMENT = /* glsl */ `
#if defined(FMT_MONO16) || defined(FMT_DEPTH16)
uniform highp usampler2D uData;
#else
uniform highp sampler2D uData;
#endif
uniform sampler2D uColormap;
#ifdef FMT_YUV
uniform sampler2D uChromaA;
uniform sampler2D uChromaB;
uniform vec2 uChromaScale;
uniform mat3 uYuvMatrix;
uniform vec3 uYuvOffset;
#endif
uniform ivec2 uSize;
uniform bool uSwap;
uniform int uBayer;
uniform vec2 uRange;
uniform float uAlpha;
uniform int uWrap;
in vec2 vUv;

float coverage = 1.0;

// The 256 entries of the colormap texture sit at t = i / 255; the texel centre of entry i is (i + 0.5) / 256.
vec3 scale(float v) {
  float x = (v - uRange.x) / (uRange.y - uRange.x);
  float t = uWrap == 1 ? x - floor(x) : clamp(x, 0.0, 1.0);
  vec4 c = texture(uColormap, vec2((t * 255.0 + 0.5) / 256.0, 0.5));
  coverage = c.a;
  return c.rgb;
}

#ifdef FMT_BAYER
// The colour of the mosaic site (x, y): 0 red, 1 green, 2 blue.
int site(ivec2 p) {
  int a = p.x & 1;
  int b = p.y & 1;
  // The 2x2 block, row-major, of each pattern.
  int k = b * 2 + a;
  if (uBayer == 0) return k == 0 ? 0 : (k == 3 ? 2 : 1);
  if (uBayer == 1) return k == 0 ? 2 : (k == 3 ? 0 : 1);
  if (uBayer == 2) return k == 1 ? 0 : (k == 2 ? 2 : 1);
  return k == 1 ? 2 : (k == 2 ? 0 : 1);
}
#endif

void main() {
  ivec2 p = ivec2(vec2(vUv.x, 1.0 - vUv.y) * vec2(uSize));
  p = clamp(p, ivec2(0), uSize - 1);
  vec3 c;
#if defined(FMT_RGB)
  c = vec3(texelFetch(uData, ivec2(p.x * 3, p.y), 0).r, texelFetch(uData, ivec2(p.x * 3 + 1, p.y), 0).r, texelFetch(uData, ivec2(p.x * 3 + 2, p.y), 0).r);
  if (uSwap) c = c.bgr;
#elif defined(FMT_RGBA)
  c = texelFetch(uData, p, 0).rgb;
  if (uSwap) c = c.bgr;
#elif defined(FMT_MONO8)
  c = vec3(texelFetch(uData, p, 0).r);
#elif defined(FMT_MONO16)
  c = scale(float(texelFetch(uData, p, 0).r));
#elif defined(FMT_DEPTH16)
  uint raw = texelFetch(uData, p, 0).r;
  if (raw == 0u) discard;
  c = scale(float(raw) * 0.001);
#elif defined(FMT_DEPTH32)
  float d = texelFetch(uData, p, 0).r;
  if (!(d > 0.0) || d > 3.0e38) discard;
  c = scale(d);
#elif defined(FMT_BAYER)
  vec3 sum = vec3(0.0);
  vec3 n = vec3(0.0);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 q = clamp(p + ivec2(dx, dy), ivec2(0), uSize - 1);
      int s = site(q);
      float v = texelFetch(uData, q, 0).r;
      if (s == 0) { sum.r += v; n.r += 1.0; }
      else if (s == 1) { sum.g += v; n.g += 1.0; }
      else { sum.b += v; n.b += 1.0; }
    }
  }
  c = sum / max(n, vec3(1.0));
#elif defined(FMT_YUV)
  vec2 t = vec2(vUv.x, 1.0 - vUv.y);
  vec2 tc = t * uChromaScale;
#ifdef FMT_NV12
  vec2 cbcr = texture(uChromaA, tc).rg;
#else
  vec2 cbcr = vec2(texture(uChromaA, tc).r, texture(uChromaB, tc).r);
#endif
  c = clamp(uYuvMatrix * (vec3(texture(uData, t).r, cbcr) - uYuvOffset), 0.0, 1.0);
#else
  c = texture(uData, vec2(vUv.x, 1.0 - vUv.y)).rgb;
#endif
  if (coverage <= 0.0) discard;
  gl_FragColor = vec4(c, uAlpha * coverage);
}`;

type SurfaceKind = ImageKind | "bitmap" | "yuv" | "nv12";

const DEFINES: Record<SurfaceKind, string> = {
  rgb: "FMT_RGB",
  rgba: "FMT_RGBA",
  mono8: "FMT_MONO8",
  mono16: "FMT_MONO16",
  depth16: "FMT_DEPTH16",
  depth32: "FMT_DEPTH32",
  bayer: "FMT_BAYER",
  bitmap: "FMT_BITMAP",
  yuv: "FMT_YUV",
  nv12: "FMT_YUV FMT_NV12",
};

/** Kr and Kb of each colour matrix. */
const LUMA: Record<PlanarMatrix, [number, number]> = { bt601: [0.299, 0.114], bt709: [0.2126, 0.0722], bt2020: [0.2627, 0.0593] };

/**
 * The matrix and offset that turn normalised Y, Cb, Cr samples into RGB: `rgb = matrix * (yuv - offset)`, the matrix row-major.
 * Full range: Y as is, Cb and Cr centred on 128/255; limited range: Y from 16 to 235 and Cb, Cr from 16 to 240 stretched to 0 to 1.
 */
export function yuvToRgb(matrix: PlanarMatrix, fullRange: boolean): { matrix: number[]; offset: [number, number, number] } {
  const [kr, kb] = LUMA[matrix];
  const kg = 1 - kr - kb;
  const ys = fullRange ? 1 : 255 / 219;
  const cs = fullRange ? 1 : 255 / 224;
  const rv = 2 * (1 - kr);
  const bu = 2 * (1 - kb);
  const gu = (2 * kb * (1 - kb)) / kg;
  const gv = (2 * kr * (1 - kr)) / kg;
  return {
    matrix: [ys, 0, rv * cs, ys, -gu * cs, -gv * cs, ys, bu * cs, 0],
    offset: [fullRange ? 0 : 16 / 255, 128 / 255, 128 / 255],
  };
}

export interface SurfaceCounts {
  /** Images uploaded from the received buffer itself. */
  zeroCopy: number;
  /** Images copied into the surface's own buffer first. */
  copied: number;
  bitmaps: number;
  /** JPEGs uploaded as YCbCr planes. */
  planes: number;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** The texture and material that draw images. `material` is used by a Mesh (quad) or, with `panel`, fills clip space. */
export class ImageSurface {
  /** The material that shows the image. */
  readonly material: ShaderMaterial;
  /** The size of the image on the GPU; 0 before the first. */
  width = 0;
  /** The height of the image on the GPU in pixels; 0 before the first. */
  height = 0;
  /** How images reached the GPU. */
  readonly counts: SurfaceCounts = { zeroCopy: 0, copied: 0, bitmaps: 0, planes: 0 };
  /** Called when the image size changed. */
  onResize: (() => void) | null = null;
  private kind: SurfaceKind | null = null;
  private texture: Texture | null = null;
  /** The chroma textures of a planar image (`texture` is its Y plane). */
  private chroma: DataTexture[] = [];
  private staging: Uint8Array | null = null;
  private style: ImageStyle = {};
  private bitmap: ImageBitmap | null = null;
  private palette: DataTexture | null = null;
  private colormapAlpha = false;
  private readonly panel: boolean;

  /** Creates a surface; `panel` makes the material fill clip space instead of being placed by a mesh. */
  constructor(options: ImageStyle & { panel?: boolean } = {}) {
    this.panel = options.panel === true;
    this.style = { ...options };
    delete (this.style as { panel?: boolean }).panel;
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines: options.panel ? { PANEL: "" } : {},
      uniforms: {
        uData: { value: null },
        uColormap: { value: null },
        uSize: { value: [1, 1] },
        uSwap: { value: false },
        uBayer: { value: 0 },
        uRange: { value: [0, 1] },
        uAlpha: { value: 1 },
        uWrap: { value: 0 },
        uScale: { value: [1, 1] },
        uChromaA: { value: null },
        uChromaB: { value: null },
        uChromaScale: { value: [1, 1] },
        uYuvMatrix: { value: new Matrix3() },
        uYuvOffset: { value: new Vector3() },
      },
      side: DoubleSide as Side,
    });
    this.applyAlpha();
  }

  private get uniforms(): Record<string, { value: unknown }> {
    return this.material.uniforms as Record<string, { value: unknown }>;
  }

  /** Merges new style fields and applies them to the image shown. */
  setStyle(style: ImageStyle): void {
    this.style = { ...this.style, ...style };
    this.applyAlpha();
    if (this.kind && isImageKind(this.kind)) this.applyScale(this.kind);
  }

  /** Sets the scale of the panel quad (clip-space half extents) to fit the image in a viewport of the given size. */
  fit(viewportWidth: number, viewportHeight: number, contain: boolean): void {
    let sx = 1;
    let sy = 1;
    if (contain && this.width > 0 && viewportWidth > 0 && viewportHeight > 0) {
      const image = this.width / this.height;
      const view = viewportWidth / viewportHeight;
      if (image > view) sy = view / image;
      else sx = image / view;
    }
    this.uniforms["uScale"]!.value = [sx, sy];
  }

  private applyAlpha(): void {
    const a = this.style.alpha ?? 1;
    this.uniforms["uAlpha"]!.value = a;
    const blend = a < 1 || this.colormapAlpha;
    this.material.transparent = blend;
    this.material.depthWrite = !blend;
  }

  private applyScale(kind: ImageKind): void {
    const [lo, hi] = defaultRange(kind);
    this.uniforms["uRange"]!.value = [this.style.minValue ?? lo, this.style.maxValue ?? hi];
    this.uniforms["uWrap"]!.value = this.style.outOfRange === "wrap" ? 1 : 0;
    const lut = resolveColormap(this.style.colormap ?? (kind === "mono16" ? "gray" : "depth-rainbow"));
    if (this.palette) updateColormapTexture(this.palette, lut);
    else this.palette = createColormapTexture(lut);
    this.uniforms["uColormap"]!.value = this.palette;
    this.colormapAlpha = lutHasAlpha(lut);
    this.applyAlpha();
  }

  private setKind(kind: SurfaceKind): void {
    if (this.kind === kind) return;
    this.kind = kind;
    const defines: Record<string, string> = this.panel ? { PANEL: "" } : {};
    for (const d of DEFINES[kind].split(" ")) defines[d] = "";
    this.material.defines = defines;
    this.material.needsUpdate = true;
    if (isImageKind(kind)) this.applyScale(kind);
  }

  /** Uploads an image. Throws for an encoding the surface cannot draw or data shorter than the image. */
  feed(message: ImageMessage): void {
    const info = describeEncoding(message.encoding);
    if (!info) throw new Error(`unsupported image encoding "${message.encoding}"`);
    const { width, height, step, data } = message;
    const rowBytes = step > 0 ? step : width * pixelBytes(info);
    if (width === 0 || height === 0) return;
    if (data.length < rowBytes * height) throw new Error(`image data is ${data.length} bytes, ${rowBytes * height} needed`);
    if (rowBytes % info.bytesPerTexel !== 0) throw new Error(`image row of ${rowBytes} bytes does not fit ${info.bytesPerTexel}-byte texels`);
    const texelWidth = rowBytes / info.bytesPerTexel;
    if (info.kind === "rgba" && texelWidth < width) throw new Error("rgba image row is shorter than its width");
    const bytes = rowBytes * height;
    let array: Uint8Array | Uint16Array | Float32Array;
    const wide = info.bytesPerTexel === 2 || (info.kind === "depth32");
    const element = info.kind === "depth32" ? 4 : info.bytesPerTexel === 2 ? 2 : 1;
    if (!wide || (data.byteOffset % element === 0 && (LITTLE_ENDIAN !== (message.is_bigendian !== 0)))) {
      array = wide ? (element === 2 ? new Uint16Array(data.buffer, data.byteOffset, bytes / 2) : new Float32Array(data.buffer, data.byteOffset, bytes / 4)) : data.subarray(0, bytes);
      this.counts.zeroCopy++;
    } else {
      const swap = LITTLE_ENDIAN === (message.is_bigendian !== 0);
      if (!this.staging || this.staging.length !== bytes) this.staging = new Uint8Array(bytes);
      const staging = this.staging;
      if (swap) for (let i = 0; i + element <= bytes; i += element) for (let k = 0; k < element; k++) staging[i + k] = data[i + element - 1 - k] as number;
      else staging.set(data.subarray(0, bytes));
      array = element === 2 ? new Uint16Array(staging.buffer, 0, bytes / 2) : new Float32Array(staging.buffer, 0, bytes / 4);
      this.counts.copied++;
    }
    this.setKind(info.kind);
    if (this.bitmap) {
      this.bitmap.close();
      this.bitmap = null;
    }
    const key = `${info.kind}:${texelWidth}x${height}`;
    let texture = this.texture;
    if (!texture || !(texture as DataTexture).isDataTexture || (texture.userData["key"] as string) !== key) {
      this.disposeTexture();
      texture = makeDataTexture(info, array, texelWidth, height);
      texture.userData["key"] = key;
      this.texture = texture;
    } else {
      (texture as DataTexture).image.data = array;
    }
    texture.needsUpdate = true;
    const u = this.uniforms;
    u["uData"]!.value = texture;
    u["uSwap"]!.value = info.swap;
    u["uBayer"]!.value = info.bayerPattern;
    this.setSize(width, height);
  }

  /** Uses a decoded image (JPEG, PNG) as the picture. Takes ownership: the previous bitmap is closed, and `dispose` closes this one. */
  feedBitmap(bitmap: ImageBitmap): void {
    this.setKind("bitmap");
    const previous = this.bitmap;
    this.bitmap = bitmap;
    let texture = this.texture;
    if (!texture || (texture as DataTexture).isDataTexture || bitmap.width !== this.width || bitmap.height !== this.height) {
      this.disposeTexture();
      texture = new Texture(bitmap as unknown as HTMLImageElement);
      texture.flipY = false;
      texture.generateMipmaps = false;
      texture.minFilter = texture.magFilter = LinearFilter;
      this.texture = texture;
    } else {
      texture.image = bitmap;
    }
    texture.needsUpdate = true;
    previous?.close();
    this.counts.bitmaps++;
    this.uniforms["uData"]!.value = texture;
    this.setSize(bitmap.width, bitmap.height);
  }

  /**
   * Uses a YCbCr image (a JPEG's planes) as the picture. The planes are uploaded on the next render from the views given, so they
   * must stay unchanged until the next image is fed.
   */
  feedPlanes(image: PlanarImage): void {
    const { width, height, chromaWidth: cw, chromaHeight: ch, planes } = image;
    if (width === 0 || height === 0) return;
    const nv12 = image.layout === "nv12";
    // Width, height and bytes per sample of each plane.
    const sizes: [number, number, number][] = nv12 ? [[width, height, 1], [cw, ch, 2]] : [[width, height, 1], [cw, ch, 1], [cw, ch, 1]];
    if (planes.length < sizes.length) throw new Error(`a ${image.layout} image needs ${sizes.length} planes, got ${planes.length}`);
    sizes.forEach(([w, h, k], i) => {
      const n = (planes[i] as Uint8Array).length;
      if (n < w * h * k) throw new Error(`plane ${i} is ${n} bytes, ${w * h * k} needed`);
    });
    this.setKind(nv12 ? "nv12" : "yuv");
    if (this.bitmap) {
      this.bitmap.close();
      this.bitmap = null;
    }
    const key = `${image.layout}:${width}x${height}:${cw}x${ch}`;
    const views = sizes.map(([w, h, k], i) => (planes[i] as Uint8Array).subarray(0, w * h * k));
    let textures: DataTexture[];
    if (this.texture && (this.texture.userData["key"] as string) === key) {
      textures = [this.texture as DataTexture, ...this.chroma];
      textures.forEach((t, i) => (t.image.data = views[i] as Uint8Array));
    } else {
      this.disposeTexture();
      textures = sizes.map(([w, h, k], i) => {
        const t = new DataTexture(views[i] as Uint8Array, w, h, k === 2 ? RGFormat : RedFormat, UnsignedByteType);
        t.magFilter = t.minFilter = LinearFilter;
        t.generateMipmaps = false;
        t.unpackAlignment = 1;
        return t;
      });
      (textures[0] as DataTexture).userData["key"] = key;
      this.texture = textures[0] as DataTexture;
      this.chroma = textures.slice(1);
    }
    for (const t of textures) t.needsUpdate = true;
    const u = this.uniforms;
    u["uData"]!.value = textures[0];
    u["uChromaA"]!.value = textures[1];
    u["uChromaB"]!.value = textures[nv12 ? 1 : 2];
    // Chroma sample j covers pixels j * (width / chromaWidth) onwards, so the image's coordinate t is t * width / (sub * chromaWidth) in the chroma plane.
    const sx = cw >= width ? 1 : 2;
    const sy = ch >= height ? 1 : 2;
    u["uChromaScale"]!.value = [width / (sx * cw), height / (sy * ch)];
    const conversion = yuvToRgb(image.matrix, image.fullRange);
    (u["uYuvMatrix"]!.value as Matrix3).set(...(conversion.matrix as [number, number, number, number, number, number, number, number, number]));
    (u["uYuvOffset"]!.value as Vector3).set(...conversion.offset);
    this.counts.planes++;
    this.setSize(width, height);
  }

  private setSize(width: number, height: number): void {
    this.uniforms["uSize"]!.value = [width, height];
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.onResize?.();
    }
  }

  private disposeTexture(): void {
    this.texture?.dispose();
    this.texture = null;
    for (const t of this.chroma) t.dispose();
    this.chroma = [];
    this.uniforms["uChromaA"]!.value = null;
    this.uniforms["uChromaB"]!.value = null;
  }

  /** Frees the textures and the material. */
  dispose(): void {
    this.disposeTexture();
    this.palette?.dispose();
    this.palette = null;
    this.bitmap?.close();
    this.bitmap = null;
    this.material.dispose();
  }
}

function isImageKind(kind: SurfaceKind): kind is ImageKind {
  return kind !== "bitmap" && kind !== "yuv" && kind !== "nv12";
}

function pixelBytes(info: EncodingInfo): number {
  switch (info.kind) {
    case "rgb":
      return 3;
    case "rgba":
    case "depth32":
      return 4;
    case "mono16":
    case "depth16":
      return 2;
    default:
      return 1;
  }
}

function makeDataTexture(info: EncodingInfo, array: Uint8Array | Uint16Array | Float32Array, width: number, height: number): DataTexture {
  let texture: DataTexture;
  if (info.kind === "rgba") texture = new DataTexture(array as Uint8Array, width, height, RGBAFormat, UnsignedByteType);
  else if (info.kind === "mono16" || info.kind === "depth16") {
    texture = new DataTexture(array as Uint16Array, width, height, RedIntegerFormat, UnsignedShortType);
    texture.internalFormat = "R16UI";
  } else if (info.kind === "depth32") {
    texture = new DataTexture(array as Float32Array, width, height, RedFormat, FloatType);
    texture.internalFormat = "R32F";
  } else texture = new DataTexture(array as Uint8Array, width, height, RedFormat, UnsignedByteType);
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  return texture;
}
