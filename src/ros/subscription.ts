// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A subscription as rmw_zenoh_cpp makes it (rmw_subscription_data.cpp): a Zenoh subscriber on the
// topic's key expression and a subscription liveliness token (MS) declared after it.
//
// Types with buffer fields: rmw_zenoh publishers of such types publish only for subscribers they
// have discovered through tokens, and send a CPU-only subscriber (backends `cpu`) its samples on
// `<key>/_buf_cpu`; a subscriber without that component is assigned a per-subscriber key instead. So
// the token of such a subscription carries `backends:cpu:`, and the subscription listens on both the
// plain key (publishers that are not buffer-aware, or mixed subscribers) and `<key>/_buf_cpu`.
// Transient-local subscriptions use the plain key only and no backends, as rmw_zenoh does.

import type { Sample, Subscription as TransportSubscription } from "../zenoh/index.js";
import { parseAttachment } from "./attachment.js";
import type { DeclaredEntity, RosContext } from "./context.js";
import type { NodeIdentity, TopicIdentity } from "./liveliness.js";
import { ddsTypeName, topicKeyexpr } from "./names.js";
import { Durability, toRmwQos, type QosProfile, type RmwQos } from "./qos.js";
import { subscribeWithHistory, type HistorySample } from "./transient-local.js";

/** Options of `Node.createSubscription`. */
export interface SubscriptionOptions {
  /** The subscription's QoS; default `QoS.default`. */
  qos?: QosProfile;
}

/** What the attachment of a sample says about it. */
export interface MessageInfo {
  /** The publisher's clock when it published, nanoseconds since the epoch (0 without an attachment). */
  sourceTimestampNs: bigint;
  /** The publisher's sequence number for the sample, starting at 1 (0 without an attachment). */
  sequence: bigint;
  /** The publisher's GID (16 bytes; empty without an attachment). */
  publisherGid: Uint8Array;
  /** Our clock (milliseconds since the epoch) when the sample reached the handler. */
  receivedAtMs: number;
  /** The key expression the sample arrived on. */
  keyexpr: string;
}

/** Receives a decoded message and the information the attachment carries. */
export type MessageHandler<T> = (message: T, info: MessageInfo) => void;
/** Receives the payload bytes without decoding, as a view of the received buffer, and the information the attachment carries. */
export type RawHandler = (payload: Uint8Array, info: MessageInfo) => void;

/** A subscription to one topic. It also listens for the history of transient-local publishers when its QoS asks for it. Create it with `Node.createSubscription` or `Node.createRawSubscription`. */
export class RosSubscription {
  /** The fully qualified topic name. */
  readonly topic: string;
  /** The ROS type name. */
  readonly type: string;
  /** The QoS the subscription declared. */
  readonly qos: RmwQos;
  /** The key expressions listened on. */
  readonly keyexprs: string[];
  private readonly declared: DeclaredEntity;
  private readonly stop: () => void;
  private closed = false;
  private readonly unregister: () => void;
  /** Samples handed to the handler. */
  received = 0;

  /** Creates the subscription and declares its liveliness token; use the `Node` methods. */
  constructor(
    private readonly ctx: RosContext,
    node: NodeIdentity,
    nid: string,
    topic: string,
    type: string,
    private readonly handler: (payload: Uint8Array, info: MessageInfo) => void,
    opts: SubscriptionOptions = {},
  ) {
    const dds = ddsTypeName(type);
    this.topic = topic;
    this.type = type;
    this.qos = toRmwQos(opts.qos);
    const transientLocal = this.qos.durability === Durability.TransientLocal;
    const bufferAware = ctx.types.hasBufferFields(type) && !transientLocal;
    const identity: TopicIdentity = { name: topic, type: dds, hash: ctx.types.hash(type), qos: this.qos };
    if (bufferAware) identity.backends = { cpu: "" };
    const key = topicKeyexpr(ctx.domainId, topic, dds, identity.hash);
    this.keyexprs = bufferAware ? [key, `${key}/_buf_cpu`] : [key];
    const onSample = (s: HistorySample): void => this.dispatch(s);
    if (transientLocal) {
      const h = subscribeWithHistory(ctx.transport, this.keyexprs, key, onSample, { depth: this.qos.depth, publishers: () => ctx.transientLocalPublishers(topic), onError: ctx.onError });
      this.stop = () => h.close();
    } else {
      const subs: TransportSubscription[] = this.keyexprs.map((k) =>
        ctx.transport.declareSubscriber(k, (sample: Sample) => {
          if (sample.kind !== "put") return;
          const hs: HistorySample = { keyexpr: sample.keyexpr, payload: sample.payload };
          if (sample.attachment) hs.attachment = sample.attachment;
          this.dispatch(hs);
        }),
      );
      this.stop = () => subs.forEach((s) => s.undeclare());
    }
    this.declared = ctx.declareEntity("MS", node, nid, identity);
    this.unregister = ctx.onClose(() => this.close());
  }

  private dispatch(s: HistorySample): void {
    if (this.closed) return;
    const att = parseAttachment(s.attachment);
    const info: MessageInfo = {
      sourceTimestampNs: att?.timestampNs ?? 0n,
      sequence: att?.sequence ?? 0n,
      publisherGid: att?.gid ?? new Uint8Array(0),
      receivedAtMs: Date.now(),
      keyexpr: s.keyexpr,
    };
    this.received++;
    try {
      this.handler(s.payload, info);
    } catch (e) {
      this.ctx.onError(e instanceof Error ? e : new Error(String(e)));
    }
  }

  /** Stops the subscription and withdraws it from the graph. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unregister();
    this.stop();
    this.declared.release();
  }
}
