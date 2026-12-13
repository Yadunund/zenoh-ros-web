// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A Zenoh 1.x client-mode session over a WebSocket link to a router: handshake (INIT, OPEN),
// keep-alive and lease supervision, declarations (subscribers, queryables, publishers' key-expression
// ids, liveliness tokens, interests), push reception with key-expression resolution, fragment
// reassembly, queries, and reconnection. When the link is lost the session reconnects with backoff
// and registers every live declaration again.

import { keyExprIncludes, keyExprIntersects } from "./keyexpr.js";
import {
  decodeBatch,
  decodeNetworkMessage,
  DEFAULT_PRIORITY,
  encodeClose,
  encodeDeclare,
  encodeFragment,
  encodeFrame,
  encodeInitSyn,
  encodeInterest,
  encodeKeepAlive,
  encodeOpenSyn,
  encodePush,
  encodeRequest,
  encodeResponse,
  encodeResponseFinal,
  InterestMode,
  InterestOption,
  keyExpr,
  payloadLocation,
  responseRequestId,
  type Declare,
  type DeclareBody,
  type Fragment,
  type InitAck,
  type NetworkMessage,
  type OpenAck,
  type Priority,
  type PushBody,
  type Request,
  type Response,
  type TransportMessage,
  type WireExpr,
} from "./messages.js";
import {
  PAYLOAD_ALIGNMENT,
  PAYLOAD_ALIGNMENT_OFFSET,
  type ConnectionEvent,
  type ConnectionState,
  type Declaration,
  type IncomingQuery,
  type LivelinessEvent,
  type Publisher,
  type PutOptions,
  type QueryOptions,
  type QueryReply,
  type Sample,
  type SampleTiming,
  type Subscription,
  type Transport,
} from "./transport.js";

/** The subset of the browser WebSocket interface the session uses. */
export interface LinkSocket {
  /** `"arraybuffer"` is set before the first message arrives. */
  binaryType: string;
  /** The WebSocket ready state: 1 while the link is open. */
  readonly readyState: number;
  /** Sends one binary link message. */
  send(data: Uint8Array): void;
  /** Closes the link. */
  close(): void;
  /** Called when the link is open. */
  onopen: ((ev: unknown) => void) | null;
  /** Called with each received link message, as an `ArrayBuffer`. */
  onmessage: ((ev: { data: unknown }) => void) | null;
  /** Called when the link has closed. */
  onclose: ((ev: unknown) => void) | null;
  /** Called when the link failed. */
  onerror: ((ev: unknown) => void) | null;
}

/** How the session retries after the link is lost: exponential backoff with jitter. */
export interface ReconnectOptions {
  /** Delay before the first attempt. Default 250 ms. */
  initialDelayMs?: number;
  /** The delay grows by `factor` per failed attempt up to this. Default 5 s. */
  maxDelayMs?: number;
  /** Default 2. */
  factor?: number;
  /** Each delay is reduced by a random share of up to this fraction. Default 0.2. */
  jitter?: number;
  /** Attempts before the session closes. Default unlimited. */
  maxAttempts?: number;
}

/** Options of `Session.open`. */
export interface SessionOptions {
  /** Our lease: the router closes the session when it hears nothing for this long. Default 10 s. */
  leaseMs?: number;
  /** Largest batch we offer. Default 65535, the protocol maximum. */
  batchSize?: number;
  /** Our Zenoh id (1 to 16 bytes). Default: 16 random bytes. */
  zid?: Uint8Array;
  /**
   * Negotiate priority channels. Default true: a router (zenoh 1.0.4 to at least 1.10.2) whose link
   * to a session without them congests once drops every later droppable message on that link
   * (eclipse-zenoh/zenoh#2842).
   */
  qos?: boolean;
  /** Creates the socket; default: the global WebSocket. */
  createSocket?: (url: string) => LinkSocket;
  /** Receives non-fatal problems (undecodable batches, reassembly resets). */
  onWarning?: (message: string) => void;
  /** Timeout for each handshake. Default 5 s. */
  connectTimeoutMs?: number;
  /** Reconnect after the link is lost. Default true; false ends the session at the first loss. */
  reconnect?: boolean | ReconnectOptions;
  /**
   * How a fragmented sample is assembled. `incremental` (default) copies each fragment into the
   * final buffer as it arrives, when the first fragment declares the payload length; `deferred`
   * concatenates the fragments after the last one has arrived.
   */
  reassembly?: "incremental" | "deferred";
  /**
   * A fragmented message that receives no further fragment for this long is discarded, and the query
   * it answers (when it is a reply) ends with a truncated reply. When the link also carried nothing
   * else since that fragment, the link is treated as lost and reconnected. Default 2 s.
   */
  fragmentTimeoutMs?: number;
  /** Attach receive-stage clock readings to samples (`Sample.timing`). Default false. */
  timing?: boolean;
  /** Clock for `timing`, milliseconds since the epoch. Default: the page's monotonic clock on the epoch scale. */
  now?: () => number;
}

