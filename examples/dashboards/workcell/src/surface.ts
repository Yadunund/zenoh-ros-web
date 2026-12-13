// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** Colours read from the CSS tokens, so charts and 3D follow the theme. */
export const COLORS = { ground: "", panel: "", ink: "", soft: "", line: "", typical: "", blue: "", red: "", amber: "" };
export type ColorName = keyof typeof COLORS;

export function readColors(): void {
  const style = getComputedStyle(document.documentElement);
  for (const key of Object.keys(COLORS) as ColorName[]) COLORS[key] = style.getPropertyValue(`--${key}`).trim();
}

export function withAlpha(hex: string, alpha: number): string {
  return hex + Math.round(alpha * 255).toString(16).padStart(2, "0");
}

/** A canvas in CSS pixels that keeps its size and pixel ratio up to date. */
export class Surface {
  readonly ctx: CanvasRenderingContext2D;
  w = 0;
  h = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    new ResizeObserver(() => this.fit()).observe(canvas);
    this.fit();
  }

  private fit(): void {
    const ratio = window.devicePixelRatio || 1;
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.w * ratio);
    this.canvas.height = Math.round(this.h * ratio);
  }

  begin(): CanvasRenderingContext2D {
    const ratio = window.devicePixelRatio || 1;
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.ctx.clearRect(0, 0, this.w, this.h);
    this.ctx.lineJoin = this.ctx.lineCap = "round";
    return this.ctx;
  }
}

export function text(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, opts: { color?: string; size?: number; weight?: number; align?: CanvasTextAlign; wide?: boolean } = {}): void {
  setFont(ctx, opts.size ?? 11, opts.weight ?? 500, opts.wide);
  ctx.fillStyle = opts.color ?? COLORS.soft;
  ctx.textAlign = opts.align ?? "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(value, x, y);
}

export function setFont(ctx: CanvasRenderingContext2D, size: number, weight = 500, wide = false): void {
  ctx.font = `${weight} ${wide ? "normal" : "semi-condensed"} ${size}px "Archivo Variable", sans-serif`;
}

/** A number with a true minus sign, and no sign on zero. */
export function signed(value: number, digits: number): string {
  const s = value.toFixed(digits);
  return Number(s) === 0 ? s.replace("-", "") : s.replace("-", "\u2212");
}

export function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string, width = 1, dash: number[] = []): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** A dot with a ring in the surface colour. */
export function dot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, r = 4.5): void {
  ctx.beginPath();
  ctx.arc(x, y, r + 2, 0, 2 * Math.PI);
  ctx.fillStyle = COLORS.panel;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
}

/** Calls `fn` with the pointer's position while a button is down, from the press on. */
export function onDrag(el: HTMLElement, fn: (x: number, y: number, start: boolean) => void, end?: () => void): void {
  el.style.touchAction = "pan-y";
  const at = (e: PointerEvent, start: boolean): void => {
    const box = el.getBoundingClientRect();
    fn(e.clientX - box.left, e.clientY - box.top, start);
  };
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    el.setPointerCapture(e.pointerId);
    at(e, true);
  });
  el.addEventListener("pointermove", (e) => {
    if (el.hasPointerCapture(e.pointerId)) at(e, false);
  });
  for (const type of ["pointerup", "pointercancel"] as const) el.addEventListener(type, () => end?.());
}
