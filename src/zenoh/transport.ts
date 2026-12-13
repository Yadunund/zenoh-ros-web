// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Transport interface: what the ros layer needs from a Zenoh session, independent of the wire
// that carries it. The WebSocket implementation is `Session` (session.ts).

import type { Encoding, Timestamp } from "./messages.js";

/**
 * A sample payload is delivered with `byteOffset % 8 === 4`, so that a CDR body, which starts after
 * the four-byte encapsulation header, is 8-byte aligned in memory and 8-byte scalar arrays can be
 * viewed in place.
 */
export const PAYLOAD_ALIGNMENT = 8;
/** Offset, modulo `PAYLOAD_ALIGNMENT`, at which a delivered sample payload starts. */
export const PAYLOAD_ALIGNMENT_OFFSET = 4;

/** Clock readings (milliseconds since the epoch) of one received sample, taken when timing is enabled. */
export interface SampleTiming {
  /** The link message that carried the first byte of the sample. */
  firstFragmentAt: number;
  /** The link message that carried the last byte of the sample. */
  lastFragmentAt: number;
  /** The sample was decoded and ready for delivery. */
  reassembledAt: number;
}

/** A sample delivered to a subscriber: a put or a delete on a key expression. */
export interface Sample {
  /** The key expression the sample was published on. */
  keyexpr: string;
  /** `put` for a value, `del` for a deletion. */
  kind: "put" | "del";
  /** The payload bytes; empty for a delete. */
  payload: Uint8Array;
  /** The attachment the publisher sent with the sample (rmw_zenoh puts its 33-byte attachment here). */
  attachment?: Uint8Array;
  /** The Zenoh timestamp of the sample, when the publisher set one. */
  timestamp?: Timestamp;
  /** The payload encoding, when the publisher set one. */
  encoding?: Encoding;
  /** Clock readings of the receive path; present only when timing is enabled. */
  timing?: SampleTiming;
}

/** One reply collected by `Transport.get`. */
export interface QueryReply {
  /** The key expression of the reply. */
  keyexpr: string;
  /** `put` for a value, `del` for a deletion, `err` for an error reply. */
  kind: "put" | "del" | "err";
  /** The reply payload bytes. */
  payload: Uint8Array;
  /** The attachment the queryable sent with the reply. */
  attachment?: Uint8Array;
  /** The payload encoding, when the queryable set one. */
  encoding?: Encoding;
  /**
   * An `err` reply made by the transport, not by a queryable: a reply that was cut off on the way (a
   * router drops a fragmented reply that its link to us cannot take in time) and never completed, or
   * replies that stopped without the final response (`idleTimeoutMs`).
   */
  truncated?: boolean;
}

/** Options of `IncomingQuery.reply`. */
export interface ReplyOptions {
  /** Attachment sent with the reply. */
  attachment?: Uint8Array;
  /** Key expression of the reply; defaults to the query's. */
  keyexpr?: string;
  /** Payload encoding of the reply. */
  encoding?: Encoding;
}

/** A query received by a queryable. Replies go out as soon as `reply` is called; `finish` ends the query. */
export interface IncomingQuery {
  /** The key expression the query asks for. */
  keyexpr: string;
  /** The query's parameter string; empty when there is none. */
  parameters: string;
  /** The payload the query carries, when it has one. */
  payload?: Uint8Array;
  /** The attachment the query carries, when it has one. */
  attachment?: Uint8Array;
  /** Sends one reply to the querier. */
  reply(payload: Uint8Array, opts?: ReplyOptions): void;
  /** Ends the query; the querier's `get` completes after this. */
  finish(): void;
}

/** Options of `Transport.get`. */
export interface QueryOptions {
  /** Parameter string of the query. */
  parameters?: string;
  /** Payload sent with the query. */
  payload?: Uint8Array;
  /** Encoding of the query payload. */
  encoding?: Encoding;
  /** Attachment sent with the query. */
  attachment?: Uint8Array;
  /** How long the router waits for replies. Default 10 s. */
  timeoutMs?: number;
  /**
   * Ends the query with a truncated reply when, after its first reply, nothing of it arrives for this
   * long: a router that drops the final response otherwise keeps the query open for `timeoutMs`.
   */
  idleTimeoutMs?: number;
  /** Query target: 0 best matching, 1 all, 2 all complete. */
  target?: number;
}