/** Counters of a session, for diagnostics and the benchmarks. */
export interface SessionStats {
  /** Link messages received. */
  batchesReceived: number;
  /** Bytes received. */
  bytesReceived: number;
  /** Frames decoded from received link messages. */
  framesReceived: number;
  /** Fragments received. */
  fragmentsReceived: number;
  /** Fragmented messages assembled completely. */
  messagesReassembled: number;
  /** Samples received. */
  pushesReceived: number;
  /** Link messages or fragmented messages that could not be decoded. */
  decodeErrors: number;
  /** Fragmented messages discarded unfinished: no fragment for `fragmentTimeoutMs`, a restart by FIRST, or a DROP marker. */
  reassembliesAbandoned: number;
  /** Link messages sent. */
  batchesSent: number;
  /** Bytes sent. */
  bytesSent: number;
  /** Payloads copied into an aligned buffer because their position in the link message was not aligned. */
  payloadsRealigned: number;
  /** Samples dropped because the link was down. */
  putsDropped: number;
  /** Links established after the first. */
  reconnects: number;
}

interface SubscriberEntry {
  id: number;
  keyexpr: string;
  handler: (sample: Sample) => void;
}

interface QueryableEntry {
  keyexpr: string;
  complete: boolean;
  handler: (query: IncomingQuery) => void;
}

interface PublisherEntry {
  id: number;
  keyexpr: string;
}

interface InterestEntry {
  id: number;
  keyexpr: string;
  onToken: (key: string, alive: boolean, current: boolean) => void;
  onFinal?: () => void;
  /** A liveliness subscription (stays registered); otherwise a one-shot query. */
  future: boolean;
  /** Tokens of a subscription reported alive and not yet reported dropped. */
  known: Set<string>;
  /** Present while the interest is being answered again after a reconnect. */
  resync?: Set<string>;
  /** Rejects a one-shot query when the link is lost. */
  abort?: (reason: Error) => void;
}

const IDLE_CHECKS = 5;

interface RequestEntry {
  replies: QueryReply[];
  resolve: (r: QueryReply[]) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Checks for silence (`idleTimeoutMs`), and its checks in a row that found nothing new. */
  idleTimer: ReturnType<typeof setInterval> | undefined;
  quietChecks: number;
}

interface Reassembly {
  /** Fragments not yet copied into `target`; every fragment when there is no target. */
  parts: Uint8Array[];
  size: number;
  firstAt: number;
  /** When the latest fragment arrived, on the `Date.now` clock. */
  lastAt: number;
  /** The query a reply answers; undefined for any other message. */
  requestId: number | undefined;
  /** Where the payload starts inside the whole message, when the first fragment shows it. */
  payloadAt: number | undefined;
  /** The final buffer, allocated at the first fragment when the message's size is known from it. */
  target?: Uint8Array;
  /** Bytes copied into `target`. */
  filled: number;
}

interface Handshake {
  resolve: () => void;
  reject: (e: Error) => void;
  stage: "init" | "open";
  timer: ReturnType<typeof setTimeout>;
}

const MAX_REASSEMBLED = 64 * 1024 * 1024;
const DEFAULT_LEASE_MS = 10_000;
const DEFAULT_FRAGMENT_TIMEOUT_MS = 2000;
const WS_OPEN = 1;
/** Sequence numbers at the default 32-bit resolution occupy at most four encoded bytes: 28 bits. */
const SN_MASK = 0x0fff_ffff;
/** Largest frame header: 1 byte header, 5 bytes of sequence number, 2 bytes of QoS extension. */
const FRAME_OVERHEAD = 8;
/** Largest fragment header: 1 byte header, 5 bytes of sequence number, 1 byte FIRST extension, 2 bytes of QoS extension. */
const FRAGMENT_OVERHEAD = 9;

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function epochNow(): number {
  return performance.timeOrigin + performance.now();
}

/** Returns the payload placed at `byteOffset % 8 === 4`, copying it only when it is not already. */
export function alignedPayload(p: Uint8Array, onCopy?: () => void): Uint8Array {
  if (p.byteLength === 0 || p.byteOffset % PAYLOAD_ALIGNMENT === PAYLOAD_ALIGNMENT_OFFSET) return p;
  const out = new Uint8Array(new ArrayBuffer(p.byteLength + PAYLOAD_ALIGNMENT_OFFSET), PAYLOAD_ALIGNMENT_OFFSET, p.byteLength);
  out.set(p);
  onCopy?.();
  return out;
}

/** A Zenoh 1.x client-mode session over a WebSocket link to a router. It implements `Transport` and reconnects, keeping its declarations, after the link is lost. */
export class Session implements Transport {
  /** Counters of the session. */
  readonly stats: SessionStats = {
    batchesReceived: 0,
    bytesReceived: 0,
    framesReceived: 0,
    fragmentsReceived: 0,
    messagesReassembled: 0,
    pushesReceived: 0,
    decodeErrors: 0,
    reassembliesAbandoned: 0,
    batchesSent: 0,
    bytesSent: 0,
    payloadsRealigned: 0,
    putsDropped: 0,
    reconnects: 0,
  };
  readonly zid: Uint8Array;
  /** Negotiated values of the current link, valid while the session is open. */
  peer: {
    /** The router's Zenoh id. */
    zid: Uint8Array;
    /** The router's lease: it expects to hear from us within this many milliseconds. */
    leaseMs: number;
    /** Largest batch the link carries, in bytes. */
    batchSize: number;
    /** The protocol patch level the router speaks. */
    patch: number;
    /** Whether priority channels were negotiated. */
    qos: boolean;
  } | null = null;

