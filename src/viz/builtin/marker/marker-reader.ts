// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A reader of `visualization_msgs/msg/Marker` and `MarkerArray` CDR payloads (XCDR1, little endian) that
// decodes every marker into one reused object instead of a new object tree per marker. The marker
// display copies what it keeps out of it, so a large array allocates nothing per marker once the
// display has seen its markers: no objects for poses, colours or points, and strings that repeat the
// previous marker's (namespace, frame, text) are not decoded again. Byte arrays (`mesh_file.data`,
// `texture.data`) are views of the payload, valid until the next marker is read.

import { readString } from "../../../cdr/runtime.js";
import { CdrError } from "../../../cdr/index.js";
import type { Marker } from "./visuals.js";

type Point = Marker["points"][number];
type Color = Marker["color"];

/** A marker with every nested object present, for reuse. */
export function emptyMarker(): Marker {
  return {
    header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "" },
    ns: "",
    id: 0,
    type: 0,
    action: 0,
    pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    scale: { x: 0, y: 0, z: 0 },
    color: { r: 0, g: 0, b: 0, a: 0 },
    lifetime: { sec: 0, nanosec: 0 },
    frame_locked: false,
    points: [],
    colors: [],
    texture_resource: "",
    texture: { header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "" }, format: "", data: new Uint8Array(0) },
    uv_coordinates: [],
    text: "",
    mesh_resource: "",
    mesh_file: { filename: "", data: new Uint8Array(0) },
    mesh_use_embedded_materials: false,
  } as unknown as Marker;
}

/** Reads Marker and MarkerArray payloads into one reused marker. */
export class MarkerReader {
  private bytes: Uint8Array = new Uint8Array(0);
  private view: DataView = new DataView(new ArrayBuffer(0));
  private pos = 0;
  private readonly marker = emptyMarker();
  private readonly pointPool: Point[] = [];
  private readonly colorPool: Color[] = [];
  private readonly uvPool: { u: number; v: number }[] = [];

  /** Calls `visit` with each marker of a `MarkerArray` payload (with its 4-byte CDR header), in order; the marker object is reused. */
  readArray(payload: Uint8Array, visit: (m: Marker) => void): void {
    this.begin(payload);
    const n = this.u32();
    for (let i = 0; i < n; i++) {
      this.readMarker();
      visit(this.marker);
    }
  }

  /** Calls `visit` with the marker of a `Marker` payload. */
  readOne(payload: Uint8Array, visit: (m: Marker) => void): void {
    this.begin(payload);
    this.readMarker();
    visit(this.marker);
  }

  private begin(payload: Uint8Array): void {
    if (payload.length < 4) throw new CdrError("payload shorter than the 4-byte CDR header");
    if (payload[0] !== 0 || payload[1] !== 1) throw new CdrError("visualization_msgs: only XCDR1 little-endian (0x0001) is handled");
    this.bytes = payload;
    this.view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    this.pos = 4;
  }

  /** Aligns to `n` bytes (a power of two) from the start of the CDR body. */
  private align(n: number): void {
    this.pos = ((this.pos - 4 + n - 1) & -n) + 4;
  }

  private u32(): number {
    const p = ((this.pos - 4 + 3) & -4) + 4;
    const v = this.view.getUint32(p, true);
    this.pos = p + 4;
    return v;
  }

  private i32(): number {
    const p = ((this.pos - 4 + 3) & -4) + 4;
    const v = this.view.getInt32(p, true);
    this.pos = p + 4;
    return v;
  }

