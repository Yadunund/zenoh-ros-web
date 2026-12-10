// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { DataTexture, Group, Mesh, NearestFilter, PlaneGeometry, RGBAFormat, ShaderMaterial, UnsignedByteType, Vector3, type Intersection } from "three";
import type { StandardMessages } from "../../ros/index.js";
import { QoS, type RosSubscription } from "../../ros/index.js";
import { checkLut, type ColormapLut, createColormapTexture, LUT_BYTES, LUT_SIZE, rerunCostmapPalette, rerunMapPalette, updateColormapTexture } from "../colormap.js";
import type { DisplayContext } from "../display.js";
import { ObjectDisplay } from "../object-display.js";
import type { PickDetails } from "../pick.js";
import { MessageStats, type DisplayStats } from "../stats.js";

type OccupancyGrid = StandardMessages["nav_msgs/msg/OccupancyGrid"];

/** The part of an `OccupancyGridUpdate` (`map_msgs`) the display uses. */
export interface OccupancyGridUpdate {
  /** The header of the update, when it has one. */
  header?: {
    /** The time of the update. */
    stamp?: {
      /** Whole seconds. */
      sec: number;
      /** Nanoseconds beyond `sec`. */
      nanosec: number;
    };
    /** The frame of the map. */
    frame_id?: string;
  };
  /** Column of the first updated cell. */
  x: number;
  /** Row of the first updated cell. */
  y: number;
  /** Width of the updated rectangle in cells. */
  width: number;
  /** Height of the updated rectangle in cells. */
  height: number;
  /** The cells of the rectangle, row by row. */
  data: Int8Array | ArrayLike<number>;
}

/** The ROS type of the partial updates the map display follows. */
export const OCCUPANCY_GRID_UPDATE_TYPE = "map_msgs/msg/OccupancyGridUpdate";
const OCCUPANCY_GRID_UPDATE_DEFINITION = "std_msgs/Header header\nint32 x\nint32 y\nuint32 width\nuint32 height\nint8[] data";

/** Options of the `map` display. */
export interface MapOptions {
  /**
   * The palette that turns a cell into a colour: `map` (RViz's map palette: free white, occupied black, unknown grey), `costmap`
   * (RViz's costmap palette: free transparent, a blue to red gradient, inscribed cyan, lethal purple), `raw` (the value as grey),
   * `rerun-costmap` or `rerun-map` (Rerun's palettes), `{ lut }` (256 RGBA entries indexed by the cell as an unsigned byte) or a
   * function from the cell as an unsigned byte to a colour (see `MapScheme`; a Worker-mode viewer evaluates it on the main thread
   * and sends the table). Default `map`. Changing it re-uploads no cells.
   */
  scheme?: MapScheme;
  /** Opacity from 0 to 1. Default 0.7. */
  alpha?: number;
  /** The topic of partial updates; `null` for none. Default the map topic with `_updates` appended. */
  updatesTopic?: string | null;
  /**
   * Metres added to the grid's height along the z axis of its frame, so that coplanar grids sit at distinct heights in a
   * perspective view. Default 0.
   */
  z?: number;
  /**
   * Draw order among map displays, an integer: a grid with a higher layer is drawn after, and so over, one with a lower layer
   * whatever the camera position. Equal layers are ordered by distance from the camera, which changes as the camera moves.
   * Every layer is drawn before the lines and poses of other displays. Default 0.
   */
  layer?: number;
  /** The `nav_msgs/msg/OccupancyGrid` topic. */
  topic?: string | null;
  /** Overrides the frame of the grid. */
  frame?: string | null;
}

/** The colour a palette function returns: red, green, blue and optionally alpha, each 0 to 255 (alpha defaults to 255). */
export type MapColor = readonly [number, number, number] | readonly [number, number, number, number];

/**
 * A palette: the name of a built-in one, `{ lut }` (256 RGBA entries, 1024 bytes, indexed by the cell value as an unsigned byte, so
 * -1 is entry 255; a plain number array is accepted), or a function called once for each byte 0 to 255 (never with a signed value:
 * the unknown cell -1 arrives as 255). `rerun-map` is not an alias of `map`: for a cell `i` from 0 to 100 `map` is `255 - floor(2.55 i)` and
 * `rerun-map` is `floor(255 - 2.55 i)`, which differ by one for most cells.
 */
export type MapScheme = "map" | "costmap" | "raw" | "rerun-costmap" | "rerun-map" | ColormapLut | ((value: number) => MapColor);

