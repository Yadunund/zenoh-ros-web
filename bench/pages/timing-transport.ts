// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A Transport that forwards to another and remembers the receive-stage readings of the sample being
// delivered. The ros layer's handlers do not receive `Sample.timing`, so a benchmark page reads it
// from `current` inside its handler: delivery is synchronous, so `current` is the sample that
// reached the handler. The only per-sample work added is one property read and one assignment.

import type {
  ConnectionEvent,
  Declaration,
  IncomingQuery,
  LivelinessEvent,
  Publisher,
  PutOptions,
  QueryOptions,
  QueryReply,
  Sample,
  SampleTiming,
  Subscription,
  Transport,
} from "../../src/zenoh/index.js";

export class TimingTransport implements Transport {
  /** Receive-stage readings of the sample most recently handed to a subscriber. */
  current: SampleTiming | undefined;

  constructor(private readonly inner: Transport) {}

  get state(): Transport["state"] {
    return this.inner.state;
  }

  get zid(): Uint8Array {
    return this.inner.zid;
  }

  onState(listener: (event: ConnectionEvent) => void): () => void {
    return this.inner.onState(listener);
  }

  declareSubscriber(keyexpr: string, handler: (sample: Sample) => void): Subscription {
    return this.inner.declareSubscriber(keyexpr, (sample) => {
      this.current = sample.timing;
      handler(sample);
    });
  }

  declarePublisher(keyexpr: string): Publisher {
    return this.inner.declarePublisher(keyexpr);
  }

  put(keyexpr: string, payload: Uint8Array, opts?: PutOptions): boolean {
    return this.inner.put(keyexpr, payload, opts);
  }

  declareQueryable(keyexpr: string, handler: (query: IncomingQuery) => void, opts?: { complete?: boolean }): Subscription {
    return this.inner.declareQueryable(keyexpr, handler, opts);
  }

  get(keyexpr: string, opts?: QueryOptions): Promise<QueryReply[]> {
    return this.inner.get(keyexpr, opts);
  }

  declareToken(keyexpr: string): Declaration {
    return this.inner.declareToken(keyexpr);
  }

  livelinessGet(keyexpr: string, timeoutMs?: number): Promise<string[]> {
    return this.inner.livelinessGet(keyexpr, timeoutMs);
  }

  livelinessSubscribe(keyexpr: string, handler: (event: LivelinessEvent) => void, history?: boolean): Subscription {
    return this.inner.livelinessSubscribe(keyexpr, handler, history);
  }

  close(): void {
    this.inner.close();
  }
}