  private f32(): number {
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  private f64(): number {
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  private bool(): boolean {
    const v = this.view.getUint8(this.pos) !== 0;
    this.pos += 1;
    return v;
  }

  /** A string; `previous` is returned when the bytes spell it, which saves decoding repeated strings. */
  private string(previous: string): string {
    const n = this.u32();
    const start = this.pos;
    if (n === 0 || start + n > this.bytes.length) {
      if (n !== 0) throw new CdrError("visualization_msgs: payload shorter than its definition");
      return "";
    }
    this.pos += n;
    const len = n - 1;
    const b = this.bytes;
    if (previous.length === len) {
      let same = true;
      for (let i = 0; i < len; i++) {
        if (previous.charCodeAt(i) !== b[start + i]) {
          same = false;
          break;
        }
      }
      if (same) return previous;
    }
    return readString(b, start, len);
  }

  private octets(): Uint8Array {
    const n = this.u32();
    if (this.pos + n > this.bytes.length) throw new CdrError("visualization_msgs: payload shorter than its definition");
    const v = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  private readMarker(): void {
    const m = this.marker;
    const h = m.header;
    h.stamp.sec = this.i32();
    h.stamp.nanosec = this.u32();
    h.frame_id = this.string(h.frame_id);
    m.ns = this.string(m.ns);
    m.id = this.i32();
    m.type = this.i32();
    m.action = this.i32();
    this.align(8);
    const p = m.pose.position;
    p.x = this.f64();
    p.y = this.f64();
    p.z = this.f64();
    const q = m.pose.orientation;
    q.x = this.f64();
    q.y = this.f64();
    q.z = this.f64();
    q.w = this.f64();
    const s = m.scale;
    s.x = this.f64();
    s.y = this.f64();
    s.z = this.f64();
    const c = m.color;
    c.r = this.f32();
    c.g = this.f32();
    c.b = this.f32();
    c.a = this.f32();
    m.lifetime.sec = this.i32();
    m.lifetime.nanosec = this.u32();
    m.frame_locked = this.bool();
    const np = this.u32();
    const points = m.points;
    const pool = this.pointPool;
    points.length = np;
    if (np > 0) this.align(8);
    if (this.pos + np * 24 > this.bytes.length) throw new CdrError("visualization_msgs: payload shorter than its definition");
    for (let i = 0; i < np; i++) {
      const pt = (pool[i] ??= { x: 0, y: 0, z: 0 });
      pt.x = this.f64();
      pt.y = this.f64();
      pt.z = this.f64();
      points[i] = pt;
    }
    const nc = this.u32();
    const colors = m.colors;
    const cpool = this.colorPool;
    colors.length = nc;
    if (this.pos + nc * 16 > this.bytes.length) throw new CdrError("visualization_msgs: payload shorter than its definition");
    for (let i = 0; i < nc; i++) {
      const col = (cpool[i] ??= { r: 0, g: 0, b: 0, a: 0 });
      col.r = this.f32();
      col.g = this.f32();
      col.b = this.f32();
      col.a = this.f32();
      colors[i] = col;
    }
    m.texture_resource = this.string(m.texture_resource);
    const t = m.texture;
    t.header.stamp.sec = this.i32();
    t.header.stamp.nanosec = this.u32();
    t.header.frame_id = this.string(t.header.frame_id);
    t.format = this.string(t.format);
    t.data = this.octets();
    const nu = this.u32();
    const uv = m.uv_coordinates as { u: number; v: number }[];
    const upool = this.uvPool;
    uv.length = nu;
    if (this.pos + nu * 8 > this.bytes.length) throw new CdrError("visualization_msgs: payload shorter than its definition");
    for (let i = 0; i < nu; i++) {
      const x = (upool[i] ??= { u: 0, v: 0 });
      x.u = this.f32();
      x.v = this.f32();
      uv[i] = x;
    }
    m.text = this.string(m.text);
    m.mesh_resource = this.string(m.mesh_resource);
    m.mesh_file.filename = this.string(m.mesh_file.filename);
    m.mesh_file.data = this.octets();
    m.mesh_use_embedded_materials = this.bool();
  }
}

/**
 * Copies `from` into `to`, reusing the nested objects and arrays of `to`; byte arrays are copied when
 * they are views of a payload. Returns `to`.
 */
export function copyMarker(from: Marker, to: Marker): Marker {
  to.header.stamp.sec = from.header.stamp.sec;
  to.header.stamp.nanosec = from.header.stamp.nanosec;
  to.header.frame_id = from.header.frame_id;
  to.ns = from.ns;
  to.id = from.id;
  to.type = from.type;
  to.action = from.action;
  const fp = from.pose;
  const tp = to.pose;
  tp.position.x = fp.position.x;
  tp.position.y = fp.position.y;
  tp.position.z = fp.position.z;
  tp.orientation.x = fp.orientation.x;
  tp.orientation.y = fp.orientation.y;
  tp.orientation.z = fp.orientation.z;
  tp.orientation.w = fp.orientation.w;
  to.scale.x = from.scale.x;
  to.scale.y = from.scale.y;
  to.scale.z = from.scale.z;
  copyColor(from.color, to.color);
  to.lifetime.sec = from.lifetime.sec;
  to.lifetime.nanosec = from.lifetime.nanosec;
  to.frame_locked = from.frame_locked;
  const fpts = from.points;
  const tpts = to.points;
  const np = fpts.length;
  for (let i = 0; i < np; i++) {
    const a = fpts[i] as Point;
    const b = tpts[i];
    if (b) {
      b.x = a.x;
      b.y = a.y;
      b.z = a.z;
    } else tpts[i] = { x: a.x, y: a.y, z: a.z };
  }
  tpts.length = np;
  const fcol = from.colors;
  const tcol = to.colors;
  const nc = fcol.length;
  for (let i = 0; i < nc; i++) {
    const a = fcol[i] as Color;
    const b = tcol[i];
    if (b) copyColor(a, b);
    else tcol[i] = { r: a.r, g: a.g, b: a.b, a: a.a };
  }
  tcol.length = nc;
  // Fields the visuals do not draw may be absent from markers built by hand.
  to.texture_resource = from.texture_resource ?? "";
  const ft = from.texture as Marker["texture"] | undefined;
  if (ft) {
    to.texture.header.stamp.sec = ft.header.stamp.sec;
    to.texture.header.stamp.nanosec = ft.header.stamp.nanosec;
    to.texture.header.frame_id = ft.header.frame_id;
    to.texture.format = ft.format;
    to.texture.data = ownBytes(ft.data, to.texture.data);
  }
  const fuv = (from.uv_coordinates as { u: number; v: number }[] | undefined) ?? [];
  const tuv = to.uv_coordinates as { u: number; v: number }[];
  for (let i = 0; i < fuv.length; i++) {
    const a = fuv[i] as { u: number; v: number };
    const b = tuv[i];
    if (b) {
      b.u = a.u;
      b.v = a.v;
    } else tuv[i] = { u: a.u, v: a.v };
  }
  tuv.length = fuv.length;
  to.text = from.text;
  to.mesh_resource = from.mesh_resource;
  const fm = from.mesh_file as Marker["mesh_file"] | undefined;
  to.mesh_file.filename = fm?.filename ?? "";
  to.mesh_file.data = ownBytes(fm?.data ?? NO_BYTES, to.mesh_file.data);
  to.mesh_use_embedded_materials = from.mesh_use_embedded_materials ?? false;
  return to;
}

function copyColor(a: Color, b: Color): void {
  b.r = a.r;
  b.g = a.g;
  b.b = a.b;
  b.a = a.a;
}

const NO_BYTES = new Uint8Array(0);

/** `from` as bytes of its own: empty arrays share one, others are copied (into `previous` when it has the same length). */
function ownBytes(from: ArrayLike<number>, previous: ArrayLike<number>): Uint8Array {
  if (from.length === 0) return NO_BYTES;
  const out = previous instanceof Uint8Array && previous !== NO_BYTES && previous.length === from.length ? previous : new Uint8Array(from.length);
  out.set(from);
  return out;
}
