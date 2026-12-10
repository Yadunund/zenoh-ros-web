// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Colormaps and palettes as 256-entry RGBA lookup tables, and the texture that carries one to a
// shader. A colormap turns a normalised scalar into a colour (point clouds, laser scans, depth and
// 16-bit images); a map palette turns an occupancy cell byte into a colour. Both end as a 256 x 1
// RGBA texture, so replacing one is a 1 KB texture update.
//
// The built-in `turbo`, `viridis`, `plasma`, `magma`, `inferno` and `cyan-to-yellow` colormaps and
// the `rerun-map` and `rerun-costmap` palettes follow the definitions in Rerun's
// `crates/ui_tools/re_renderer/src/colormap.rs` (https://github.com/rerun-io/rerun, MIT OR
// Apache-2.0; see NOTICE): the same coefficients, the same f32 arithmetic and the same truncating
// conversion to bytes. The polynomial fits are by Anton Mikhailov and Ruofei Du (Turbo, Apache-2.0)
// and by the shadertoy author of https://www.shadertoy.com/view/WlfXRN (Matplotlib maps, CC0);
// cyan-to-yellow is by Rasmus Bronnegard (CC0).

import { DataTexture, LinearFilter, NearestFilter, RGBAFormat, UnsignedByteType } from "three";

/** Entries in a lookup table. */
export const LUT_SIZE = 256;

/** Bytes in a lookup table: 256 RGBA entries. */
export const LUT_BYTES = LUT_SIZE * 4;

/** A colour: 0xRRGGBB, or red, green, blue (and alpha) as numbers from 0 to 255; alpha defaults to 255. */
export type ColorValue = number | readonly [number, number, number] | readonly [number, number, number, number];

/** One stop of a gradient: the colour at the position `t` from 0 (the low end) to 1 (the high end). */
export interface ColorStop {
  /** Position along the colormap, 0 to 1. */
  t: number;
  /** The colour at `t`. */
  color: ColorValue;
}

/** The names of the built-in colormaps. */
export type BuiltinColormap = "rainbow" | "depth-rainbow" | "gray" | "turbo" | "viridis" | "plasma" | "magma" | "inferno" | "cyan-to-yellow";

/** The names of the built-in colormaps, in a stable order. */
export const BUILTIN_COLORMAPS: readonly BuiltinColormap[] = ["rainbow", "depth-rainbow", "gray", "turbo", "viridis", "plasma", "magma", "inferno", "cyan-to-yellow"];

/**
 * A colormap: a built-in name, a gradient between colour stops (linear in 8-bit RGBA, each stop at
 * a position from 0 to 1, the ends held outside the first and last stop), or an explicit table
 * of 256 RGBA entries (1024 bytes; a plain array of numbers, as JSON gives, is accepted).
 * Entry `i` is the colour at the normalised value `i / 255`.
 */
export type Colormap = BuiltinColormap | ColormapStops | ColormapLut;

/** A colormap given as a gradient between colour stops. */
export interface ColormapStops {
  /** The stops, in any order, at least one. */
  stops: readonly ColorStop[];
}

/** A colormap or palette given as an explicit table. */
export interface ColormapLut {
  /** 256 RGBA entries, 1024 bytes, as a `Uint8Array` or a plain number array. */
  lut: Uint8Array | readonly number[];
}

/** What a display does with a value outside the range of its colormap: `clamp` holds the end colours, `wrap` repeats the colormap. */
export type OutOfRange = "clamp" | "wrap";

const f32 = Math.fround;

/** The saturating float to byte conversion of Rust's `as u8`. */
function toByte(x: number): number {
  return x >= 255 ? 255 : x > 0 ? Math.trunc(x) : 0;
}

type Rgba = [number, number, number, number];

function fill(f: (t: number) => Rgba): Uint8Array {
  const lut = new Uint8Array(LUT_BYTES);
  for (let i = 0; i < LUT_SIZE; i++) lut.set(f(f32(i / 255)), i * 4);
  return lut;
}

function gray(t: number): Rgba {
  const v = toByte(f32(f32(t * 255) + 0.5));
  return [v, v, v, 255];
}

/** The hue sweep from blue through cyan, green and yellow to red that point clouds and laser scans draw by default. */
function rainbow(t: number): Rgba {
  const out: number[] = [];
  const off = f32(f32(1 - t) * 0.6667);
  for (const base of [1, 2 / 3, 1 / 3]) {
    const x = f32(base + off);
    const frac = f32(x - Math.floor(x));
    const k = f32(Math.abs(f32(f32(frac * 6) - 3)) - 1);
    out.push(Math.round(Math.min(1, Math.max(0, k)) * 255));
  }
  return [out[0] as number, out[1] as number, out[2] as number, 255];
}

