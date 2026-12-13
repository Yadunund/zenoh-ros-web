// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** Creates an element: `class.names` after the tag, attributes (functions become listeners), then children. */
export function h<K extends keyof HTMLElementTagNameMap>(spec: K | `${K}.${string}`, attrs: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const [tag, ...classes] = spec.split(".");
  const el = document.createElement(tag as K);
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === "function") el.addEventListener(k, v as EventListener);
    else if (v !== false && v !== undefined) el.setAttribute(k, v === true ? "" : String(v));
  }
  el.append(...children);
  return el;
}

/** Sets the text only when it differs, so a repaint costs nothing and screen readers stay quiet. */
export function text(el: Element, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

export function attr(el: Element, name: string, value: string | null): void {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

/** "0:42", "12:05". */
export function clockSpan(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Sizes a canvas to its CSS box in device pixels and returns a context in CSS pixels, cleared. */
export function fresh(canvas: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const hh = canvas.clientHeight;
  const pw = Math.round(w * dpr);
  const ph = Math.round(hh * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const g = canvas.getContext("2d") as CanvasRenderingContext2D;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, hh);
  return { g, w, h: hh };
}
