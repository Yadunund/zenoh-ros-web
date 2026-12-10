// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Transient-local durability as rmw_zenoh_cpp 0.10.6 implements it: its publishers are zenoh-ext
// AdvancedPublishers with a publication cache and publisher detection, its subscribers are
// AdvancedSubscribers with history and late-publisher detection (rmw_publisher_data.cpp,
// rmw_subscription_data.cpp; zenoh-ext advanced_publisher.rs, advanced_subscriber.rs,
// advanced_cache.rs). This file is the client side of that wire, with the parts rmw_zenoh turns on:
//
// Publisher side (`PublicationCache`)
//   - a queryable on `<key>/@adv/pub/<zid>/<eid>/_` that replies with the cached samples, newest
//     `_max` of them, each on the topic's own key expression with its attachment (the query carries
//     the `_anyke` parameter that permits that);
//   - a liveliness token on the same key expression, which late subscribers detect.
// Subscriber side (`subscribeWithHistory`)
//   - the live subscription, and a query `<key>/@adv/**?_max=<depth>` to every cache that exists;
//   - a liveliness subscription on `<key>/@adv/pub/**` that queries each publisher appearing later;
//   - samples are ordered and de-duplicated by the (GID, sequence number) of the rmw_zenoh
//     attachment, so a sample seen live and in a reply is delivered once and replies are delivered
//     in publication order before newer live samples.
//
// History queries of one transport run one at a time. A reply is a large sample that the router may
// discard when its link cannot take the whole of it within a short deadline (zenoh's
// `max_wait_before_drop_fragments`), and a receiver that is busy with one reply (decoding it, handing
// it to a display) takes the next one too slowly. A reply that is cut off is asked for again.
//
// Not implemented: the subscriber's own liveliness token (`<key>/@adv/sub/...`, which no rmw_zenoh
// publisher reads), and recovery of samples missed on a live link (heartbeat queries use the zenoh
// sequence numbers of the samples' source info, which `Transport` does not carry). Publisher-side
// heartbeats are not sent for the same reason.

import { keyExprIntersects, type Declaration, type QueryReply, type Subscription, type Transport } from "../zenoh/index.js";
import { gidHex, parseAttachment } from "./attachment.js";

/** A sample as the history machinery sees it. */
export interface HistorySample {
  keyexpr: string;
  payload: Uint8Array;
  attachment?: Uint8Array;
}

const ADV = "@adv";

/** Attempts at one history query: the first and the repeats after a reply that was cut off. */
const HISTORY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 250;

/** The history queries of each transport, each waiting for the one before it. */
const historyQueue = new WeakMap<Transport, Promise<unknown>>();

