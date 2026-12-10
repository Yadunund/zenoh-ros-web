// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Intersection, Object3D, Ray } from "three";
import type { MessageInfo, RosSubscription } from "../ros/index.js";
import type { DisplayContext, FrameInfo } from "./display.js";
import { ObjectDisplay } from "./object-display.js";
import type { BoxQuery, DisplayBoxPick, DisplayPick, PickDetails } from "./pick.js";
import type { Converter } from "./registry.js";
import { MessageStats, now, type DisplayStats } from "./stats.js";
import { LatestDecoder, type TranscodeCounts, type TranscoderSelector } from "./transcoder.js";

interface Stamped {
  header?: { stamp?: { sec: number; nanosec: number }; frame_id?: string };
}

/**
 * A display that subscribes to a topic and runs a converter on its messages. The object the
 * converter creates is placed through TF using the frame and stamp of the latest message.
 *
 * Conflation: a display shows only its latest message unless its converter says it must see every
 * one (`Converter.everyMessage`). Such a display keeps the newest message on arrival and converts
 * it before the next drawn frame, so a topic faster than the frame rate costs one conversion per
 * frame; the messages replaced in between count as `conflated` in `stats()`.
 *
 * Options: `topic`, `frame` (overrides the message's frame), `qos`, `conflate` (false converts every
 * message on arrival; default true), and the converter's own.
 *
 * With a transcoder selector, a topic that carries the converter's type in another form (a
 * compressed transport) is subscribed with the transcoder's type and each message is decoded before
 * the converter sees it, one at a time: a message that arrives during a decode replaces any that
 * waits, so a slow decode drops messages. The handler time of such a message spans its decode.
 */
export class TopicDisplay extends ObjectDisplay {
  private subscription: RosSubscription | null = null;
  private options: Record<string, unknown>;
  /** Messages the converter has been applied to. */
  messages = 0;
  private readonly counters = new MessageStats();
  private selfPlaced = false;
  /** The newest message not converted yet, when the display conflates. */
  private pending: unknown = null;
  private hasPending = false;
  private decoder: LatestDecoder<{ info: MessageInfo | null; started: number }> | null = null;

  /**
   * Creates a display of the registered type name `type` that runs `converter` on each message of `options.topic`;
   * `transcoders` picks a transcoder for a topic that carries the converter's type in another form.
   */
  constructor(
    type: string,
    private readonly converter: Converter,
    options: Record<string, unknown> = {},
    private readonly transcoders: TranscoderSelector | null = null,
  ) {
    super(type);
    this.options = { ...options };
    this.topic = typeof options["topic"] === "string" ? options["topic"] : null;
    this.frameOverride = typeof options["frame"] === "string" ? options["frame"] : null;
  }

  protected override onAttach(context: DisplayContext): void {
    this.setObject(this.converter.create(this.options as never, context));
    if (this.topic) this.subscribe(this.topic);
  }

