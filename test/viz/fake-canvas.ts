// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A stand-in for OffscreenCanvas with the 2D context calls the glyph atlas makes: every character is
// 20 px wide (40 px for code points above U+2E7F) and drawn as a solid block of ink inset by 2 px
// from its advance, between the line's middle and 16 px above and below it.

import { vi } from "vitest";

/** What the fake canvases recorded. */
export interface CanvasRecord {
  /** The characters drawn, in order. */
  drawn: string[];
}

/** Replaces `OffscreenCanvas` with the fake until `vi.unstubAllGlobals()`. */
export function stubGlyphCanvas(): CanvasRecord {
  const rec: CanvasRecord = { drawn: [] };
  const advanceOf = (t: string): number => {
    let w = 0;
    for (const ch of t) w += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 40 : 20;
    return w;
  };
  class FakeCanvas {
    constructor(
      public width: number,
      public height: number,
    ) {}
    getContext(): unknown {
      let drawnAt: { x: number; y: number; w: number } | null = null;
      return {
        font: "",
        textBaseline: "",
        textAlign: "",
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        measureText: (t: string) => {
          const width = advanceOf(t);
          return t === " " ? { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0 } : { width, actualBoundingBoxLeft: -2, actualBoundingBoxRight: width - 2 };
        },
        fillText: (t: string, x: number, y: number) => {
          rec.drawn.push(t);
          drawnAt = { x, y, w: advanceOf(t) };
        },
        getImageData: (x0: number, y0: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4);
          const at = drawnAt;
          if (at) {
            for (let y = 0; y < h; y++) {
              for (let x = 0; x < w; x++) {
                const inside = x + x0 >= at.x + 2 && x + x0 < at.x + at.w - 2 && Math.abs(y + y0 - at.y) <= 16;
                if (inside) data[(y * w + x) * 4 + 3] = 255;
              }
            }
          }
          return { data };
        },
        fillRect: () => undefined,
        clearRect: () => undefined,
        beginPath: () => undefined,
        moveTo: () => undefined,
        lineTo: () => undefined,
        stroke: () => undefined,
      };
    }
  }
  vi.stubGlobal("OffscreenCanvas", FakeCanvas);
  return rec;
}