const DEPTH_STOPS: ColorStop[] = [
  { t: 0, color: [26, 26, 140] },
  { t: 0.25, color: [0, 191, 255] },
  { t: 0.5, color: [26, 217, 51] },
  { t: 0.75, color: [255, 230, 0] },
  { t: 1, color: [230, 26, 13] },
];

function poly6(c: readonly (readonly [number, number, number])[], t: number): Rgba {
  const out: number[] = [];
  for (let k = 0; k < 3; k++) {
    let acc = f32(c[6]![k]!);
    for (let d = 5; d >= 0; d--) acc = f32(f32(c[d]![k]!) + f32(t * acc));
    out.push(toByte(f32(acc * 255)));
  }
  return [out[0] as number, out[1] as number, out[2] as number, 255];
}

const VIRIDIS = [
  [0.2777273272234177, 0.005407344544966578, 0.3340998053353061],
  [0.1050930431085774, 1.404613529898575, 1.384590162594685],
  [-0.3308618287255563, 0.214847559468213, 0.09509516302823659],
  [-4.634230498983486, -5.799100973351585, -19.33244095627987],
  [6.228269936347081, 14.17993336680509, 56.69055260068105],
  [4.776384997670288, -13.74514537774601, -65.35303263337234],
  [-5.435455855934631, 4.645852612178535, 26.3124352495832],
] as const;

const PLASMA = [
  [0.05873234392399702, 0.02333670892565664, 0.5433401826748754],
  [2.176514634195958, 0.2383834171260182, 0.7539604599784036],
  [-2.689460476458034, -7.455851135738909, 3.110799939717086],
  [6.130348345893603, 42.3461881477227, -28.51885465332158],
  [-11.10743619062271, -82.66631109428045, 60.13984767418263],
  [10.02306557647065, 71.41361770095349, -54.07218655560067],
  [-3.658713842777788, -22.93153465461149, 18.19190778539828],
] as const;

const MAGMA = [
  [-0.002136485053939, -0.000749655052795, -0.005386127855323],
  [0.2516605407371642, 0.6775232436837668, 2.494026599312351],
  [8.353717279216625, -3.577719514958484, 0.3144679030132573],
  [-27.66873308576866, 14.26473078096533, -13.64921318813922],
  [52.17613981234068, -27.94360607168351, 12.94416944238394],
  [-50.76852536473588, 29.04658282127291, 4.23415299384598],
  [18.65570506591883, -11.48977351997711, -5.601961508734096],
] as const;

const INFERNO = [
  [0.00021894036911922, 0.001651004631001, -0.019480898437091],
  [0.1065134194856116, 0.5639564367884091, 3.932712388889277],
  [11.60249308247187, -3.972853965665698, -15.9423941062914],
  [-41.70399613139459, 17.43639888205313, 44.35414519872813],
  [77.162935699427, -33.40235894210092, -81.80730925738993],
  [-71.31942824499214, 32.62606426397723, 73.20951985803202],
  [25.13112622477341, -12.24266895238567, -23.07032500287172],
] as const;

const TURBO_R4 = [0.13572138, 4.6153926, -42.66032258, 132.13108234] as const;
const TURBO_G4 = [0.09140261, 2.19418839, 4.84296658, -14.18503333] as const;
const TURBO_B4 = [0.1066733, 12.64194608, -60.58204836, 110.36276771] as const;
const TURBO_R2 = [-152.94239396, 59.28637943] as const;
const TURBO_G2 = [4.27729857, 2.82956604] as const;
const TURBO_B2 = [-89.90310912, 27.34824973] as const;

function turbo(t: number): Rgba {
  const v1 = t;
  const v2 = f32(t * t);
  const v3 = f32(v2 * t);
  const w0 = f32(v2 * v2);
  const w1 = f32(v3 * v2);
  const channel = (c4: readonly number[], c2: readonly number[]): number => {
    const a = f32(f32(f32(f32(c4[0]!) + f32(v1 * f32(c4[1]!))) + f32(v2 * f32(c4[2]!))) + f32(v3 * f32(c4[3]!)));
    const b = f32(f32(w0 * f32(c2[0]!)) + f32(w1 * f32(c2[1]!)));
    return toByte(f32(f32(a + b) * 255));
  };
  return [channel(TURBO_R4, TURBO_R2), channel(TURBO_G4, TURBO_G2), channel(TURBO_B4, TURBO_B2), 255];
}

