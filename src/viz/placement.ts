// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Object3D } from "three";
import type { DisplayContext, FrameInfo } from "./display.js";
import { createTransform, LATEST, type Transform } from "./tf/index.js";

/** Sets an object's pose from a transform, without allocating. */
export function applyTransform(object: Object3D, t: Transform): void {
  object.position.set(t.translation.x, t.translation.y, t.translation.z);
  object.quaternion.set(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w);
}

/**
 * Places an object in the fixed frame through TF. `place` is cheap when nothing changed: it
 * recomputes only when the frame, the stamp, the fixed frame or the buffer's version differs from
 * the last call. The lookup is at the data's stamp and falls back to the latest common time when
 * the buffer has no data that recent (a message can arrive before the transforms of its stamp);
 * with no transform at all the object is hidden until one arrives.
 */
export class FramePlacer {
  private readonly transform = createTransform();
  private frame: string | null = null;
  private stamp = Number.NaN;
  private fixed = "";
  private version = -1;
  private dirty = true;
  /** Whether the object currently has a pose in the fixed frame. */
  placed = false;

  /** Forces the next `place` to look up again. */
  invalidate(): void {
    this.dirty = true;
  }

  /** Places `object` for data in `frame` stamped `stampS` (seconds), unless nothing changed since the last call. */
  place(object: Object3D, frameInfo: FrameInfo, ctx: DisplayContext, frame: string | null, stampS: number): void {
    if (!this.dirty && frame === this.frame && stampS === this.stamp && frameInfo.fixedFrame === this.fixed && frameInfo.tfVersion === this.version) return;
    this.dirty = false;
    this.frame = frame;
    this.stamp = stampS;
    this.fixed = frameInfo.fixedFrame;
    this.version = frameInfo.tfVersion;
    if (frame === null || frame === "" || frame === this.fixed) {
      object.position.set(0, 0, 0);
      object.quaternion.set(0, 0, 0, 1);
      this.show(object, true);
      return;
    }
    const tf = this.transform;
    const found = ctx.tf.tryLookup(this.fixed, frame, stampS, tf) || ctx.tf.tryLookup(this.fixed, frame, LATEST, tf);
    if (found) applyTransform(object, tf);
    this.show(object, found);
  }

  private show(object: Object3D, visible: boolean): void {
    this.placed = visible;
    object.visible = visible;
  }
}
