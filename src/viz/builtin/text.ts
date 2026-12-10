// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Text as a texture: names of frames and TEXT_VIEW_FACING markers. The glyphs are drawn with the 2D
// canvas API of an OffscreenCanvas (also available in a Worker) or, without one, of a canvas
// element; a runtime with neither draws no text.

import { CanvasTexture, SRGBColorSpace, type Texture } from "three";

export interface TextTexture {
  texture: Texture;
  /** Width over height of the text. */
  aspect: number;
}

/** The part of the 2D canvas context that text drawing and readouts use. */
export type Context2D = {
  font: string;
  textBaseline: string;
  textAlign: string;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  measureText(t: string): { width: number };
  fillText(t: string, x: number, y: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
};

/** A 2D canvas of a size: an OffscreenCanvas (also in a Worker) or a canvas element; null where the runtime has neither. */
export function makeCanvas(width: number, height: number): { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: Context2D } | null {
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (ctx) return { canvas, ctx: ctx as unknown as Context2D };
    }
    if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (ctx) return { canvas, ctx: ctx as unknown as Context2D };
    }
  } catch {
    // no canvas in this runtime
  }
  return null;
}

const PIXELS = 64;

/** Draws `text` in `color` (0xRRGGBB) on a transparent background; null when the runtime cannot draw text. */
export function makeTextTexture(text: string, color = 0xffffff): TextTexture | null {
  const probe = makeCanvas(8, 8);
  if (!probe) return null;
  const font = `${PIXELS}px sans-serif`;
  probe.ctx.font = font;
  const width = Math.max(8, Math.ceil(probe.ctx.measureText(text).width) + 8);
  const height = Math.ceil(PIXELS * 1.3);
  const made = makeCanvas(width, height);
  if (!made) return null;
  made.ctx.font = font;
  made.ctx.textBaseline = "middle";
  made.ctx.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
  made.ctx.fillText(text, 4, height / 2);
  const texture = new CanvasTexture(made.canvas as HTMLCanvasElement);
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = false;
  return { texture, aspect: width / height };
}

/** Text textures by string and colour, shared between sprites; `dispose` frees them all. */
export class TextCache {
  private readonly entries = new Map<string, TextTexture | null>();

  constructor(private readonly limit = 256) {}

  get(text: string, color = 0xffffff): TextTexture | null {
    const key = `${color}:${text}`;
    if (this.entries.has(key)) return this.entries.get(key) ?? null;
    if (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.get(oldest)?.texture.dispose();
      this.entries.delete(oldest);
    }
    const made = makeTextTexture(text, color);
    this.entries.set(key, made);
    return made;
  }

  dispose(): void {
    for (const t of this.entries.values()) t?.texture.dispose();
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