function cyanToYellow(t: number): Rgba {
  const s = f32(f32(t * 2) - 1);
  const k = f32(255 / 4);
  return [toByte(Math.max(0, f32(f32(1 + f32(3 * s)) * k))), toByte(f32(f32(1 + f32(f32(3 * s) * s)) * k)), toByte(Math.max(0, f32(f32(1 - f32(3 * s)) * k))), 255];
}

function parseColor(color: ColorValue, where: string): Rgba {
  if (typeof color === "number") {
    if (!Number.isInteger(color) || color < 0 || color > 0xffffff) throw new RangeError(`${where}: a numeric colour is 0xRRGGBB, got ${color}`);
    return [(color >> 16) & 255, (color >> 8) & 255, color & 255, 255];
  }
  if (!Array.isArray(color) || (color.length !== 3 && color.length !== 4)) throw new TypeError(`${where}: a colour is 0xRRGGBB, [r, g, b] or [r, g, b, a]`);
  for (const c of color) if (typeof c !== "number" || !Number.isFinite(c)) throw new TypeError(`${where}: colour components are finite numbers from 0 to 255`);
  const clamp = (x: number): number => Math.min(255, Math.max(0, Math.round(x)));
  return [clamp(color[0]!), clamp(color[1]!), clamp(color[2]!), color.length === 4 ? clamp(color[3]!) : 255];
}

/** The table of a gradient between colour stops. Throws for no stops, a stop outside 0 to 1 or a malformed colour. */
export function stopsToLut(stops: readonly ColorStop[]): Uint8Array {
  if (!Array.isArray(stops) || stops.length === 0) throw new RangeError("colormap stops: at least one stop is needed");
  const parsed = stops.map((s, i) => {
    if (typeof s !== "object" || s === null || typeof s.t !== "number" || !Number.isFinite(s.t) || s.t < 0 || s.t > 1) throw new RangeError(`colormap stop ${i}: t is a number from 0 to 1`);
    return { t: s.t, rgba: parseColor(s.color, `colormap stop ${i}`) };
  });
  parsed.sort((a, b) => a.t - b.t);
  const lut = new Uint8Array(LUT_BYTES);
  let k = 0;
  for (let i = 0; i < LUT_SIZE; i++) {
    const t = i / 255;
    while (k < parsed.length - 1 && (parsed[k + 1] as { t: number }).t <= t) k++;
    const a = parsed[k] as { t: number; rgba: Rgba };
    const b = parsed[Math.min(k + 1, parsed.length - 1)] as { t: number; rgba: Rgba };
    const f = t <= a.t || b.t === a.t ? 0 : Math.min(1, (t - a.t) / (b.t - a.t));
    for (let c = 0; c < 4; c++) lut[i * 4 + c] = Math.round(a.rgba[c]! + (b.rgba[c]! - a.rgba[c]!) * f);
  }
  return lut;
}

/** Checks a table given as bytes or as numbers and returns it as a `Uint8Array` of 1024 entries; throws for any other length. */
export function checkLut(lut: Uint8Array | readonly number[], what = "colormap lut"): Uint8Array {
  if (lut.length !== LUT_BYTES) throw new RangeError(`${what} has ${lut.length} entries, ${LUT_BYTES} needed (${LUT_SIZE} RGBA bytes)`);
  if (lut instanceof Uint8Array) return lut;
  for (const v of lut) if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError(`${what} holds numbers from 0 to 255`);
  return Uint8Array.from(lut);
}

const builtins = new Map<BuiltinColormap, Uint8Array>();

function builtin(name: BuiltinColormap): Uint8Array {
  let lut = builtins.get(name);
  if (!lut) {
    switch (name) {
      case "rainbow":
        lut = fill(rainbow);
        break;
      case "depth-rainbow":
        lut = stopsToLut(DEPTH_STOPS);
        break;
      case "gray":
        lut = fill(gray);
        break;
      case "turbo":
        lut = fill(turbo);
        break;
      case "viridis":
        lut = fill((t) => poly6(VIRIDIS, t));
        break;
      case "plasma":
        lut = fill((t) => poly6(PLASMA, t));
        break;
      case "magma":
        lut = fill((t) => poly6(MAGMA, t));
        break;
      case "inferno":
        lut = fill((t) => poly6(INFERNO, t));
        break;
      case "cyan-to-yellow":
        lut = fill(cyanToYellow);
        break;
      default:
        throw new RangeError(`unknown colormap "${String(name)}"; the built-in ones are ${BUILTIN_COLORMAPS.join(", ")}`);
    }
    builtins.set(name, lut);
  }
  return lut;
}