/** The 256 colours of a scheme, indexed by the cell value as an unsigned byte (-1 is 255), as RGBA bytes: a new array the caller may modify. Throws for an unknown name, a table that is not 1024 numbers long or a function that does not return a colour. */
export function mapPalette(scheme: MapScheme): Uint8Array {
  if (typeof scheme === "function") {
    const p = new Uint8Array(LUT_BYTES);
    for (let i = 0; i < LUT_SIZE; i++) {
      const c = scheme(i);
      if (!Array.isArray(c) || (c.length !== 3 && c.length !== 4) || c.some((x) => typeof x !== "number" || Number.isNaN(x))) throw new TypeError(`the palette function returned ${JSON.stringify(c)} for ${i}; it must return [r, g, b] or [r, g, b, a]`);
      for (let k = 0; k < 4; k++) p[i * 4 + k] = Math.min(255, Math.max(0, Math.round(k < c.length ? (c[k] as number) : 255)));
    }
    return p;
  }
  if (typeof scheme === "object" && scheme !== null && "lut" in scheme) return checkLut(scheme.lut, "map palette lut").slice();
  if (scheme === "rerun-costmap") return rerunCostmapPalette();
  if (scheme === "rerun-map") return rerunMapPalette();
  if (scheme !== "map" && scheme !== "costmap" && scheme !== "raw") throw new RangeError(`unknown map scheme ${JSON.stringify(scheme)}; use map, costmap, raw, rerun-costmap, rerun-map, { lut } or a function`);
  const p = new Uint8Array(LUT_BYTES);
  const put = (i: number, r: number, g: number, b: number, a = 255): void => {
    p[i * 4] = r;
    p[i * 4 + 1] = g;
    p[i * 4 + 2] = b;
    p[i * 4 + 3] = a;
  };
  if (scheme === "raw") {
    for (let i = 0; i < 256; i++) put(i, i, i, i);
    return p;
  }
  if (scheme === "map") {
    for (let i = 0; i <= 100; i++) {
      const v = 255 - Math.floor((255 * i) / 100);
      put(i, v, v, v);
    }
  } else {
    put(0, 0, 0, 0, 0);
    for (let i = 1; i <= 98; i++) {
      const v = Math.floor((255 * i) / 100);
      put(i, v, 0, 255 - v);
    }
    put(99, 0, 255, 255);
    put(100, 255, 0, 255);
  }
  for (let i = 101; i <= 127; i++) put(i, 0, 255, 0);
  for (let i = 128; i <= 254; i++) put(i, 255, Math.floor((255 * (i - 128)) / (254 - 128)), 0);
  put(255, 0x70, 0x89, 0x86);
  return p;
}

/** The render order of layer 0: below the default 0 of lines and poses, which are drawn over every layer. */
const LAYER_BASE_ORDER = -1000;

/** The render order of a map layer; layers are clamped to the 999 below and above layer 0. */
export function mapRenderOrder(layer: number): number {
  return LAYER_BASE_ORDER + Math.max(-999, Math.min(999, Math.round(layer)));
}

const VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Four cells of a row share one RGBA texel; the palette turns the cell value into a colour.
const FRAGMENT = /* glsl */ `
uniform sampler2D uCells;
uniform sampler2D uPalette;
uniform ivec2 uSize;
uniform float uAlpha;
in vec2 vUv;
void main() {
  ivec2 c = clamp(ivec2(floor(vUv * vec2(uSize))), ivec2(0), uSize - 1);
  vec4 t = texelFetch(uCells, ivec2(c.x >> 2, c.y), 0);
  int k = c.x & 3;
  float v = k == 0 ? t.r : (k == 1 ? t.g : (k == 2 ? t.b : t.a));
  vec4 colour = texelFetch(uPalette, ivec2(int(v * 255.0 + 0.5), 0), 0);
  if (colour.a <= 0.0) discard;
  gl_FragColor = vec4(colour.rgb, colour.a * uAlpha);
}`;

/**
 * RViz's Map display for `nav_msgs/OccupancyGrid`, with partial updates from the topic's
 * `OccupancyGridUpdate` stream (Nav2 publishes them as `<topic>_updates`). The grid is one texture,
 * four cells to an RGBA texel, so the cells go to the GPU as the bytes that arrived: a grid
 * whose width is a multiple of four is uploaded straight from the received buffer, any other width
 * is copied into a padded buffer the display reuses. An update writes into a buffer the display
 * owns (copied from the received one at the first update after a full map) and uploads only the
 * rows it touched, through the texture's update ranges. A palette texture turns a cell into a
 * colour, so changing the scheme re-uploads nothing of the grid.
 */