  /** Subscribes to another topic, or to none for null. */
  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.unsubscribe();
    if (topic && this.context) this.subscribe(topic);
  }

  private unsubscribe(): void {
    this.subscription?.close();
    this.subscription = null;
    this.decoder?.dispose();
    this.decoder = null;
  }

  /** Counts of the messages decoded, dropped and failed by the topic's transcoder; null when the topic has none. */
  get transcodeCounts(): TranscodeCounts | null {
    return this.decoder ? { ...this.decoder.counts } : null;
  }

  /** Merges new options and passes them to the converter's `setOptions`. */
  setOptions(options: Record<string, unknown>): void {
    this.options = { ...this.options, ...options };
    if (this.object) this.converter.setOptions?.(this.object, this.options as never);
    if ("frame" in options) this.setFrame(typeof options["frame"] === "string" ? options["frame"] : null);
    this.context?.requestRender();
  }

  override update(frame: FrameInfo): void {
    const object = this.object;
    const context = this.context;
    if (!object || !context) return;
    const own = this.converter.placesItself?.(object as never) ?? false;
    if (this.selfPlaced && !own) this.placer.invalidate();
    if (own && !this.selfPlaced) {
      object.position.set(0, 0, 0);
      object.quaternion.set(0, 0, 0, 1);
      object.visible = true;
    }
    this.selfPlaced = own;
    if (this.hasPending) this.convertPending();
    this.converter.onFrame?.(object as never, frame, context);
    if (!own) super.update(frame);
  }

  /** Asks the converter to describe an intersection of the raycaster with the display's object. */
  describePick(hit: Intersection): PickDetails | null {
    return this.object ? (this.converter.describePick?.(this.object as never, hit) ?? null) : null;
  }

  /** Asks the converter to test its data against a ray in the fixed frame. */
  pickRay(ray: Ray, threshold: number): DisplayPick | null {
    return this.object && this.converter.pickRay ? this.converter.pickRay(this.object as never, ray, threshold) : null;
  }

  /** Asks the converter to test its data against a screen-space box. */
  pickBox(query: BoxQuery): DisplayBoxPick | null {
    return this.object && this.converter.pickBox ? this.converter.pickBox(this.object as never, query) : null;
  }

  /** Applies a message as if it had arrived on the topic, converting it at once (offline use and tests), and requests a render. */
  feed(message: unknown): void {
    if (this.apply(message)) this.context?.requestRender();
  }

  /** Runs the converter on a message; false when the display is not attached. */
  private apply(message: unknown): boolean {
    const context = this.context;
    const object = this.object;
    if (!context || !object) return false;
    const where = this.converter.frameOf ? this.converter.frameOf(message as never) : headerOf(message as Stamped);
    const info = { frameId: this.frameOverride ?? where?.frameId ?? null, stampS: this.frameOverride ? 0 : (where?.stampS ?? 0) };
    this.converter.update(object as Object3D as never, message as never, context, info);
    if (where) {
      this.contentFrame = where.frameId;
      this.contentStamp = where.stampS;
    }
    this.messages++;
    return true;
  }

  /** Counts of the messages handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  /** Whether messages are kept for the next frame rather than converted on arrival. */
  private conflates(): boolean {
    return this.options["conflate"] !== false && !(this.object !== null && (this.converter.everyMessage?.(this.object as never) ?? false));
  }

  private convertPending(): void {
    const message = this.pending;
    this.pending = null;
    this.hasPending = false;
    const started = now();
    try {
      // Within a frame: the render that follows shows the message, so no further render is requested.
      this.apply(message);
    } catch (e) {
      this.context?.reportError(e, this);
    }
    this.counters.work(now() - started);
  }

  private onMessage(message: unknown, info: MessageInfo | null): void {
    if (this.conflates()) {
      this.counters.receive(info, this.hasPending);
      this.pending = message;
      this.hasPending = true;
      this.context?.requestRender();
      return;
    }
    // A message kept while the display conflated goes first, so a display that starts to need every message misses none.
    if (this.hasPending) this.convertPending();
    this.counters.begin();
    try {
      this.feed(message);
    } catch (e) {
      this.context?.reportError(e, this);
    }
    this.counters.end(info);
  }

  protected override onDispose(): void {
    this.pending = null;
    this.hasPending = false;
    this.unsubscribe();
    if (this.object) this.converter.dispose?.(this.object as never);
  }

  private subscribe(topic: string): void {
    const context = this.context;
    if (!context) return;
    if (!context.node) {
      context.reportError(new Error(`display "${this.type}" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    const qos = (this.options["qos"] as object | undefined) ?? this.converter.qos;
    const transcoder = this.transcoders?.(topic, this.options) ?? null;
    if (transcoder) {
      const decoder = new LatestDecoder<{ info: MessageInfo | null; started: number }>(
        transcoder,
        (decoded, tag) => {
          try {
            this.feed(decoded);
          } catch (e) {
            context.reportError(e, this);
          }
          this.counters.endAt(tag.info, tag.started);
        },
        (e) => context.reportError(e, this),
        (tag) => ({ info: tag.info, started: now() }),
      );
      this.decoder = decoder;
      this.subscription = context.node.createSubscription<unknown>(topic, transcoder.messageType, (message, info) => decoder.push(message, { info, started: now() }), qos ? { qos } : undefined);
      return;
    }
    this.subscription = context.node.createSubscription<unknown>(
      topic,
      this.converter.messageType,
      (message, info) => this.onMessage(message, info),
      qos ? { qos } : undefined,
    );
  }
}

function headerOf(message: Stamped): { frameId: string; stampS: number } | null {
  const h = message.header;
  if (!h || typeof h.frame_id !== "string") return null;
  return { frameId: h.frame_id, stampS: h.stamp ? h.stamp.sec + h.stamp.nanosec * 1e-9 : 0 };
}