/**
 * The 256 x 4 RGBA lookup table of a colormap, as a new array the caller may modify. Throws for an
 * unknown name, stops that are malformed, or a table that is not 1024 numbers long.
 */
export function resolveColormap(colormap: Colormap): Uint8Array {
  if (typeof colormap === "string") return builtin(colormap).slice();
  if (typeof colormap === "object" && colormap !== null) {
    if ("lut" in colormap) return checkLut(colormap.lut).slice();
    if ("stops" in colormap) return stopsToLut(colormap.stops);
  }
  throw new TypeError(`a colormap is a name, { stops } or { lut }; got ${JSON.stringify(colormap)}`);
}

/** True when some entry of a table is not opaque, so a display drawing with it must blend. */
export function lutHasAlpha(lut: Uint8Array): boolean {
  for (let i = 3; i < lut.length; i += 4) if (lut[i] !== 255) return true;
  return false;
}

/** The filter of a colormap texture: `linear` blends neighbouring entries, `nearest` picks one (palettes indexed by an integer). */
export type ColormapFilter = "nearest" | "linear";

/** Makes a 256 x 1 RGBA texture holding a table. */
export function createColormapTexture(lut: Uint8Array, filter: ColormapFilter = "linear"): DataTexture {
  const texture = new DataTexture(lut.slice(), LUT_SIZE, 1, RGBAFormat, UnsignedByteType);
  texture.magFilter = texture.minFilter = filter === "nearest" ? NearestFilter : LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Replaces the entries of a colormap texture with a table and flags it for upload; nothing else about the texture changes. */
export function updateColormapTexture(texture: DataTexture, lut: Uint8Array): void {
  (texture.image.data as Uint8Array).set(lut);
  texture.needsUpdate = true;
}

// ---- map palettes ---------------------------------------------------------------------------

function rerunInterpolate(a: readonly number[], b: readonly number[], t: number): Rgba {
  const u = Math.min(1, Math.max(0, t));
  const ch = (k: number): number => toByte(f32(f32(a[k]!) + f32(f32(f32(b[k]!) - f32(a[k]!)) * u)));
  return [ch(0), ch(1), ch(2), ch(3)];
}

const RERUN_RED = [215, 47, 33, 255] as const;
const RERUN_BLUE = [24, 106, 221, 255] as const;
const RERUN_GREEN = [134, 217, 166, 255] as const;
const RERUN_YELLOW = [246, 218, 117, 255] as const;
const UNKNOWN: Rgba = [112, 137, 134, 255];

/**
 * Rerun's cost map palette (`colormap_costmap_srgba`), indexed by the cell value as an unsigned
 * byte (-1 is 255): 0 transparent; 1 to 98 green to yellow; 99 (inscribed) red; 100 (lethal) blue;
 * 101 to 127 green; 128 to 254 red to yellow; 255 (unknown) teal grey.
 */
export function rerunCostmapPalette(): Uint8Array {
  const p = new Uint8Array(LUT_BYTES);
  for (let v = 0; v < LUT_SIZE; v++) {
    let c: readonly number[];
    if (v === 0) c = [0, 0, 0, 0];
    else if (v < 99) c = rerunInterpolate(RERUN_GREEN, RERUN_YELLOW, f32(v / 98));
    else if (v === 99) c = RERUN_RED;
    else if (v === 100) c = RERUN_BLUE;
    else if (v < 128) c = RERUN_GREEN;
    else if (v < 255) c = rerunInterpolate(RERUN_RED, RERUN_YELLOW, f32(f32(v - 128) / 126));
    else c = UNKNOWN;
    p.set(c, v * 4);
  }
  return p;
}

/**
 * Rerun's RViz map palette (`colormap_rviz_map_srgba`), indexed by the cell value as an unsigned
 * byte: 0 to 100 white to black, the grey truncated rather than floored from the exact ramp; 101 to
 * 127 green; 128 to 254 red to yellow; 255 (unknown) teal grey.
 */
export function rerunMapPalette(): Uint8Array {
  const p = new Uint8Array(LUT_BYTES);
  for (let v = 0; v < LUT_SIZE; v++) {
    let c: readonly number[];
    if (v <= 100) {
      const x = toByte(f32(255 - f32(f32(v * 255) / 100)));
      c = [x, x, x, 255];
    } else if (v < 128) c = [0, 255, 0, 255];
    else if (v < 255) c = [255, toByte(f32(f32(255 * (v - 128)) / 126)), 0, 255];
    else c = UNKNOWN;
    p.set(c, v * 4);
  }
  return p;
}
