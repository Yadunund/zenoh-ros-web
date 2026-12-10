// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A publisher as rmw_zenoh_cpp makes it (rmw_publisher_data.cpp): a publisher liveliness token (MP)
// carrying the QoS, and samples on the topic's key expression with the 33-byte attachment. A
// transient-local publisher also keeps a publication cache and answers history queries
// (transient-local.ts).
//
// Types with buffer fields (`Image`, `PointCloud2`, ...) are published on the plain key expression
// with no backends component in the token: rmw_zenoh publishers announce backends only when they
// can serve accelerated endpoints, and buffer-aware subscribers also subscribe to the plain key as
// the route for publishers that are not buffer-aware.

import type { Publisher as TransportPublisher } from "../zenoh/index.js";
import { encodeAttachment, nowNs } from "./attachment.js";
import type { RosContext, DeclaredEntity } from "./context.js";
import { entityGid, type NodeIdentity, type TopicIdentity } from "./liveliness.js";
import { ddsTypeName, topicKeyexpr } from "./names.js";
import { Durability, toRmwQos, type QosProfile, type RmwQos } from "./qos.js";
import { PublicationCache } from "./transient-local.js";

/** Options of `Node.createPublisher`. */
export interface PublisherOptions {
  /** The publisher's QoS; default `QoS.default`. */
  qos?: QosProfile;
}

/** The sample type `publish` accepts: every field optional, 64-bit integers also as numbers, arrays as plain arrays too. */
export type Publishable<T> = T extends BigInt64Array | BigUint64Array
  ? ArrayLike<bigint | number>
  : T extends Uint8Array | Int8Array | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array
    ? ArrayLike<number>
    : T extends bigint
      ? bigint | number
      : T extends (infer U)[]
        ? Publishable<U>[]
        : T extends object
          ? { [K in keyof T]?: Publishable<T[K]> }
          : T;

/** A publisher on one topic. It sends each sample with rmw_zenoh's attachment and keeps recent samples for late subscribers when its QoS is transient local. Create it with `Node.createPublisher`. */
export class RosPublisher<T> {
  /** The fully qualified topic name. */
  readonly topic: string;
  /** The ROS type name (`pkg/msg/Name`). */
  readonly type: string;
  /** The QoS the publisher declared. */
  readonly qos: RmwQos;
  /** The key expression samples go to. */
  readonly keyexpr: string;
  /** The publisher's GID, as it appears in the attachment of its samples. */
  readonly gid: Uint8Array;
  private readonly declared: DeclaredEntity;
  private readonly pub: TransportPublisher;
  private readonly cache: PublicationCache | undefined;
  private sequence = 1n;
  private closed = false;
  private readonly unregister: () => void;

  /** Creates the publisher and declares its liveliness token; use `Node.createPublisher`. */
  constructor(
    private readonly ctx: RosContext,
    node: NodeIdentity,
    nid: string,
    topic: string,
    type: string,
    opts: PublisherOptions = {},
  ) {
    const dds = ddsTypeName(type);
    this.topic = topic;
    this.type = type;
    this.qos = toRmwQos(opts.qos);
    const identity: TopicIdentity = { name: topic, type: dds, hash: ctx.types.hash(type), qos: this.qos };
    this.keyexpr = topicKeyexpr(ctx.domainId, topic, dds, identity.hash);
    this.pub = ctx.transport.declarePublisher(this.keyexpr);
    this.declared = ctx.declareEntity("MP", node, nid, identity);
    this.gid = entityGid(this.declared.entity);
    if (this.qos.durability === Durability.TransientLocal) {
      this.cache = new PublicationCache(ctx.transport, this.keyexpr, ctx.zid, Number(this.declared.entity.id), this.qos.depth);
    }
    this.unregister = ctx.onClose(() => this.close());
  }

  /** Encodes and publishes a message; false when the link is down and the sample was dropped. */
  publish(message: Publishable<T>): boolean {
    return this.publishRaw(this.ctx.types.encode(this.type, message));
  }

  /** Publishes an already encoded CDR payload (with its 4-byte encapsulation header). */
  publishRaw(cdr: Uint8Array): boolean {
    if (this.closed) throw new Error(`publisher on ${this.topic} is closed`);
    const attachment = encodeAttachment(this.sequence++, nowNs(), this.gid);
    this.cache?.store(cdr, attachment);
    return this.pub.put(cdr, { attachment });
  }

  /** True when a transient-local publisher keeps samples for late subscribers. */
  get transientLocal(): boolean {
    return this.cache !== undefined;
  }

  /** Stops the publisher and withdraws it from the graph. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unregister();
    this.cache?.close();
    this.pub.undeclare();
    this.declared.release();
  }
}