  private readonly url: string;
  private readonly opts: SessionOptions;
  private readonly reconnectOpts: Required<ReconnectOptions> | null;
  private readonly clock: () => number;
  private ws: LinkSocket | undefined;
  /** Identifies the current link; events from an earlier link are ignored. */
  private generation = 0;
  private status: ConnectionState = "connecting";
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private txSn = 0;
  private lastRx = 0;
  private rxAt = 0;
  private keepAliveTimer: ReturnType<typeof setInterval> | undefined;
  private leaseTimer: ReturnType<typeof setInterval> | undefined;
  private staleTimer: ReturnType<typeof setInterval> | undefined;
  private nextId = 1;
  private nextExprId = 1;
  private nextRequestId = 1;
  private readonly subscribers = new Map<number, SubscriberEntry>();
  private readonly queryables = new Map<number, QueryableEntry>();
  private readonly publishers = new Map<number, PublisherEntry>();
  private readonly matchCache = new Map<string, SubscriberEntry[]>();
  private readonly tokens = new Map<number, string>();
  private readonly interests = new Map<number, InterestEntry>();
  private readonly requests = new Map<number, RequestEntry>();
  private readonly remoteExprs = new Map<number, string>();
  private readonly reassembly = new Map<number, Reassembly>();
  private readonly tokenKeysById = new Map<number, string>();
  private readonly stateListeners = new Set<(event: ConnectionEvent) => void>();
  private readonly closeListeners: ((reason: string) => void)[] = [];
  private handshake: Handshake | undefined;

  private constructor(url: string, opts: SessionOptions) {
    this.url = url;
    this.opts = opts;
    this.zid = opts.zid ?? randomBytes(16);
    this.clock = opts.now ?? epochNow;
    const r = opts.reconnect ?? true;
    const o = typeof r === "object" ? r : {};
    this.reconnectOpts =
      r === false
        ? null
        : {
            initialDelayMs: o.initialDelayMs ?? 250,
            maxDelayMs: o.maxDelayMs ?? 5000,
            factor: o.factor ?? 2,
            jitter: o.jitter ?? 0.2,
            maxAttempts: o.maxAttempts ?? Number.POSITIVE_INFINITY,
          };
  }

  /** Connects, performs the handshake and returns the open session. The first connection is not retried. */
  static async open(url: string, opts: SessionOptions = {}): Promise<Session> {
    const s = new Session(url, opts);
    try {
      await s.connectLink();
    } catch (e) {
      s.end(e instanceof Error ? e.message : String(e));
      throw e;
    }
    s.status = "open";
    s.emit({ state: "open" });
    return s;
  }

  /** The connection state. */
  get state(): ConnectionState {
    return this.status;
  }

  /** True while the state is `open`. */
  get isOpen(): boolean {
    return this.status === "open";
  }

  onState(listener: (event: ConnectionEvent) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  /** Registers a callback for the session ending for good; it receives the reason. */
  onClose(listener: (reason: string) => void): void {
    this.closeListeners.push(listener);
  }

  private emit(event: ConnectionEvent): void {
    for (const l of [...this.stateListeners]) l(event);
  }

  private warn(msg: string): void {
    this.opts.onWarning?.(msg);
  }

  // Link establishment.

  private connectLink(): Promise<void> {
    const gen = ++this.generation;
    return new Promise<void>((resolve, reject) => {
      let ws: LinkSocket;
      try {
        const create = this.opts.createSocket ?? ((u: string): LinkSocket => new WebSocket(u) as unknown as LinkSocket);
        ws = create(this.url);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      const timer = setTimeout(() => this.failHandshake(gen, new Error("handshake timed out")), this.opts.connectTimeoutMs ?? 5000);
      this.handshake = { resolve, reject, stage: "init", timer };
      ws.onopen = () => {
        if (gen === this.generation) this.sendBatch(encodeInitSyn({ zid: this.zid, qos: this.opts.qos !== false, patch: true }));
      };
      ws.onmessage = (ev) => {
        if (gen === this.generation) this.onData(ev.data);
      };
      ws.onerror = () => this.failHandshake(gen, new Error("WebSocket error"));
      ws.onclose = () => {
        if (gen !== this.generation) return;
        if (this.handshake) this.failHandshake(gen, new Error("WebSocket closed during handshake"));
        else this.linkLost("link closed");
      };
    });
  }

  private failHandshake(gen: number, e: Error): void {
    const h = this.handshake;
    if (gen !== this.generation || !h) return;
    this.handshake = undefined;
    clearTimeout(h.timer);
    this.dropLink(e.message);
    h.reject(e);
  }

  /** Discards the current link and everything tied to it; the session's declarations are kept. */
  private dropLink(reason: string): void {
    this.generation++;
    clearInterval(this.keepAliveTimer);
    clearInterval(this.leaseTimer);
    this.stopStaleTimer();
    const ws = this.ws;
    this.ws = undefined;
    this.peer = null;
    this.reassembly.clear();
    this.remoteExprs.clear();
    this.tokenKeysById.clear();
    for (const [id, req] of [...this.requests]) {
      this.requests.delete(id);
      if (req.timer) clearTimeout(req.timer);
      clearInterval(req.idleTimer);
      req.reject(new Error(`query interrupted: ${reason}`));
    }
    for (const [id, i] of [...this.interests]) {
      if (i.future) continue;
      this.interests.delete(id);
      i.abort?.(new Error(`liveliness query interrupted: ${reason}`));
    }
    try {
      ws?.close();
    } catch {
      // already closed
    }
  }

  private linkLost(reason: string): void {
    if (this.status !== "open") return;
    this.dropLink(reason);
    this.scheduleReconnect(reason);
  }

  private scheduleReconnect(reason: string): void {
    const r = this.reconnectOpts;
    if (!r || this.attempt >= r.maxAttempts) {
      this.end(reason);
      return;
    }
    const delayMs = Math.round(Math.min(r.maxDelayMs, r.initialDelayMs * r.factor ** this.attempt) * (1 - r.jitter * Math.random()));
    this.attempt++;
    this.status = "reconnecting";
    this.emit({ state: "reconnecting", reason, attempt: this.attempt, delayMs });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.reconnect();
    }, delayMs);
  }