/** Options of a publication. */
export interface PutOptions {
  /** Attachment sent with the sample. */
  attachment?: Uint8Array;
  /** Payload encoding. */
  encoding?: Encoding;
}

/** A liveliness token appearing or disappearing. */
export interface LivelinessEvent {
  /** `alive` when the token appeared, `dropped` when it vanished. */
  kind: "alive" | "dropped";
  /** The key expression of the token. */
  keyexpr: string;
}

/** A live declaration. */
export interface Declaration {
  /** The declaration's id in its session. */
  readonly id: number;
  /** Withdraws the declaration; calling it again does nothing. */
  undeclare(): void;
}

/** A declared subscriber, queryable or liveliness subscription. */
export type Subscription = Declaration;

/** A declared key expression to publish on. */
export interface Publisher extends Declaration {
  /** The key expression the publisher publishes on. */
  readonly keyexpr: string;
  /** Publishes a sample; false when the link is down and the sample was dropped. */
  put(payload: Uint8Array, opts?: PutOptions): boolean;
}

/**
 * - `connecting`: the first link is being established.
 * - `open`: a link is up and every declaration is registered with the router.
 * - `reconnecting`: the link is lost; attempts continue with backoff and declarations are kept.
 * - `closed`: the session ended; nothing is retried.
 */
export type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

/** A change of the connection state. */
export interface ConnectionEvent {
  /** The state that was entered. */
  state: ConnectionState;
  /** Why the state was entered: the link loss, the failed attempt, or the close. */
  reason?: string;
  /** Number of the next reconnect attempt, from 1, while `reconnecting`. */
  attempt?: number;
  /** Delay before that attempt. */
  delayMs?: number;
}

/** What the ros layer needs from a Zenoh session: declarations, publication, queries, liveliness and the connection state. */
export interface Transport {
  /** The current connection state. */
  readonly state: ConnectionState;
  /** Our Zenoh id. */
  readonly zid: Uint8Array;

  /** Registers a listener for state changes; returns a function that removes it. */
  onState(listener: (event: ConnectionEvent) => void): () => void;

  /** Subscribes to a key expression; the handler receives every matching sample. */
  declareSubscriber(keyexpr: string, handler: (sample: Sample) => void): Subscription;
  /** Declares a key expression for repeated publishing. */
  declarePublisher(keyexpr: string): Publisher;
  /** Publishes one sample; false when the link is down and the sample was dropped. */
  put(keyexpr: string, payload: Uint8Array, opts?: PutOptions): boolean;
  /** Declares a queryable; the handler receives each query whose key expression matches. */
  declareQueryable(keyexpr: string, handler: (query: IncomingQuery) => void, opts?: { complete?: boolean }): Subscription;
  /** Sends a query and collects the replies; rejects when the link is down or is lost before the query completes. */
  get(keyexpr: string, opts?: QueryOptions): Promise<QueryReply[]>;

  /** Declares a liveliness token; it is alive until undeclared or the session ends. */
  declareToken(keyexpr: string): Declaration;
  /** The liveliness tokens currently matching a key expression. */
  livelinessGet(keyexpr: string, timeoutMs?: number): Promise<string[]>;
  /**
   * Reports liveliness tokens matching a key expression appearing and disappearing. With `history`
   * the tokens alive now are reported first. After a reconnect the set is resynchronised: tokens
   * that appeared meanwhile are reported alive, tokens that vanished are reported dropped.
   */
  livelinessSubscribe(keyexpr: string, handler: (event: LivelinessEvent) => void, history?: boolean): Subscription;

  /** Ends the session; declarations are withdrawn and nothing is retried. */
  close(): void;
}

/** Opens a transport to a router endpoint. */
export type TransportFactory = (endpoint: string) => Promise<Transport>;
