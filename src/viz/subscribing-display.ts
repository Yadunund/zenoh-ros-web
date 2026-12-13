// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { MessageInfo, Node, RosSubscription } from "../ros/index.js";
import type { DisplayContext } from "./display.js";
import { ObjectDisplay } from "./object-display.js";
import type { MessageStats } from "./stats.js";

/** Base class for displays that subscribe themselves: it opens, replaces and closes the subscriptions of their topic. */
export abstract class SubscribingDisplay extends ObjectDisplay {
  /** The open subscriptions. */
  protected readonly subscriptions: RosSubscription[] = [];

  protected override onAttach(context: DisplayContext): void {
    void context;
    this.resubscribe();
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.resubscribe();
  }

  /** Closes the subscriptions and, when attached and given a topic, opens them anew. */
  protected resubscribe(): void {
    this.unsubscribe();
    if (!this.topic || !this.context) return;
    const node = this.context.node;
    if (node) this.subscriptions.push(...this.subscribe(this.topic, node));
    else this.context.reportError(new Error(`display "${this.type}" has topic "${this.topic}" but the host has no ROS node`), this);
  }

  /** Closes the subscriptions. */
  protected unsubscribe(): void {
    for (const s of this.subscriptions.splice(0)) s.close();
  }

  /** Subscribes to the display's topics. */
  protected abstract subscribe(topic: string, node: Node): RosSubscription[];

  /** A message handler that counts each message and reports what `handle` throws. */
  protected receive<T>(counters: MessageStats, handle: (message: T) => void): (message: T, info: MessageInfo) => void {
    return (message, info) => {
      counters.begin();
      try {
        handle(message);
      } catch (e) {
        this.context?.reportError(e, this);
      }
      counters.end(info);
    };
  }

  protected override onDispose(): void {
    this.unsubscribe();
  }
}