  private async reconnect(): Promise<void> {
    try {
      await this.connectLink();
    } catch (e) {
      if (this.status === "reconnecting") this.scheduleReconnect(e instanceof Error ? e.message : String(e));
      return;
    }
    this.attempt = 0;
    this.stats.reconnects++;
    this.status = "open";
    this.resendDeclarations();
    this.emit({ state: "open" });
  }

  /** Registers every live declaration with the router of a new link. */
  private resendDeclarations(): void {
    for (const p of this.publishers.values()) this.declare({ kind: "keyexpr", id: p.id, wireExpr: keyExpr(p.keyexpr) });
    for (const s of this.subscribers.values()) this.declare({ kind: "subscriber", id: s.id, wireExpr: keyExpr(s.keyexpr) });
    for (const [id, q] of this.queryables) this.declare({ kind: "queryable", id, wireExpr: keyExpr(q.keyexpr), complete: q.complete, distance: 0 });
    for (const [id, key] of this.tokens) this.declare({ kind: "token", id, wireExpr: keyExpr(key) });
    for (const i of this.interests.values()) {
      i.resync = new Set();
      this.sendNetwork(encodeInterest({ id: i.id, mode: InterestMode.CurrentFuture, options: InterestOption.Tokens, wireExpr: keyExpr(i.keyexpr) }));
    }
  }

  /** Ends the session for good. */
  private end(reason: string): void {
    if (this.status === "closed") return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.status = "closed";
    const h = this.handshake;
    this.handshake = undefined;
    if (h) clearTimeout(h.timer);
    this.dropLink(reason);
    h?.reject(new Error(reason));
    this.emit({ state: "closed", reason });
    for (const l of this.closeListeners) l(reason);
  }

  // Receiving.

  private onData(data: unknown): void {
    let bytes: Uint8Array;
    if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else return;
    this.lastRx = Date.now();
    if (this.opts.timing) this.rxAt = this.clock();
    this.stats.batchesReceived++;
    this.stats.bytesReceived += bytes.byteLength;
    let messages: TransportMessage[];
    try {
      messages = decodeBatch(bytes);
    } catch (e) {
      this.stats.decodeErrors++;
      this.warn(`undecodable batch of ${bytes.byteLength} bytes: ${String(e)}`);
      return;
    }
    const gen = this.generation;
    for (const m of messages) {
      if (gen !== this.generation) return;
      this.onTransport(m);
    }
  }

  private onTransport(m: TransportMessage): void {
    switch (m.kind) {
      case "init-ack":
        this.onInitAck(m);
        break;
      case "open-ack":
        this.onOpenAck(m);
        break;
      case "keep-alive":
      case "transport-oam":
      case "join":
        break;
      case "close": {
        const reason = `router closed the session (reason ${m.reason})`;
        if (this.handshake) this.failHandshake(this.generation, new Error(reason));
        else this.linkLost(reason);
        break;
      }
      case "frame":
        this.stats.framesReceived++;
        for (const n of m.messages) this.onNetwork(n, this.opts.timing ? this.rxAt : undefined);
        break;
      case "fragment":
        this.onFragment(m);
        break;
    }
  }

  private onInitAck(m: InitAck): void {
    const h = this.handshake;
    if (!h || h.stage !== "init") return;
    h.stage = "open";
    const batchSize = Math.min(m.batchSize, this.opts.batchSize ?? 0xffff);
    this.peer = { zid: m.zid, leaseMs: 0, batchSize, patch: m.patch, qos: m.qos };
    this.txSn = Math.floor(Math.random() * (SN_MASK + 1));
    this.sendBatch(encodeOpenSyn({ leaseMs: this.opts.leaseMs ?? DEFAULT_LEASE_MS, initialSn: this.txSn, cookie: m.cookie }));
  }

  private onOpenAck(m: OpenAck): void {
    const h = this.handshake;
    if (!h || h.stage !== "open" || !this.peer) return;
    this.handshake = undefined;
    clearTimeout(h.timer);
    this.peer.leaseMs = m.leaseMs;
    this.lastRx = Date.now();
    const gen = this.generation;
    const lease = this.opts.leaseMs ?? DEFAULT_LEASE_MS;
    // The router drops us after our lease of silence, so something goes out four times per lease; we
    // drop the router after its lease of silence.
    this.keepAliveTimer = setInterval(() => {
      if (gen === this.generation) this.sendBatch(encodeKeepAlive());
    }, Math.max(100, lease / 4));
    this.leaseTimer = setInterval(
      () => {
        if (gen === this.generation && Date.now() - this.lastRx > m.leaseMs) this.linkLost("router lease expired");
      },
      Math.max(100, m.leaseMs / 4),
    );
    h.resolve();
  }

