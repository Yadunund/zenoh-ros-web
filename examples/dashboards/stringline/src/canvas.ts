// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Canvas helpers: crisp sizing, the colour tokens of the current theme, and number formats.

export interface Surface {
  g: CanvasRenderingContext2D;
  w: number;
  h: number;
}

/** Sizes the backing store to the element and returns a context in CSS pixels, cleared. */
export function begin(canvas: HTMLCanvasElement): Surface {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const bw = Math.round(w * dpr);
  const bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.textRendering = "geometricPrecision";
  return { g, w, h };
}

export interface Inks {
  surface: string;
  raised: string;
  rule: string;
  ink: string;
  muted: string;
  accent: string;
  late: string;
  stop: string;
}

let cached: { theme: string; inks: Inks } | null = null;

export function inks(): Inks {
  const theme = document.documentElement.dataset.theme ?? "light";
  if (cached?.theme === theme) return cached.inks;
  const css = getComputedStyle(document.documentElement);
  const c = (n: string): string => css.getPropertyValue(`--${n}`).trim();
  const value: Inks = { surface: c("surface"), raised: c("raised"), rule: c("rule"), ink: c("ink"), muted: c("muted"), accent: c("accent"), late: c("late"), stop: c("stop") };
  cached = { theme, inks: value };
  return value;
}

export const TEXT = '500 13px "Barlow", sans-serif';
export const SIGN = '600 15px "Barlow Condensed", sans-serif';

/** Milliseconds as `214 ms`, or seconds from one second. */
export const span = (ms: number): string => (Number.isNaN(ms) ? "none yet" : ms < 999.5 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 3000 ? 2 : 1)} s`);

export const clockText = (ms: number): string => new Date(ms).toLocaleTimeString("en-GB");
