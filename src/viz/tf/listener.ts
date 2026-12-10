// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Feeds a TfBuffer from `/tf` and `/tf_static` through a ROS node.

import type { MessageInfo, Node, QosProfile, RosSubscription } from "../../ros/index.js";
import type { TfBuffer } from "./buffer.js";
import type { TfMessageLike } from "./types.js";

/** Options of `TfListener`. */
export interface TfListenerOptions {
  /** Default `/tf`. */
  dynamicTopic?: string;
  /** Default `/tf_static`. */
  staticTopic?: string;
}

/** tf2_ros' dynamic listener profile: reliable, volatile, keep last 100. */
const DYNAMIC_QOS: QosProfile = { reliability: "reliable", durability: "volatile", history: "keep_last", depth: 100 };
/** tf2_ros' static listener profile: reliable, transient local, keep last 100, so a late listener gets the static tree. */
const STATIC_QOS: QosProfile = { reliability: "reliable", durability: "transient_local", history: "keep_last", depth: 100 };

/** What the listener counts about the dynamic transforms it has received (see `DisplayStats` for the meaning of the fields). */
export interface TfListenerStats {
  /** The number of `/tf` messages received. */
  messages: number;
  /** The publisher's sequence number of the first message. */
  firstSequence: number;
  /** The publisher's sequence number of the latest message. */
  lastSequence: number;
  /** The sum over messages of the publish-to-callback delay, in milliseconds. */
  lagSumMs: number;
  /** The largest publish-to-callback delay. */
  lagMaxMs: number;
  /** The latest publish-to-callback delay. */
  lastLagMs: number;
}

/** Feeds a `TfBuffer` from `/tf` and `/tf_static` through a node. Static transforms arrive on a transient-local subscription, so a listener that starts late still gets them. */
export class TfListener {
  private readonly subs: RosSubscription[];
  private readonly counts: TfListenerStats = { messages: 0, firstSequence: -1, lastSequence: -1, lagSumMs: 0, lagMaxMs: 0, lastLagMs: 0 };

  /** Subscribes through `node` and adds every transform received to `buffer`. */
  constructor(
    node: Node,
    /** The buffer the listener feeds. */
    readonly buffer: TfBuffer,
    opts: TfListenerOptions = {},
  ) {
    const dynamic = node.createSubscription<TfMessageLike>(
      opts.dynamicTopic ?? "/tf",
      "tf2_msgs/msg/TFMessage",
      (m, info) => {
        buffer.addMessage(m, false);
        this.count(info);
      },
      { qos: DYNAMIC_QOS },
    );
    const fixed = node.createSubscription<TfMessageLike>(opts.staticTopic ?? "/tf_static", "tf2_msgs/msg/TFMessage", (m) => buffer.addMessage(m, true), { qos: STATIC_QOS });
    this.subs = [dynamic, fixed];
  }

  private count(info: MessageInfo): void {
    const c = this.counts;
    c.messages++;
    const seq = Number(info.sequence);
    if (c.firstSequence < 0) c.firstSequence = seq;
    c.lastSequence = seq;
    if (info.sourceTimestampNs > 0n) {
      const lag = info.receivedAtMs - Number(info.sourceTimestampNs) / 1e6;
      c.lagSumMs += lag;
      c.lastLagMs = lag;
      if (lag > c.lagMaxMs) c.lagMaxMs = lag;
    }
  }

  /** The counts of the messages received on the dynamic topic. */
  stats(): TfListenerStats {
    return { ...this.counts };
  }

  /** Closes both subscriptions. */
  close(): void {
    for (const s of this.subs) s.close();
    this.subs.length = 0;
  }
}