  // Fragment reassembly. A fragmented message is one serialized network message split across
  // consecutive fragments of one channel (priority and reliability); the last has `more` clear. The
  // whole message is assembled at an offset that puts its payload at the aligned position, so the
  // payload is delivered without a further copy. The first fragment shows where the payload starts
  // and how long it is; the message ends with the payload, so its size is known and the final buffer
  // is filled as fragments arrive.
  //
  // A reply (a Response) is assembled after its last fragment instead. A router sends a reply with
  // congestion control "drop" and discards the rest of it when its link takes the whole message
  // longer than `max_wait_before_drop_fragments` (50 ms by default), without telling the receiver.
  // Allocating the final buffer at the first fragment is a pause of several milliseconds for a large
  // sample, taken inside that window, and copying each fragment adds to the time between reads of
  // the socket. A reply therefore costs nothing per fragment but keeping its view.

  private onFragment(f: Fragment): void {
    this.stats.fragmentsReceived++;
    const channel = f.priority * 2 + (f.reliable ? 1 : 0);
    if (f.drop) {
      this.abandon(channel, "the sender dropped it");
      return;
    }
    let acc = this.reassembly.get(channel);
    if (f.first || !acc) {
      if (acc) this.abandon(channel, "a new message started on its channel");
      acc = this.startReassembly(f.payload);
      this.reassembly.set(channel, acc);
      this.startStaleTimer();
    }
    acc.lastAt = Date.now();
    const answered = acc.requestId === undefined ? undefined : this.requests.get(acc.requestId);
    if (answered) answered.quietChecks = 0;
    acc.size += f.payload.byteLength;
    if (acc.size > MAX_REASSEMBLED) {
      this.reassembly.delete(channel);
      this.warn(`dropped a reassembly beyond ${MAX_REASSEMBLED} bytes`);
      return;
    }
    if (acc.target && acc.size <= acc.target.byteLength) {
      acc.target.set(f.payload, acc.filled);
      acc.filled += f.payload.byteLength;
    } else {
      // Without a target, or when the message is longer than its first fragment announced.
      if (acc.target) acc.parts.push(acc.target.subarray(0, acc.filled));
      acc.target = undefined;
      acc.parts.push(f.payload);
    }
    if (f.more) return;
    this.reassembly.delete(channel);
    if (acc.target && acc.filled !== acc.target.byteLength) {
      this.stats.decodeErrors++;
      this.warn(`a fragmented message ended after ${acc.filled} of the ${acc.target.byteLength} bytes its first fragment announced`);
      return;
    }
    const whole = acc.target ?? this.concatenate(acc);
    this.stats.messagesReassembled++;
    let msg: NetworkMessage;
    try {
      msg = decodeNetworkMessage(whole);
    } catch (e) {
      this.stats.decodeErrors++;
      this.warn(`undecodable reassembled message of ${whole.byteLength} bytes: ${String(e)}`);
      return;
    }
    this.onNetwork(msg, this.opts.timing ? acc.firstAt : undefined);
  }

  private startReassembly(first: Uint8Array): Reassembly {
    const requestId = responseRequestId(first);
    const loc = payloadLocation(first);
    const acc: Reassembly = { parts: [], size: 0, firstAt: this.rxAt, lastAt: Date.now(), requestId, payloadAt: loc?.offset, filled: 0 };
    const total = loc ? loc.offset + loc.length : 0;
    if (loc && requestId === undefined && this.opts.reassembly !== "deferred" && total >= first.byteLength && total <= MAX_REASSEMBLED) {
      acc.target = this.alignedBuffer(total, loc.offset);
    }
    return acc;
  }

  /**
   * Discards an unfinished message. A reply ends its query with a truncated reply, because the rest
   * of it will not come and the query's final response may not either.
   */
  private abandon(channel: number, why: string): void {
    const acc = this.reassembly.get(channel);
    if (!acc) return;
    this.reassembly.delete(channel);
    this.stats.reassembliesAbandoned++;
    const have = acc.target ? acc.filled : acc.size;
    if (acc.requestId === undefined) {
      this.warn(`discarded an unfinished fragmented message of ${have} bytes: ${why}`);
      return;
    }
    this.warn(`discarded an unfinished reply of ${have} bytes to query ${acc.requestId}: ${why}`);
    const req = this.requests.get(acc.requestId);
    if (!req) return;
    const reason = `reply cut off after ${have} bytes: ${why}`;
    req.replies.push({ keyexpr: "", kind: "err", payload: new TextEncoder().encode(reason), truncated: true });
    this.finishRequest(acc.requestId, req);
  }

  private startStaleTimer(): void {
    if (this.staleTimer) return;
    const timeout = this.opts.fragmentTimeoutMs ?? DEFAULT_FRAGMENT_TIMEOUT_MS;
    this.staleTimer = setInterval(() => {
      const now = Date.now();
      let silent = false;
      for (const [channel, acc] of [...this.reassembly]) {
        if (now - acc.lastAt >= timeout) {
          if (this.lastRx <= acc.lastAt) silent = true;
          this.abandon(channel, `no fragment for ${timeout} ms`);
        }
      }
      // A router that sent part of a message and then nothing else on the link, not even a keep-alive,
      // has stopped transmitting on it; a new link starts it afresh.
      if (silent) {
        this.linkLost(`the router stopped sending in the middle of a message (nothing received for ${timeout} ms)`);
        return;
      }
      if (this.reassembly.size === 0) this.stopStaleTimer();
    }, Math.max(10, Math.min(500, timeout / 4)));
  }

