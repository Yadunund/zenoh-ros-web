// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// An in-process router and transports for testing the ros layer without a network: samples,
// queries and liveliness tokens flow between the transports of one router. As on a real router,
// nothing is echoed back to the transport that produced it.

import {
  keyExprIncludes,
  keyExprIntersects,
  type ConnectionEvent,
  type ConnectionState,
  type Declaration,
  type IncomingQuery,
  type LivelinessEvent,
  type PutOptions,
  type QueryOptions,
  type QueryReply,
  type ReplyOptions,
  type Sample,
  type Subscription,
  type Transport,
} from "../../src/zenoh/index.js";

interface SubEntry {
  owner: MemoryTransport;
  keyexpr: string;
  handler: (s: Sample) => void;
}
interface QblEntry {
  owner: MemoryTransport;
  keyexpr: string;
  handler: (q: IncomingQuery) => void;
}
interface TokenEntry {
  owner: MemoryTransport;
  keyexpr: string;
}
interface LivEntry {
  owner: MemoryTransport;
  pattern: string;
  handler: (e: LivelinessEvent) => void;
}

export class MemoryRouter {
  readonly subs = new Set<SubEntry>();
  readonly queryables = new Set<QblEntry>();
  readonly tokens = new Set<TokenEntry>();
  readonly livSubs = new Set<LivEntry>();
  private nextZid = 1;

  connect(): MemoryTransport {
    return new MemoryTransport(this, this.nextZid++);
  }
}

export class MemoryTransport implements Transport {
  state: ConnectionState = "open";
  readonly zid: Uint8Array;
  private nextId = 1;
  private readonly listeners = new Set<(e: ConnectionEvent) => void>();
  private readonly mine: { undeclare(): void }[] = [];
  /** Every put this transport made, for assertions. */
  readonly puts: { keyexpr: string; payload: Uint8Array; attachment?: Uint8Array }[] = [];

  constructor(
    private readonly router: MemoryRouter,
    n: number,
  ) {
    this.zid = new Uint8Array(16);
    this.zid[0] = n;
  }

  onState(listener: (e: ConnectionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Enters a state and tells the listeners, as a link that drops or returns does. */
  setState(state: ConnectionState): void {
    this.state = state;
    for (const l of [...this.listeners]) l({ state });
  }

  private track<D extends { undeclare(): void }>(d: D): D {
    this.mine.push(d);
    return d;
  }

  declareSubscriber(keyexpr: string, handler: (s: Sample) => void): Subscription {
    const entry: SubEntry = { owner: this, keyexpr, handler };
    this.router.subs.add(entry);
    const id = this.nextId++;
    return this.track({ id, undeclare: () => void this.router.subs.delete(entry) });
  }

  declarePublisher(keyexpr: string): { id: number; keyexpr: string; put(payload: Uint8Array, opts?: PutOptions): boolean; undeclare(): void } {
    const id = this.nextId++;
    return this.track({ id, keyexpr, put: (p: Uint8Array, o?: PutOptions) => this.put(keyexpr, p, o), undeclare: () => undefined });
  }

  put(keyexpr: string, payload: Uint8Array, opts: PutOptions = {}): boolean {
    this.puts.push({ keyexpr, payload, ...(opts.attachment ? { attachment: opts.attachment } : {}) });
    for (const s of [...this.router.subs]) {
      if (s.owner === this || !keyExprIncludes(s.keyexpr, keyexpr)) continue;
      const sample: Sample = { keyexpr, kind: "put", payload };
      if (opts.attachment) sample.attachment = opts.attachment;
      s.handler(sample);
    }
    return true;
  }

  declareQueryable(keyexpr: string, handler: (q: IncomingQuery) => void): Subscription {
    const entry: QblEntry = { owner: this, keyexpr, handler };
    this.router.queryables.add(entry);
    const id = this.nextId++;
    return this.track({ id, undeclare: () => void this.router.queryables.delete(entry) });
  }

  get(keyexpr: string, opts: QueryOptions = {}): Promise<QueryReply[]> {
    return new Promise((resolve) => {
      const matches = [...this.router.queryables].filter((q) => q.owner !== this && keyExprIntersects(q.keyexpr, keyexpr));
      const replies: QueryReply[] = [];
      let pending = matches.length;
      if (pending === 0) {
        queueMicrotask(() => resolve(replies));
        return;
      }
      const timer = setTimeout(() => resolve(replies), opts.timeoutMs ?? 10_000);
      for (const q of matches) {
        let done = false;
        const query: IncomingQuery = {
          keyexpr,
          parameters: opts.parameters ?? "",
          reply: (payload: Uint8Array, ro: ReplyOptions = {}) => {
            const r: QueryReply = { keyexpr: ro.keyexpr ?? keyexpr, kind: "put", payload };
            if (ro.attachment) r.attachment = ro.attachment;
            replies.push(r);
          },
          finish: () => {
            if (done) return;
            done = true;
            if (--pending === 0) {
              clearTimeout(timer);
              resolve(replies);
            }
          },
        };
        if (opts.payload) query.payload = opts.payload;
        if (opts.attachment) query.attachment = opts.attachment;
        // Delivered asynchronously, like a query that crossed a link.
        queueMicrotask(() => q.handler(query));
      }
    });
  }

  declareToken(keyexpr: string): Declaration {
    const entry: TokenEntry = { owner: this, keyexpr };
    this.router.tokens.add(entry);
    this.notify(keyexpr, "alive");
    const id = this.nextId++;
    return this.track({
      id,
      undeclare: () => {
        if (this.router.tokens.delete(entry)) this.notify(keyexpr, "dropped");
      },
    });
  }

  private notify(keyexpr: string, kind: "alive" | "dropped"): void {
    for (const l of [...this.router.livSubs]) if (l.owner !== this && keyExprIncludes(l.pattern, keyexpr)) l.handler({ kind, keyexpr });
  }

  livelinessGet(pattern: string): Promise<string[]> {
    return Promise.resolve([...this.router.tokens].filter((t) => t.owner !== this && keyExprIncludes(pattern, t.keyexpr)).map((t) => t.keyexpr));
  }

  livelinessSubscribe(pattern: string, handler: (e: LivelinessEvent) => void, history = false): Subscription {
    const entry: LivEntry = { owner: this, pattern, handler };
    this.router.livSubs.add(entry);
    if (history) {
      for (const t of [...this.router.tokens]) {
        if (t.owner !== this && keyExprIncludes(pattern, t.keyexpr)) queueMicrotask(() => handler({ kind: "alive", keyexpr: t.keyexpr }));
      }
    }
    const id = this.nextId++;
    return this.track({ id, undeclare: () => void this.router.livSubs.delete(entry) });
  }

  close(): void {
    for (const d of [...this.mine]) d.undeclare();
    this.mine.length = 0;
    this.state = "closed";
  }
}
