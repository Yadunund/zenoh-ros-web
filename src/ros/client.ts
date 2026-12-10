// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A service client as rmw_zenoh_cpp makes it (rmw_client_data.cpp): a client liveliness token (SC)
// and a query on the service's key expression (`<domain>/<service>/<type>/<hash>`, the type being
// the service's, without `Request_`), whose payload is the CDR request and whose attachment carries
// the request's sequence number, timestamp and the client's GID. Servers answer with the CDR
// response and an attachment. The query targets all complete queryables, as rmw_zenoh's does.

import type { QueryReply } from "../zenoh/index.js";
import { encodeAttachment, nowNs } from "./attachment.js";
import type { DeclaredEntity, RosContext } from "./context.js";
import { entityGid, type NodeIdentity, type TopicIdentity } from "./liveliness.js";
import { ddsTypeName, topicKeyexpr } from "./names.js";
import { toRmwQos, type QosProfile, type RmwQos } from "./qos.js";
import type { Publishable } from "./publisher.js";

/** Options of `Node.createClient`. */
export interface ClientOptions {
  /** The client's QoS; default `QoS.services`. */
  qos?: QosProfile;
}

/** Options of `ServiceClient.call`. */
export interface CallOptions {
  /** How long to wait for the response, in milliseconds. Default 10 000. */
  timeoutMs?: number;
}

/** No server of the service exists: the graph shows none, or the router completed the query without a reply. */
export class ServiceUnavailableError extends Error {
  /** Records the service and what was found. */
  constructor(
    /** The fully qualified service name. */
    readonly service: string,
    detail: string,
  ) {
    super(`service ${service}: ${detail}`);
    this.name = "ServiceUnavailableError";
  }
}

/** A server exists but no response arrived in time. */
export class ServiceTimeoutError extends Error {
  /** Records the service and the timeout. */
  constructor(
    /** The fully qualified service name. */
    readonly service: string,
    /** The timeout that elapsed, in milliseconds. */
    readonly timeoutMs: number,
    detail: string,
  ) {
    super(`service ${service}: ${detail} (timeout ${timeoutMs} ms)`);
    this.name = "ServiceTimeoutError";
  }
}

/** The server answered with an error reply. */
export class ServiceError extends Error {
  /** Records the service and the server's message. */
  constructor(
    /** The fully qualified service name. */
    readonly service: string,
    message: string,
  ) {
    super(`service ${service}: ${message}`);
    this.name = "ServiceError";
  }
}

const QUERY_TARGET_ALL_COMPLETE = 2;
/** Timers and the router's own timeout differ by a few milliseconds. */
const TIMEOUT_SLACK_MS = 20;
/** The payload of the error reply a zenoh router sends when a routed query times out. */
const ROUTER_TIMEOUT_REPLY = "Timeout";

/** A client of one ROS 2 service, calling it as a Zenoh query. Create it with `Node.createClient`. */
export class ServiceClient<Req, Res> {
  /** The fully qualified service name. */
  readonly service: string;
  /** ROS service type name (`pkg/srv/Name`). */
  readonly type: string;
  /** The QoS the client declared. */
  readonly qos: RmwQos;
  /** The key expression of the service's queries. */
  readonly keyexpr: string;
  /** The client's GID. */
  readonly gid: Uint8Array;
  private readonly declared: DeclaredEntity;
  private readonly requestType: string;
  private readonly responseType: string;
  private sequence = 1n;
  private closed = false;
  private readonly unregister: () => void;

  /** Creates a client and declares its liveliness token; use `Node.createClient`. */
  constructor(
    private readonly ctx: RosContext,
    node: NodeIdentity,
    nid: string,
    service: string,
    type: string,
    opts: ClientOptions = {},
  ) {
    const types = ctx.registry.service(type);
    this.requestType = types.request;
    this.responseType = types.response;
    this.service = service;
    this.type = type;
    this.qos = toRmwQos(opts.qos);
    const dds = ddsTypeName(type);
    const identity: TopicIdentity = { name: service, type: dds, hash: ctx.types.hash(type), qos: this.qos };
    this.keyexpr = topicKeyexpr(ctx.domainId, service, dds, identity.hash);
    this.declared = ctx.declareEntity("SC", node, nid, identity);
    this.gid = entityGid(this.declared.entity);
    this.unregister = ctx.onClose(() => this.close());
  }

  /** True when the graph shows a server of the service. */
  serviceIsReady(): boolean {
    return this.ctx.graph.servers(this.service).length > 0;
  }

  /** Resolves true when a server of the service is alive, false after the timeout. */
  waitForService(timeoutMs = 5000): Promise<boolean> {
    return this.ctx.graph.waitForService(this.service, timeoutMs);
  }

  /**
   * Sends a request and resolves with the decoded response. Rejects with `ServiceUnavailableError`
   * at once when no server exists (none in the graph, or the router completed the query with no
   * reply), with `ServiceTimeoutError` when a server exists but does not answer in time, and with
   * `ServiceError` when a server answers with an error.
   */
  async call(request: Publishable<Req>, opts: CallOptions = {}): Promise<Res> {
    if (this.closed) throw new Error(`client of ${this.service} is closed`);
    const timeoutMs = opts.timeoutMs ?? 10_000;
    const payload = this.ctx.types.encode(this.requestType, request);
    await this.ctx.graph.ready;
    if (this.closed) throw new Error(`client of ${this.service} is closed`);
    if (!this.serviceIsReady()) throw new ServiceUnavailableError(this.service, "no server in the graph");
    const attachment = encodeAttachment(this.sequence++, nowNs(), this.gid);
    const started = Date.now();
    let replies: QueryReply[];
    try {
      replies = await this.ctx.transport.get(this.keyexpr, { payload, attachment, timeoutMs, target: QUERY_TARGET_ALL_COMPLETE });
    } catch (e) {
      throw new ServiceTimeoutError(this.service, timeoutMs, e instanceof Error ? e.message : String(e));
    }
    const ok = replies.find((r) => r.kind === "put");
    if (!ok) {
      const err = replies.find((r) => r.kind === "err");
      if (err) {
        const message = new TextDecoder().decode(err.payload);
        // A router answers a query that its queryables did not finish in time with this error reply.
        if (message === ROUTER_TIMEOUT_REPLY) throw new ServiceTimeoutError(this.service, timeoutMs, "the router timed the query out");
        throw new ServiceError(this.service, message);
      }
      // The router ends a query when every queryable answered or the timeout passed; an end before
      // the timeout with no reply means no queryable matched.
      if (Date.now() - started < timeoutMs - TIMEOUT_SLACK_MS) throw new ServiceUnavailableError(this.service, "the query completed with no reply");
      throw new ServiceTimeoutError(this.service, timeoutMs, "no response");
    }
    return this.ctx.types.decode<Res>(this.responseType, ok.payload);
  }

  /** Withdraws the client from the graph; pending calls reject. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unregister();
    this.declared.release();
  }
}