  private stopStaleTimer(): void {
    clearInterval(this.staleTimer);
    this.staleTimer = undefined;
  }

  /** A buffer of `size` bytes whose byte at `payloadAt` sits at the aligned position in memory. */
  private alignedBuffer(size: number, payloadAt: number | undefined): Uint8Array {
    const lead = payloadAt === undefined ? 0 : (((PAYLOAD_ALIGNMENT_OFFSET - payloadAt) % PAYLOAD_ALIGNMENT) + PAYLOAD_ALIGNMENT) % PAYLOAD_ALIGNMENT;
    return new Uint8Array(new ArrayBuffer(lead + size), lead, size);
  }

  private concatenate(acc: Reassembly): Uint8Array {
    const whole = this.alignedBuffer(acc.size, acc.payloadAt);
    let at = 0;
    for (const p of acc.parts) {
      whole.set(p, at);
      at += p.byteLength;
    }
    return whole;
  }

  // Network messages.

  private resolve(we: WireExpr): string {
    if (we.scope === 0) return we.suffix;
    // The sender's mapping holds the ids the router declared; the receiver's holds the ones declared here.
    const base = we.senderMapping ? this.remoteExprs.get(we.scope) : this.publishers.get(we.scope)?.keyexpr;
    if (base === undefined) throw new Error(`unknown key expression id ${we.scope}`);
    return base + we.suffix;
  }

  /** `firstAt` is the clock reading of the link message that carried the first byte, when timing is on. */
  private onNetwork(m: NetworkMessage, firstAt: number | undefined): void {
    try {
      switch (m.kind) {
        case "push":
          this.onPush(m.wireExpr, m.body, firstAt);
          break;
        case "declare":
          this.onDeclare(m);
          break;
        case "response":
          this.onResponse(m);
          break;
        case "response-final": {
          const req = this.requests.get(m.requestId);
          if (req) this.finishRequest(m.requestId, req);
          break;
        }
        case "request":
          this.onRequest(m);
          break;
        case "interest":
        case "oam":
          break;
      }
    } catch (e) {
      this.warn(`dropped a ${m.kind}: ${String(e)}`);
    }
  }

  private aligned(p: Uint8Array): Uint8Array {
    return alignedPayload(p, () => this.stats.payloadsRealigned++);
  }

  private onRequest(m: Request): void {
    const key = this.resolve(m.wireExpr);
    const matches = [...this.queryables.values()].filter((q) => keyExprIntersects(q.keyexpr, key));
    const gen = this.generation;
    if (matches.length === 0) {
      this.sendNetwork(encodeResponseFinal(m.id));
      return;
    }
    // The router gets one final response when every matching queryable has finished.
    let pending = matches.length;
    for (const entry of matches) {
      let finished = false;
      const query: IncomingQuery = {
        keyexpr: key,
        parameters: m.query.parameters,
        reply: (payload, opts = {}) => {
          if (gen !== this.generation || finished) return;
          const body: PushBody = { kind: "put", payload };
          if (opts.attachment) body.attachment = opts.attachment;
          if (opts.encoding) body.encoding = opts.encoding;
          this.sendNetwork(encodeResponse({ requestId: m.id, wireExpr: keyExpr(opts.keyexpr ?? key), body }));
        },
        finish: () => {
          if (gen !== this.generation || finished) return;
          finished = true;
          if (--pending === 0) this.sendNetwork(encodeResponseFinal(m.id));
        },
      };
      if (m.query.body) query.payload = this.aligned(m.query.body.payload);
      if (m.query.attachment) query.attachment = m.query.attachment;
      entry.handler(query);
    }
  }

  private matching(key: string): SubscriberEntry[] {
    let hit = this.matchCache.get(key);
    if (!hit) {
      hit = [];
      for (const s of this.subscribers.values()) if (keyExprIncludes(s.keyexpr, key)) hit.push(s);
      if (this.matchCache.size > 4096) this.matchCache.clear();
      this.matchCache.set(key, hit);
    }
    return hit;
  }

  private onPush(we: WireExpr, body: PushBody, firstAt: number | undefined): void {
    this.stats.pushesReceived++;
    const key = this.resolve(we);
    const subs = this.matching(key);
    if (subs.length === 0) return;
    const sample: Sample =
      body.kind === "put"
        ? { keyexpr: key, kind: "put", payload: this.aligned(body.payload) }
        : { keyexpr: key, kind: "del", payload: new Uint8Array(0) };
    if (body.attachment) sample.attachment = body.attachment;
    if (body.timestamp) sample.timestamp = body.timestamp;
    if (body.kind === "put" && body.encoding) sample.encoding = body.encoding;
    if (firstAt !== undefined) {
      const timing: SampleTiming = { firstFragmentAt: firstAt, lastFragmentAt: this.rxAt, reassembledAt: this.clock() };
      sample.timing = timing;
    }
    for (const s of subs) s.handler(sample);
  }