export class MapDisplay extends ObjectDisplay {
  private options: MapOptions;
  private readonly root = new Group();
  private readonly geometry = new PlaneGeometry(1, 1).translate(0.5, 0.5, 0);
  private readonly material: ShaderMaterial;
  private readonly mesh: Mesh;
  private texture: DataTexture | null = null;
  private palette: DataTexture | null = null;
  private subscriptions: RosSubscription[] = [];
  private readonly counters = new MessageStats();
  private readonly updateCounters = new MessageStats();
  private width = 0;
  private height = 0;
  private textureWidth = 0;
  private originZ = 0;
  /** The bytes behind the texture are ours to write (not a view of a received message). */
  private owned = false;
  private uploaded = false;
  /** Whole-grid uploads and partial uploads, for tests and diagnostics. */
  counts = {
    /** Whole grids handled. */
    maps: 0,
    /** Partial updates handled. */
    updates: 0,
    /** Grids uploaded straight from the received buffer. */
    zeroCopyMaps: 0,
    /** Grids copied into a buffer of the display's own first (a width that is not a multiple of 4). */
    copiedMaps: 0,
    /** Buffers the display allocated. */
    bufferAllocations: 0,
  };

  /** Creates a map display. */
  constructor(options: MapOptions = {}) {
    super("map");
    this.options = { ...options };
    this.topic = options.topic ?? null;
    this.frameOverride = options.frame ?? null;
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uCells: { value: null }, uPalette: { value: null }, uSize: { value: [1, 1] }, uAlpha: { value: options.alpha ?? 0.7 } },
      transparent: true,
      depthWrite: false,
      // The grid lies in the ground plane; lines and poses drawn at the same height (a path, a footprint) must win the depth test over it.
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = mapRenderOrder(options.layer ?? 0);
    this.mesh.visible = false;
    this.root.add(this.mesh);
    this.setObject(this.root);
    this.setPalette(options.scheme ?? "map");
  }

  protected override onAttach(context: DisplayContext): void {
    if (this.topic) this.subscribe(this.topic, context);
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.closeSubscriptions();
    if (topic && this.context) this.subscribe(topic, this.context);
  }

  /** Applies a new `scheme`, `alpha`, `z`, `layer`, `frame` or `updatesTopic`. */
  setOptions(options: Record<string, unknown>): void {
    const o = options as MapOptions;
    this.options = { ...this.options, ...o };
    if (o.scheme !== undefined) this.setPalette(o.scheme);
    if (o.alpha !== undefined) (this.material.uniforms as Record<string, { value: unknown }>)["uAlpha"]!.value = o.alpha;
    if (o.layer !== undefined) this.mesh.renderOrder = mapRenderOrder(o.layer);
    if (o.z !== undefined) this.mesh.position.z = this.originZ + o.z;
    if ("frame" in o) this.setFrame(o.frame ?? null);
    if ("updatesTopic" in o && this.topic && this.context) {
      this.closeSubscriptions();
      this.subscribe(this.topic, this.context);
    }
    this.context?.requestRender();
  }

  private setPalette(scheme: MapScheme): void {
    const lut = mapPalette(scheme);
    if (this.palette) updateColormapTexture(this.palette, lut);
    else {
      this.palette = createColormapTexture(lut, "nearest");
      (this.material.uniforms as Record<string, { value: unknown }>)["uPalette"]!.value = this.palette;
    }
  }

  private subscribe(topic: string, context: DisplayContext): void {
    const node = context.node;
    if (!node) {
      context.reportError(new Error(`display "map" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    const fail = (e: unknown): void => context.reportError(e, this);
    this.subscriptions.push(
      node.createSubscription<OccupancyGrid>(
        topic,
        "nav_msgs/msg/OccupancyGrid",
        (m, info) => {
          this.counters.begin();
          try {
            this.feed(m);
          } catch (e) {
            fail(e);
          }
          this.counters.end(info);
        },
        { qos: QoS.transientLocal },
      ),
    );
    const updates = this.options.updatesTopic === undefined ? `${topic}_updates` : this.options.updatesTopic;
    if (updates) {
      if (!node.context.registry.hasMessage(OCCUPANCY_GRID_UPDATE_TYPE)) node.context.registerMessage(OCCUPANCY_GRID_UPDATE_TYPE, OCCUPANCY_GRID_UPDATE_DEFINITION);
      this.subscriptions.push(
        node.createSubscription<OccupancyGridUpdate>(updates, OCCUPANCY_GRID_UPDATE_TYPE, (m, info) => {
          this.updateCounters.begin();
          try {
            this.feedUpdate(m);
          } catch (e) {
            fail(e);
          }
          this.updateCounters.end(info);
        }),
      );
    }
  }

  private closeSubscriptions(): void {
    for (const s of this.subscriptions.splice(0)) s.close();
  }

  /** Shows a whole grid. */
  feed(map: OccupancyGrid): void {
    const w = map.info.width;
    const h = map.info.height;
    if (w === 0 || h === 0 || map.data.length < w * h) return;
    const tw = Math.ceil(w / 4);
    const bytes = tw * 4 * h;
    const cells = new Uint8Array(map.data.buffer, map.data.byteOffset, w * h);
    let data: Uint8Array;
    if (w % 4 === 0) {
      data = cells;
      this.owned = false;
      this.counts.zeroCopyMaps++;
    } else {
      const previous = this.texture && this.owned && this.width === w && this.height === h ? (this.texture.image.data as Uint8Array) : null;
      data = previous ?? new Uint8Array(bytes);
      if (!previous) this.counts.bufferAllocations++;
      for (let r = 0; r < h; r++) data.set(cells.subarray(r * w, (r + 1) * w), r * tw * 4);
      this.owned = true;
      this.counts.copiedMaps++;
    }
    if (!this.texture || this.width !== w || this.height !== h) {
      this.texture?.dispose();
      const texture = new DataTexture(data, tw, h, RGBAFormat, UnsignedByteType);
      texture.magFilter = texture.minFilter = NearestFilter;
      texture.generateMipmaps = false;
      texture.onUpdate = () => {
        this.uploaded = true;
      };
      this.texture = texture;
      this.width = w;
      this.height = h;
      this.textureWidth = tw;
      const u = this.material.uniforms as Record<string, { value: unknown }>;
      u["uCells"]!.value = texture;
      u["uSize"]!.value = [w, h];
    } else {
      this.texture.image.data = data;
    }
    const texture = this.texture;
    // Until this grid has reached the GPU, an update must not upload rows alone.
    this.uploaded = false;
    texture.clearUpdateRanges();
    texture.needsUpdate = true;
    const res = map.info.resolution;
    const o = map.info.origin;
    this.mesh.scale.set(w * res, h * res, 1);
    this.originZ = o.position.z;
    this.mesh.position.set(o.position.x, o.position.y, o.position.z + (this.options.z ?? 0));
    this.mesh.quaternion.set(o.orientation.x, o.orientation.y, o.orientation.z, o.orientation.w);
    this.mesh.visible = true;
    this.contentFrame = map.header.frame_id;
    this.contentStamp = map.header.stamp.sec + map.header.stamp.nanosec * 1e-9;
    this.counts.maps++;
    this.context?.requestRender();
  }

  /** Writes a rectangle of cells into the grid on screen and uploads only the rows it covers. Updates that arrive before the first grid are dropped. */
  feedUpdate(update: OccupancyGridUpdate): void {
    const texture = this.texture;
    if (!texture) return;
    const { x, y, width, height } = update;
    if (x < 0 || y < 0 || x + width > this.width || y + height > this.height || update.data.length < width * height) return;
    const stride = this.textureWidth * 4;
    if (!this.owned) {
      const staging = new Uint8Array(stride * this.height);
      staging.set(texture.image.data as Uint8Array);
      texture.image.data = staging;
      this.owned = true;
      this.counts.bufferAllocations++;
    }
    const data = texture.image.data as Uint8Array;
    const src = update.data;
    const bytes = src instanceof Int8Array ? new Uint8Array(src.buffer, src.byteOffset, src.length) : null;
    const trackRanges = this.uploaded && texture.updateRanges !== undefined;
    for (let r = 0; r < height; r++) {
      const rowStart = (y + r) * stride;
      if (bytes) data.set(bytes.subarray(r * width, (r + 1) * width), rowStart + x);
      else for (let c = 0; c < width; c++) data[rowStart + x + c] = (src[r * width + c] as number) & 255;
      if (trackRanges) {
        const first = rowStart + (x & ~3);
        const last = Math.min(rowStart + stride, rowStart + ((x + width + 3) & ~3));
        texture.addUpdateRange(first, last - first);
      }
    }
    if (!trackRanges) texture.clearUpdateRanges();
    texture.needsUpdate = true;
    this.counts.updates++;
    this.context?.requestRender();
  }

  /** The cell of the grid that was hit and its value (0 to 100, -1 for unknown). */
  describePick(hit: Intersection): PickDetails | null {
    const texture = this.texture;
    if (hit.object !== this.mesh || !texture) return null;
    const local = this.mesh.worldToLocal(new Vector3(hit.point.x, hit.point.y, hit.point.z));
    const column = Math.min(this.width - 1, Math.max(0, Math.floor(local.x * this.width)));
    const row = Math.min(this.height - 1, Math.max(0, Math.floor(local.y * this.height)));
    const byte = (texture.image.data as Uint8Array)[row * this.textureWidth * 4 + column] as number;
    return { kind: "map", column, row, value: byte > 127 ? byte - 256 : byte };
  }

  /** Counts of the whole grids handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  /** Counts of the updates handled. */
  updateStats(): DisplayStats {
    return this.updateCounters.snapshot();
  }

  protected override onDispose(): void {
    this.closeSubscriptions();
    this.texture = null;
    this.palette = null;
  }
}
