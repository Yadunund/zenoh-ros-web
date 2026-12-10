// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Scroll handling of the Rerun-style controls. The deltas and the smoothing follow egui, the GUI
// toolkit Rerun's viewer is built on (rerun-io/egui, MIT OR Apache-2.0):
//   crates/egui/src/input_state/wheel_state.rs  (line and page units, which deltas are smoothed)
//   crates/egui/src/input_state/mod.rs          (InputOptions: web line scroll speed, scroll zoom speed)
//   crates/eframe/src/web/events.rs             (install_wheel: pinch gestures arrive as ctrl plus wheel)
// The values are in egui's sign: the negated wheel delta, so scrolling content down is positive.

/** Pixels per notch of a wheel that reports lines (egui's `line_scroll_speed` on the web). */
export const LINE_SCROLL_PX = 8;

/** A pixel delta shorter than this is applied as it arrives; a longer one is spread over several frames. */
export const SMOOTH_DELTA_PX = 8;

/** Zoom per scrolled pixel when scrolling zooms (egui's `scroll_zoom_speed`): a factor of `exp(px / 200)`. */
export const SCROLL_ZOOM_PER_PX = 1 / 200;

/** Zoom per pixel of a pinch gesture, which a browser reports as a ctrl plus wheel event (eframe's `pinch_to_zoom_sensitivity`). */
export const PINCH_ZOOM_PER_PX = 0.01;

/** The share of a distance covered in `seconds` when `fraction` of it is to be covered: egui's `exponential_smooth_factor`. */
export function smoothFactor(fraction: number, seconds: number, dt: number): number {
  return 1 - Math.pow(1 - fraction, dt / seconds);
}

/**
 * Turns wheel events into scroll deltas. A short pixel delta (a trackpad) comes out at once; a long
 * one (a mouse wheel notch) or a line or page delta is released over the next frames by `drain`,
 * reaching 90 % in 0.1 s. Allocates nothing: results are in `x` and `y`.
 */
export class WheelSmoother {
  /** Horizontal part of the last `push` or `drain`, in pixels. */
  x = 0;
  /** Vertical part of the last `push` or `drain`, in pixels. */
  y = 0;
  private ux = 0;
  private uy = 0;

  /** Whether `drain` has more to release. */
  get pending(): boolean {
    return this.ux !== 0 || this.uy !== 0;
  }

  /** Adds a wheel event (`deltaMode` 0 pixels, 1 lines, 2 pages) and sets `x` and `y` to what applies at once. `pageHeight` is the viewport height in pixels. */
  push(deltaX: number, deltaY: number, deltaMode: number, pageHeight: number): void {
    const unit = deltaMode === 1 ? LINE_SCROLL_PX : deltaMode === 2 ? pageHeight : 1;
    const dx = -deltaX * unit;
    const dy = -deltaY * unit;
    if (deltaMode === 0 && Math.hypot(dx, dy) < SMOOTH_DELTA_PX) {
      this.x = dx;
      this.y = dy;
    } else {
      this.ux += dx;
      this.uy += dy;
      this.x = 0;
      this.y = 0;
    }
  }

  /** Releases part of what is pending after `dt` seconds and sets `x` and `y` to it. */
  drain(dt: number): void {
    const t = smoothFactor(0.9, 0.1, dt);
    this.x = this.take("ux", t);
    this.y = this.take("uy", t);
  }

  private take(axis: "ux" | "uy", t: number): number {
    const u = this[axis];
    if (Math.abs(u) < 1) {
      this[axis] = 0;
      return u;
    }
    const applied = t * u;
    this[axis] = u - applied;
    return applied;
  }

  /** Forgets what is pending. */
  reset(): void {
    this.ux = 0;
    this.uy = 0;
    this.x = 0;
    this.y = 0;
  }
}
