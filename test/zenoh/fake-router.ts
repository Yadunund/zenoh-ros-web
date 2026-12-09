// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// An in-process router for session tests: answers the handshake through the same codec and records
// what the session sends.

import { decodeBatch, encodeFrame, encodeInitAck, encodeOpenAck, type NetworkMessage, type TransportMessage } from "../../src/zenoh/messages.js";
import type { LinkSocket } from "../../src/zenoh/session.js";

export class FakeRouter implements LinkSocket {
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  readonly sent: Uint8Array[] = [];
  closed = false;
  private sn = 100;

  constructor(private readonly opts: { batchSize?: number; leaseMs?: number; patch?: number; silent?: boolean } = {}) {}

  send(data: Uint8Array): void {
    this.sent.push(data);
    if (this.opts.silent) return;
    const msgs = decodeBatchLenient(data);
    for (const m of msgs) {
      if (m === "init-syn") {
        this.deliver(encodeInitAck({ zid: Uint8Array.from([9, 9, 9, 9]), cookie: Uint8Array.from([1, 2, 3]), batchSize: this.opts.batchSize, patch: this.opts.patch ?? 1 }));
      } else if (m === "open-syn") {
        this.deliver(encodeOpenAck({ leaseMs: this.opts.leaseMs ?? 60_000, initialSn: 77 }));
      }
    }
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  /** The link goes away without a Close message. */
  drop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  connect(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  deliver(batch: Uint8Array): void {
    const copy = batch.buffer.slice(batch.byteOffset, batch.byteOffset + batch.byteLength);
    this.onmessage?.({ data: copy });
  }

  push(sn: number | undefined, ...messages: Uint8Array[]): void {
    this.deliver(encodeFrame(true, sn ?? this.sn++, messages));
  }

  /** Network messages the session sent, decoded from its frames. */
  networkSent(): NetworkMessage[] {
    const out: NetworkMessage[] = [];
    for (const b of this.sent) {
      let msgs: TransportMessage[];
      try {
        msgs = decodeBatch(b);
      } catch {
        continue;
      }
      for (const m of msgs) if (m.kind === "frame") out.push(...m.messages);
    }
    return out;
  }

  batches(): TransportMessage[][] {
    return this.sent.map((b) => {
      try {
        return decodeBatch(b);
      } catch {
        return [];
      }
    });
  }
}

/** The client's own handshake messages are not decodable by the receive-side decoder; classify them. */
function decodeBatchLenient(b: Uint8Array): ("init-syn" | "open-syn" | "other")[] {
  const mid = (b[0] as number) & 0x1f;
  if (mid === 0x01) return ["init-syn"];
  if (mid === 0x02) return ["open-syn"];
  return ["other"];
}