  private onDeclare(d: Declare): void {
    const b = d.body;
    switch (b.kind) {
      case "keyexpr":
        this.remoteExprs.set(b.id, this.resolveDeclared(b.wireExpr));
        break;
      case "undeclare-keyexpr":
        this.remoteExprs.delete(b.id);
        break;
      case "token": {
        const key = this.resolveDeclared(b.wireExpr);
        this.tokenKeysById.set(b.id, key);
        this.notifyToken(d.interestId, key, true);
        break;
      }
      case "undeclare-token": {
        const key = this.tokenKeysById.get(b.id) ?? (b.wireExpr ? this.resolveDeclared(b.wireExpr) : undefined);
        this.tokenKeysById.delete(b.id);
        if (key !== undefined) this.notifyToken(undefined, key, false);
        break;
      }
      case "final":
        if (d.interestId !== undefined) this.finishInterest(d.interestId);
        break;
      default:
        break;
    }
  }

  private finishInterest(id: number): void {
    const i = this.interests.get(id);
    if (!i) return;
    if (i.resync) {
      const seen = i.resync;
      i.resync = undefined;
      for (const key of [...i.known]) {
        if (seen.has(key)) continue;
        i.known.delete(key);
        i.onToken(key, false, false);
      }
    }
    i.onFinal?.();
    if (!i.future) this.interests.delete(id);
  }

  private resolveDeclared(we: WireExpr): string {
    // Declarations from the router refer to ids declared by the router.
    if (we.scope === 0) return we.suffix;
    const base = this.remoteExprs.get(we.scope);
    if (base === undefined) throw new Error(`unknown key expression id ${we.scope}`);
    return base + we.suffix;
  }

  private notifyToken(interestId: number | undefined, key: string, alive: boolean): void {
    if (interestId !== undefined) {
      const i = this.interests.get(interestId);
      if (!i) return;
      i.resync?.add(key);
      if (i.future) {
        if (i.known.has(key)) return;
        i.known.add(key);
      }
      i.onToken(key, alive, true);
      return;
    }
    for (const i of this.interests.values()) {
      if (!i.future || !keyExprIncludes(i.keyexpr, key)) continue;
      if (alive) {
        if (i.known.has(key)) continue;
        i.known.add(key);
      } else if (!i.known.delete(key)) continue;
      i.onToken(key, alive, false);
    }
  }

  private onResponse(m: Response): void {
    const req = this.requests.get(m.requestId);
    if (!req) return;
    req.quietChecks = 0;
    const key = this.resolve(m.wireExpr);
    if (m.body.kind === "err") {
      const r: QueryReply = { keyexpr: key, kind: "err", payload: this.aligned(m.body.payload) };
      if (m.body.encoding) r.encoding = m.body.encoding;
      req.replies.push(r);
      return;
    }
    const body = m.body.body;
    const r: QueryReply = { keyexpr: key, kind: body.kind, payload: body.kind === "put" ? this.aligned(body.payload) : new Uint8Array(0) };
    if (body.attachment) r.attachment = body.attachment;
    if (body.kind === "put" && body.encoding) r.encoding = body.encoding;
    req.replies.push(r);
  }

  private finishRequest(id: number, req: RequestEntry): void {
    this.requests.delete(id);
    if (req.timer) clearTimeout(req.timer);
    clearInterval(req.idleTimer);
    req.resolve(req.replies);
  }

  // Sending.