function inHistoryQueue<T>(transport: Transport, task: () => Promise<T>): Promise<T> {
  const previous = historyQueue.get(transport) ?? Promise.resolve();
  const run = previous.then(task, task);
  historyQueue.set(
    transport,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

/**
 * Selector parameter that tells a queryable the querier accepts replies on any key expression: a
 * publication cache replies on the topic's key, which is not the key the history query was sent to,
 * and a zenoh queryable refuses such a reply without it (zenoh `queryable.rs`, `accepts_replies`).
 */
const ANY_KEYEXPR = "_anyke";

/** The key expression a publisher's cache listens on and holds its detection token for. */
export function cacheKeyexpr(key: string, zid: string, eid: number): string {
  return `${key}/${ADV}/pub/${zid}/${eid}/_`;
}

/** Reads a numeric selector parameter (`_max=3`). */
function parameter(parameters: string, name: string): number | undefined {
  for (const kv of parameters.split(/[;&]/)) {
    const eq = kv.indexOf("=");
    if (eq > 0 && kv.slice(0, eq) === name) {
      const n = Number(kv.slice(eq + 1));
      if (Number.isInteger(n) && n >= 0) return n;
    }
  }
  return undefined;
}

/** The publication cache of one transient-local publisher. */
export class PublicationCache {
  private readonly samples: { payload: Uint8Array; attachment: Uint8Array }[] = [];
  private readonly queryable: Subscription;
  private readonly token: Declaration;

  /** Creates the cache and declares its queryable and liveliness token. */
  constructor(
    transport: Transport,
    private readonly key: string,
    zid: string,
    eid: number,
    private readonly depth: number,
  ) {
    const ke = cacheKeyexpr(key, zid, eid);
    this.queryable = transport.declareQueryable(ke, (q) => {
      const max = parameter(q.parameters, "_max");
      const out = max === undefined ? this.samples : this.samples.slice(Math.max(0, this.samples.length - max));
      for (const s of out) q.reply(s.payload, { attachment: s.attachment, keyexpr: this.key });
      q.finish();
    });
    this.token = transport.declareToken(ke);
  }

  /** Keeps a published sample; the oldest is dropped beyond the depth. */
  store(payload: Uint8Array, attachment: Uint8Array): void {
    if (this.samples.length >= this.depth) this.samples.shift();
    this.samples.push({ payload, attachment });
  }

  /** The number of samples kept. */
  get size(): number {
    return this.samples.length;
  }

  /** Withdraws the queryable and the token and drops the samples. */
  close(): void {
    this.token.undeclare();
    this.queryable.undeclare();
    this.samples.length = 0;
  }
}

export interface HistoryOptions {
  /** Number of historical samples asked of each publisher (the subscription's depth). */
  depth: number;
  /** How long a history query may take, in milliseconds. */
  queryTimeoutMs?: number;
  onError?: (e: Error) => void;
}

/**
 * Subscribes like an rmw_zenoh transient-local subscription: live samples on `keys`, plus the
 * history of every publisher's cache on `historyKey`, which is queried when the subscription starts
 * and again for each publisher that appears. Returns a handle that stops it all.
 */
export function subscribeWithHistory(
  transport: Transport,
  keys: string[],
  historyKey: string,
  deliver: (sample: HistorySample) => void,
  opts: HistoryOptions,
): {
  /** Stops the subscription and its queries. */
  close(): void;
} {
  const timeoutMs = opts.queryTimeoutMs ?? 10_000;
  const onError = opts.onError ?? (() => undefined);
  const pending = new Map<string, Map<bigint, HistorySample>>();
  const last = new Map<string, bigint>();
  let inFlight = 0;
  let closed = false;

  // Delivers a sample if it is newer than what its publisher already delivered.
  const deliverOnce = (s: HistorySample, gid: string, seq: bigint): void => {
    const seen = last.get(gid);
    if (seen !== undefined && seq <= seen) return;
    last.set(gid, seq);
    deliver(s);
  };

  const flush = (): void => {
    for (const [gid, bySeq] of pending) {
      for (const seq of [...bySeq.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) deliverOnce(bySeq.get(seq) as HistorySample, gid, seq);
    }
    pending.clear();
  };

  // While a history query is in flight every sample is held, so replies and live samples merge in order.
  const accept = (s: HistorySample): void => {
    if (closed) return;
    const att = parseAttachment(s.attachment);
    if (!att) {
      deliver(s);
      return;
    }
    const gid = gidHex(att.gid);
    if (inFlight === 0) {
      deliverOnce(s, gid, att.sequence);
      return;
    }
    let m = pending.get(gid);
    if (!m) pending.set(gid, (m = new Map()));
    if (!m.has(att.sequence)) m.set(att.sequence, s);
  };

  const query = (keyexpr: string, done?: (delivered: number) => void): void => {
    inFlight++;
    const finish = (): void => {
      if (--inFlight === 0 && !closed) flush();
    };
    const attempt = (n: number): void => {
      if (closed) {
        finish();
        return;
      }
      inHistoryQueue(transport, () => transport.get(keyexpr, { parameters: `${ANY_KEYEXPR};_max=${opts.depth}`, target: 1, timeoutMs })).then(
        (replies) => {
          let truncated: QueryReply | undefined;
          let samples = 0;
          for (const r of replies) {
            if (r.truncated) truncated = r;
            else if (r.kind === "put" && keyExprIntersects(historyKey, r.keyexpr)) {
              const s: HistorySample = { keyexpr: r.keyexpr, payload: r.payload };
              if (r.attachment) s.attachment = r.attachment;
              accept(s);
              samples++;
            }
          }
          if (truncated && !closed) {
            const why = new TextDecoder().decode(truncated.payload);
            if (n < HISTORY_ATTEMPTS) {
              setTimeout(() => attempt(n + 1), RETRY_DELAY_MS * n);
              return;
            }
            onError(new Error(`history of ${keyexpr} not received after ${n} attempts: ${why}`));
          }
          finish();
          done?.(samples);
        },
        (e: unknown) => {
          if (!closed) onError(e instanceof Error ? e : new Error(String(e)));
          finish();
        },
      );
    };
    attempt(1);
  };

  const subs = keys.map((k) =>
    transport.declareSubscriber(k, (sample) => {
      if (sample.kind !== "put") return;
      const s: HistorySample = { keyexpr: sample.keyexpr, payload: sample.payload };
      if (sample.attachment) s.attachment = sample.attachment;
      accept(s);
    }),
  );

  const queried = new Set<string>();
  const detector = transport.livelinessSubscribe(
    `${historyKey}/${ADV}/pub/**`,
    (e) => {
      if (e.kind === "dropped") {
        queried.delete(e.keyexpr);
        return;
      }
      if (queried.has(e.keyexpr)) return;
      queried.add(e.keyexpr);
      query(e.keyexpr);
    },
    false,
  );
  // The wildcard query reaches every cache the router knows when it is routed, which covers the
  // publishers alive now, so the detector reports only those that appear later. When no cache
  // answered, the caches alive now are asked one by one.
  query(`${historyKey}/${ADV}/**`, (delivered) => {
    if (delivered > 0 || closed) return;
    transport.livelinessGet(`${historyKey}/${ADV}/pub/**`).then(
      (alive) => {
        for (const k of alive) {
          if (closed || queried.has(k)) continue;
          queried.add(k);
          query(k);
        }
      },
      () => undefined,
    );
  });

  return {
    close(): void {
      closed = true;
      for (const s of subs) s.undeclare();
      detector.undeclare();
      pending.clear();
    },
  };
}
