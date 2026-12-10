// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Object3D } from "three";
import type { Display, DisplayContext, FrameInfo } from "./display.js";
import { disposeObject } from "./gpu.js";
import { FramePlacer } from "./placement.js";

/**
 * Base class for displays that own one object. It adds the object to the host's parent on attach,
 * places it through TF on every frame, and removes and disposes it on dispose. A subclass sets
 * `object` (before or in `attach`), and `contentFrame` and `contentStamp` when the data says where
 * the content is.
 */
export abstract class ObjectDisplay implements Display {
  /** The host the display is attached to; null before `attach` and after `dispose`. */
  protected context: DisplayContext | null = null;
  /** The object the display owns, placed through TF on every frame. */
  protected object: Object3D | null = null;
  /** Places `object` in the fixed frame. */
  protected readonly placer = new FramePlacer();
  /** Frame set by `setFrame`; overrides the data's frame. */
  protected frameOverride: string | null = null;
  /** The frame the data came in. */
  protected contentFrame: string | null = null;
  /** The stamp of the data in seconds, used to look the transform up. */
  protected contentStamp = 0;
  topic: string | null = null;
  private disposed = false;

  /** Creates a display of the registered type name `type`. */
  constructor(readonly type: string) {}

  get frame(): string | null {
    return this.frameOverride ?? this.contentFrame;
  }

  /** The object the display owns, for the picker. */
  get pickRoot(): Object3D | null {
    return this.object;
  }

  /** Attaches the display to a host: adds `object` to the host's parent and calls `onAttach`. Throws when already attached. */
  attach(context: DisplayContext): void {
    if (this.context) throw new Error(`display "${this.type}" is already attached`);
    this.context = context;
    if (this.object) context.parent.add(this.object);
    this.onAttach(context);
    context.requestRender();
  }

  /** Called once at the end of `attach`. */
  protected onAttach(context: DisplayContext): void {
    void context;
  }

  /** Sets the object the display owns and adds it to the host when attached. */
  protected setObject(object: Object3D): void {
    this.object = object;
    if (this.context) this.context.parent.add(object);
  }

  update(frame: FrameInfo): void {
    const object = this.object;
    const context = this.context;
    if (!object || !context) return;
    this.placer.place(object, frame, context, this.frame, this.frameOverride ? 0 : this.contentStamp);
  }

  setFrame(frame: string | null): void {
    this.frameOverride = frame;
    this.placer.invalidate();
    this.context?.requestRender();
  }

  /** Records the topic; subclasses that subscribe resubscribe. */
  setTopic(topic: string | null): void {
    this.topic = topic;
  }

  /** Removes `object` from the scene and frees its GPU resources. Calling it again does nothing. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose();
    if (this.object) {
      this.object.removeFromParent();
      disposeObject(this.object);
    }
    this.object = null;
    this.context?.requestRender();
    this.context = null;
  }

  /** Called at the start of `dispose`, while the object is still in the scene. */
  protected onDispose(): void {}
}
