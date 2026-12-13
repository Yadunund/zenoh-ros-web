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
// History queries of one transport run one at a time. The caches' replies are droppable: a router discards
// the ones its link cannot take within a short deadline (zenoh's `max_wait_before_drop_fragments`), in
// part or whole, and a receiver that is busy (decoding a reply, loading meshes) takes them too slowly. A
// query can therefore end normally with samples missing. What arrived is compared with what the caches
// must hold: sequence numbers start at 1 and have no holes, and a publisher's token states its depth. A
// query that brought less is repeated, and a loss that remains is reported through `onError`. A hole in
// the live samples is filled from the caches in the same way.
//
// Not implemented: the subscriber's own liveliness token (`<key>/@adv/sub/...`, which no rmw_zenoh
// publisher reads), and heartbeats, which announce a publisher's newest sample (they use the zenoh
// sequence numbers of the samples' source info, which `Transport` does not carry): a lost live sample is
// noticed when the next one arrives.

import { keyExprIntersects, type Declaration, type Subscription, type Transport } from "../zenoh/index.js";
import { gidHex, parseAttachment } from "./attachment.js";

/** A sample as the history machinery sees it. */
export interface HistorySample {
  keyexpr: string;
  payload: Uint8Array;
  attachment?: Uint8Array;
}

const ADV = "@adv";

/** Attempts in a row that may bring nothing new before a loss is reported. */
const HISTORY_ATTEMPTS = 3;
/** Attempts at one history query, whatever they bring. */
const MAX_ATTEMPTS = 12;
/** Times a cache that may hold more than it answered is asked for its newest sample. */
const CONFIRMATIONS = 2;
const RETRY_DELAY_MS = 250;
/** Silence after which the rest of the replies to a history query counts as lost. */
const REPLY_SILENCE_MS = 1000;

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