  private sendBatch(bytes: Uint8Array): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) return;
    this.stats.batchesSent++;
    this.stats.bytesSent += bytes.byteLength;
    ws.send(bytes);
  }

  /** Sends one network message reliably, fragmenting it when it does not fit a batch. False when the link is down. */
  private sendNetwork(message: Uint8Array, priority: Priority = DEFAULT_PRIORITY): boolean {
    if (this.status !== "open") return false;
    const batch = this.peer?.batchSize ?? 0xffff;
    if (message.byteLength + FRAME_OVERHEAD <= batch) {
      this.sendBatch(encodeFrame(true, this.txSn, [message], this.peer?.qos ? priority : undefined));
      this.txSn = (this.txSn + 1) & SN_MASK;
      return true;
    }
    const chunk = batch - FRAGMENT_OVERHEAD;
    const withFirst = (this.peer?.patch ?? 0) >= 1;
    for (let at = 0; at < message.byteLength; at += chunk) {
      const end = Math.min(message.byteLength, at + chunk);
      this.sendBatch(
        encodeFragment({ reliable: true, more: end < message.byteLength, sn: this.txSn, first: withFirst && at === 0, priority: this.peer?.qos ? priority : undefined, payload: message.subarray(at, end) }),
      );
      this.txSn = (this.txSn + 1) & SN_MASK;
    }
    return true;
  }

  private declare(body: DeclareBody): void {
    this.sendNetwork(encodeDeclare(body));
  }

  private sendPush(wireExpr: WireExpr, payload: Uint8Array, opts: PutOptions): boolean {
    const body: PushBody = { kind: "put", payload };
    if (opts.attachment) body.attachment = opts.attachment;
    if (opts.encoding) body.encoding = opts.encoding;
    const sent = this.sendNetwork(encodePush(wireExpr, body));
    if (!sent) this.stats.putsDropped++;
    return sent;
  }

  // Public API.

  declareSubscriber(keyexpr: string, handler: (sample: Sample) => void): Subscription {
    const id = this.nextId++;
    this.subscribers.set(id, { id, keyexpr, handler });
    this.matchCache.clear();
    this.declare({ kind: "subscriber", id, wireExpr: keyExpr(keyexpr) });
    return {
      id,
      undeclare: () => {
        if (!this.subscribers.delete(id)) return;
        this.matchCache.clear();
        this.declare({ kind: "undeclare-subscriber", id, wireExpr: keyExpr(keyexpr) });
      },
    };
  }

  declareQueryable(keyexpr: string, handler: (query: IncomingQuery) => void, opts: { complete?: boolean } = {}): Subscription {
    const id = this.nextId++;
    const complete = opts.complete ?? false;
    this.queryables.set(id, { keyexpr, complete, handler });
    this.declare({ kind: "queryable", id, wireExpr: keyExpr(keyexpr), complete, distance: 0 });
    return {
      id,
      undeclare: () => {
        if (!this.queryables.delete(id)) return;
        this.declare({ kind: "undeclare-queryable", id, wireExpr: keyExpr(keyexpr) });
      },
    };
  }

  declareToken(keyexpr: string): Declaration {
    const id = this.nextId++;
    this.tokens.set(id, keyexpr);
    this.declare({ kind: "token", id, wireExpr: keyExpr(keyexpr) });
    return {
      id,
      undeclare: () => {
        if (!this.tokens.delete(id)) return;
        this.declare({ kind: "undeclare-token", id, wireExpr: keyExpr(keyexpr) });
      },
    };
  }

  declarePublisher(keyexpr: string): Publisher {
    const id = this.nextExprId++;
    this.publishers.set(id, { id, keyexpr });
    this.declare({ kind: "keyexpr", id, wireExpr: keyExpr(keyexpr) });
    const wireExpr: WireExpr = { scope: id, suffix: "", senderMapping: true };
    return {
      id,
      keyexpr,
      put: (payload, opts = {}) => this.sendPush(wireExpr, payload, opts),
      undeclare: () => {
        if (!this.publishers.delete(id)) return;
        this.declare({ kind: "undeclare-keyexpr", id });
      },
    };
  }

  put(keyexpr: string, payload: Uint8Array, opts: PutOptions = {}): boolean {
    return this.sendPush(keyExpr(keyexpr), payload, opts);
  }

  livelinessGet(keyexpr: string, timeoutMs = 3000): Promise<string[]> {
    return new Promise((resolve, reject) => {
      if (this.status !== "open") {
        reject(new Error("not connected"));
        return;
      }
      const id = this.nextId++;
      const found: string[] = [];
      const done = (): void => {
        clearTimeout(timer);
        this.interests.delete(id);
        resolve(found);
      };
      const timer = setTimeout(done, timeoutMs);
      this.interests.set(id, {
        id,
        keyexpr,
        future: false,
        known: new Set(),
        onToken: (k, alive) => alive && found.push(k),
        onFinal: done,
        abort: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.sendNetwork(encodeInterest({ id, mode: InterestMode.Current, options: InterestOption.Tokens, wireExpr: keyExpr(keyexpr) }));
    });
  }

  livelinessSubscribe(keyexpr: string, handler: (e: LivelinessEvent) => void, history = true): Subscription {
    const id = this.nextId++;
    this.interests.set(id, {
      id,
      keyexpr,
      future: true,
      known: new Set(),
      onToken: (key, alive) => handler({ kind: alive ? "alive" : "dropped", keyexpr: key }),
    });
    this.sendNetwork(
      encodeInterest({
        id,
        mode: history ? InterestMode.CurrentFuture : InterestMode.Future,
        options: InterestOption.Tokens,
        wireExpr: keyExpr(keyexpr),
      }),
    );
    return {
      id,
      undeclare: () => {
        if (!this.interests.delete(id)) return;
        this.sendNetwork(encodeInterest({ id, mode: InterestMode.Final, options: 0 }));
      },
    };
  }

  get(keyexpr: string, opts: QueryOptions = {}): Promise<QueryReply[]> {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise((resolve, reject) => {
      if (this.status !== "open") {
        reject(new Error("not connected"));
        return;
      }
      const id = this.nextRequestId++;
      const entry: RequestEntry = {
        replies: [],
        resolve,
        reject,
        timer: setTimeout(() => this.finishRequest(id, entry), timeoutMs + 500),
        idleTimer: undefined,
        quietChecks: 0,
      };
      if (opts.idleTimeoutMs !== undefined) {
        // Silence is counted in checks, not read off the clock: while the event loop is blocked the replies
        // wait in the socket, and the checks missed meanwhile fire as one.
        entry.idleTimer = setInterval(() => {
          if (entry.replies.length === 0 || ++entry.quietChecks <= IDLE_CHECKS) return;
          entry.replies.push({ keyexpr: "", kind: "err", payload: new TextEncoder().encode(`no final response, and no reply for ${opts.idleTimeoutMs} ms`), truncated: true });
          this.finishRequest(id, entry);
        }, opts.idleTimeoutMs / IDLE_CHECKS);
      }
      this.requests.set(id, entry);
      const req: Parameters<typeof encodeRequest>[0] = { id, wireExpr: keyExpr(keyexpr), timeoutMs };
      if (opts.parameters) req.parameters = opts.parameters;
      if (opts.payload) req.body = { encoding: opts.encoding ?? { id: 0 }, payload: opts.payload };
      if (opts.attachment) req.attachment = opts.attachment;
      if (opts.target) req.target = opts.target;
      this.sendNetwork(encodeRequest(req));
    });
  }

  close(): void {
    if (this.status === "closed") return;
    if (this.status === "open") this.sendBatch(encodeClose(0, true));
    this.end("closed by the application");
  }
}
