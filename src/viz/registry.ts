// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Intersection, Object3D, Ray } from "three";
import type { QosProfile } from "../ros/index.js";
import type { Display, DisplayContext, FrameInfo } from "./display.js";
import type { BoxQuery, DisplayBoxPick, DisplayPick, PickDetails } from "./pick.js";
import { TopicDisplay } from "./topic-display.js";
import type { TranscoderSelector } from "./transcoder.js";

/** The frame and stamp a display resolved for a message: the display's frame override when it has one, else the message's own. */
export interface UpdateInfo {
  /** The frame the message is expressed in; null when it names none. */
  frameId: string | null;
  /** The message's time in seconds; 0 under a frame override, where the latest transform is used. */
  stampS: number;
}

/**
 * Maps a decoded message to an update of a three.js object. A converter is the part of a display
 * that knows one message type; `TopicDisplay` supplies the rest (subscription, placement through
 * TF, lifecycle).
 */
export interface Converter<M = never, O extends Object3D = Object3D, Opt = Record<string, unknown>> {
  /** ROS type of the messages, for example `geometry_msgs/msg/PoseStamped`. */
  readonly messageType: string;
  /** The QoS of the subscription; default `QoS.default`. A display's `qos` option overrides it. */
  readonly qos?: QosProfile;
  /** Creates the display's object once, when it is attached. */
  create(options: Opt, context: DisplayContext): O;
  /**
   * Updates `object` in place from a message, reusing its buffers when sizes are unchanged. Runs before
   * the next drawn frame on the newest message, or in the subscription handler on every message when
   * `everyMessage` is true: typed arrays of heavy messages are views of the received buffer and must be
   * copied or uploaded before it returns.
   */
  update(object: O, message: M, context: DisplayContext, info?: UpdateInfo): void;
  /**
   * True while the object keeps its content in the fixed frame itself (a display that accumulates
   * messages, each placed through TF when it arrives); the display then does not place the object.
   */
  placesItself?(object: O): boolean;
  /**
   * True while the converter must see every message, because it accumulates them (a history, a decaying cloud). Otherwise,
   * when messages arrive faster than frames are drawn, the display converts only the newest message at each frame and drops
   * the ones it replaced (`DisplayStats.conflated`). Default false: a converter that keeps state across messages says so here.
   */
  everyMessage?(object: O): boolean;
  /** Called before every rendered frame, for what depends on time or on the fixed frame rather than on a message. */
  onFrame?(object: O, frame: FrameInfo, context: DisplayContext): void;
  /** Describes an intersection of the raycaster with the object or a descendant; null where there is nothing to say. */
  describePick?(object: O, hit: Intersection): PickDetails | null;
  /** Tests the converter's data against a ray in the fixed frame (see `Display.pickRay`). */
  pickRay?(object: O, ray: Ray, threshold: number): DisplayPick | null;
  /** Tests the converter's data against a screen-space box (see `Display.pickBox`). */
  pickBox?(object: O, query: BoxQuery): DisplayBoxPick | null;
  /** The frame and stamp (seconds) the message is expressed in. The default reads `header.frame_id` and `header.stamp`. */
  frameOf?(message: M): {
    /** The frame the message is expressed in. */
    frameId: string;
    /** The message's time in seconds. */
    stampS: number;
  } | null;
  /** Applies new options to the object; options are the ones given to `create`, merged with later ones. */
  setOptions?(object: O, options: Opt): void;
  /** Releases what the converter holds beyond what `disposeObject` frees. */
  dispose?(object: O): void;
}

/** Creates a display from the options given to `addDisplay`. */
export type DisplayFactory = (options: Record<string, unknown>) => Display;

/**
 * The display types a host can create by name. Users register their own displays and converters;
 * nothing is global, so each viewer takes the registry it is given.
 */
export class DisplayRegistry {
  private readonly factories = new Map<string, DisplayFactory>();
  private readonly converterByName = new Map<string, Converter<never, Object3D, never>>();

  /** Registers a display type. Replaces a previous registration of the same name. */
  registerDisplay(type: string, factory: DisplayFactory): this {
    this.factories.set(type, factory);
    return this;
  }

  /**
   * Registers a converter and the display type of the same name that drives it: a `TopicDisplay`
   * whose options are `topic`, `frame` and the converter's own. `transcoders` picks, per topic, a
   * transcoder from another message type that carries the converter's (a compressed transport).
   */
  registerConverter<M, O extends Object3D, Opt = Record<string, unknown>>(name: string, converter: Converter<M, O, Opt>, transcoders: TranscoderSelector | null = null): this {
    this.converterByName.set(name, converter as unknown as Converter<never, Object3D, never>);
    return this.registerDisplay(name, (options) => new TopicDisplay(name, converter as unknown as Converter, options, transcoders));
  }

  /** The converter registered under `name`; undefined for a display registered with `registerDisplay`. */
  converter(name: string): Converter<never, Object3D, never> | undefined {
    return this.converterByName.get(name);
  }

  /** True when a display type of that name is registered. */
  has(type: string): boolean {
    return this.factories.has(type);
  }

  /** The registered display type names. */
  types(): string[] {
    return [...this.factories.keys()];
  }

  /** Removes a registration; true when there was one. */
  unregister(type: string): boolean {
    this.converterByName.delete(type);
    return this.factories.delete(type);
  }

  /** Creates a display of a registered type. Throws, naming the known types, when `type` is not registered. */
  create(type: string, options: Record<string, unknown> = {}): Display {
    const factory = this.factories.get(type);
    if (!factory) throw new Error(`no display type "${type}" is registered; known: ${this.types().join(", ") || "none"}`);
    return factory(options);
  }
}