/** Runs `task` after a delay, once the link is up; also when the transport closes, so that the caller can end. */
function whenOpen(transport: Transport, delayMs: number, task: () => void): void {
  setTimeout(() => {
    if (transport.state === "open" || transport.state === "closed") return task();
    const off = transport.onState((e) => {
      if (e.state !== "open" && e.state !== "closed") return;
      off();
      task();
    });
  }, delayMs);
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

/** A transient-local publisher of the topic, as its liveliness token describes it. */
export interface HistoryPublisher {
  /** The publisher's GID as hex. */
  gid: string;
  /** The number of samples its cache keeps. */
  depth: number;
}

export interface HistoryOptions {
  /** Number of historical samples asked of each publisher (the subscription's depth). */
  depth: number;
  /** How long a history query may take, in milliseconds. */
  queryTimeoutMs?: number;
  /** The transient-local publishers alive now. Without it only holes between the samples received reveal a loss. */
  publishers?: () => Promise<HistoryPublisher[]>;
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
  /** Publishers without a cache: volatile ones, whose lost samples cannot be had again. */
  const uncached = new Set<string>();
  const everyCache = `${historyKey}/${ADV}/**`;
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
  // Returns whether the sample is held and was not before.
  const accept = (s: HistorySample): boolean => {
    if (closed) return false;
    const att = parseAttachment(s.attachment);
    if (!att) {
      deliver(s);
      return false;
    }
    const gid = gidHex(att.gid);
    if (inFlight === 0) {
      // Samples before this one were lost; the caches keep those that are within the depth.
      const hole = att.sequence > (last.get(gid) ?? 0n) + 1n && opts.depth > 1 && !uncached.has(gid);
      if (!hole) {
        deliverOnce(s, gid, att.sequence);
        return false;
      }
      query(everyCache);
    }
    let m = pending.get(gid);
    if (m?.has(att.sequence) || att.sequence <= (last.get(gid) ?? 0n)) return false;
    if (!m) pending.set(gid, (m = new Map()));
    m.set(att.sequence, s);
    return true;
  };

  /**
   * Compares the samples held with what the caches must have answered. `lost`: samples are missing.
   * `unsure`: a cache gave nothing, or less than its depth, which is all it holds unless its newest
   * samples were dropped. `publishers` is null when they are not known.
   */
  const judge = (publishers: readonly HistoryPublisher[] | null): "complete" | "unsure" | "lost" => {
    const depths = new Map(publishers?.map((p) => [p.gid, p.depth]));
    let verdict: "complete" | "unsure" = "complete";
    for (const gid of new Set([...depths.keys(), ...pending.keys()])) {
      const held = pending.get(gid);
      const delivered = last.get(gid);
      if (!held) {
        if (delivered === undefined) verdict = "unsure";
        continue;
      }
      const depth = depths.get(gid);
      if (publishers && depth === undefined) {
        uncached.add(gid);
        continue;
      }
      const sequences = [...held.keys()];
      const newest = sequences.reduce((a, b) => (b > a ? b : a));
      const window = newest - BigInt(Math.min(opts.depth, depth ?? opts.depth)) + 1n;
      let from = delivered !== undefined ? delivered + 1n : depth !== undefined ? 1n : sequences.reduce((a, b) => (b < a ? b : a));
      if (from < window) from = window;
      for (let seq = from; seq <= newest; seq++) if (!held.has(seq)) return "lost";
      if (delivered === undefined && window < 1n) verdict = "unsure";
    }
    return verdict;
  };

  const finish = (): void => {
    if (--inFlight === 0 && !closed) flush();
  };

  // Samples held across attempts add up, so an attempt that brought a new one is progress and only the
  // `fruitless` ones in a row are counted against the limit. `confirming` counts the queries, each for
  // the newest sample only, that follow an `unsure` answer.
  const query = (keyexpr: string, confirming = 0): void => {
    const attempt = async (n: number, fruitless: number): Promise<void> => {
      const max = confirming > 0 && n === 1 ? 1 : opts.depth;
      let failure: string | undefined;
      let progress = false;
      let verdict: ReturnType<typeof judge> = "lost";
      try {
        const [replies, publishers] = await Promise.all([
          inHistoryQueue(transport, () => transport.get(keyexpr, { parameters: `${ANY_KEYEXPR};_max=${max}`, target: 1, timeoutMs, idleTimeoutMs: REPLY_SILENCE_MS })),
          opts.publishers ? opts.publishers().catch(() => null) : null,
        ]);
        for (const r of replies) {
          if (r.kind === "err") failure = new TextDecoder().decode(r.payload);
          else if (r.kind === "put" && keyExprIntersects(historyKey, r.keyexpr)) progress = accept({ keyexpr: r.keyexpr, payload: r.payload, ...(r.attachment ? { attachment: r.attachment } : {}) }) || progress;
        }
        verdict = judge(publishers);
        // A cache that has delivered holds a newest sample, so a wildcard query that brings none lost it.
        if (keyexpr === everyCache && publishers?.some((p) => last.has(p.gid)) && !replies.some((r) => r.kind === "put")) verdict = "lost";
        // Nothing is missing when the samples held, live ones included, fill every known cache's depth.
        if (verdict === "complete" && publishers?.length) failure = undefined;
        else if (verdict === "lost") failure ??= "samples are missing from the replies";
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (closed) return finish();
      const inVain = progress ? 0 : fruitless + 1;
      if (failure !== undefined && inVain < HISTORY_ATTEMPTS && n < MAX_ATTEMPTS) {
        whenOpen(transport, RETRY_DELAY_MS * Math.max(1, inVain), () => (closed ? finish() : void attempt(n + 1, inVain)));
        return;
      }
      if (failure !== undefined) onError(new Error(`history of ${keyexpr} not received after ${n} attempts: ${failure}`));
      finish();
      // Most often the cache is empty or not yet full, so live samples are not held back until it is asked again.
      if (failure === undefined && verdict === "unsure" && confirming < CONFIRMATIONS) setTimeout(() => !closed && query(keyexpr, confirming + 1), RETRY_DELAY_MS * confirming);
    };
    inFlight++;
    void attempt(1, 0);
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
  // The wildcard query reaches every cache the router knows, so the detector reports only publishers that appear later.
  query(everyCache);

  return {
    close(): void {
      closed = true;
      for (const s of subs) s.undeclare();
      detector.undeclare();
      pending.clear();
    },
  };
}
