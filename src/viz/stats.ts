// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { MessageInfo } from "../ros/index.js";

/** What a display counts about the messages it has handled, as plain numbers (they cross to the main thread from a Worker). */
export interface DisplayStats {
  /** Messages handled: received by the display, including those `conflated` away. */
  messages: number;
  /** Messages a newer one replaced before they were converted: a display that shows only the latest message converts at most one per drawn frame. */
  conflated: number;
  /** The publisher's sequence numbers of the first and the latest message handled (-1 before any). `last - first + 1 - messages` is the number dropped. */
  firstSequence: number;
  /** The publisher's sequence number of the latest message handled. */
  lastSequence: number;
  /** Time from the publisher's clock when it published to our callback, milliseconds: the sum over messages (divide by `messages`), the largest and the latest. It grows without bound when messages queue up behind a busy thread. */
  lagSumMs: number;
  /** The largest publish-to-callback delay. */
  lagMaxMs: number;
  /** The latest publish-to-callback delay. */
  lastLagMs: number;
  /** Time spent in the display's handler, or converting the newest message at a frame (decoding is outside it): the sum over messages and the largest, milliseconds. */
  workSumMs: number;
  /** The longest time in the handler. */
  workMaxMs: number;
}

/** The clock the counters use, milliseconds. */
export const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Accumulates `DisplayStats`. `begin` before handling a message and `end` after it; or, for a message handled later, `receive`
 * when it arrives and `work` when it is handled. Nothing allocates.
 */
export class MessageStats {
  private s: DisplayStats = { messages: 0, conflated: 0, firstSequence: -1, lastSequence: -1, lagSumMs: 0, lagMaxMs: 0, lastLagMs: 0, workSumMs: 0, workMaxMs: 0 };
  private started = 0;

  /** Starts timing a message. */
  begin(): void {
    this.started = now();
  }

  /** Ends a message whose handling began at `startedMs` (a reading of `now()`): for work that completes after the handler returns, such as decoding a compressed image. */
  endAt(info: MessageInfo | null, startedMs: number): void {
    this.started = startedMs;
    this.end(info);
  }

  /** Ends a message whose handling began at the last `begin`; `info` supplies the sequence number and the source timestamp. */
  end(info: MessageInfo | null): void {
    this.work(now() - this.started);
    this.receive(info, false);
  }

  /** Counts a message on arrival whose handling comes later (`work`); `replaced` when it supersedes an earlier one that will not be handled. */
  receive(info: MessageInfo | null, replaced: boolean): void {
    const s = this.s;
    s.messages++;
    if (replaced) s.conflated++;
    if (info) {
      const seq = Number(info.sequence);
      if (s.firstSequence < 0) s.firstSequence = seq;
      s.lastSequence = seq;
      if (info.sourceTimestampNs > 0n) {
        const lag = info.receivedAtMs - Number(info.sourceTimestampNs) / 1e6;
        s.lagSumMs += lag;
        s.lastLagMs = lag;
        if (lag > s.lagMaxMs) s.lagMaxMs = lag;
      }
    }
  }

  /** Adds `ms` of handling time. */
  work(ms: number): void {
    const s = this.s;
    s.workSumMs += ms;
    if (ms > s.workMaxMs) s.workMaxMs = ms;
  }

  /** A copy of the counters. */
  snapshot(): DisplayStats {
    return { ...this.s };
  }
}
