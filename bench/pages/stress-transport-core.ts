// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The receiving end of the `stress` scenario's transport cases, usable on the main thread or in a
// Worker: one session and node, one subscription that counts messages and bytes and reads the
// publisher's sequence numbers (to count drops) and stamps. `decode` chooses between the decoded
// subscription and the raw one, which hands the handler the CDR payload without decoding.

import { Session, type SessionStats } from "../../src/zenoh/index.js";
import { createNode } from "../../src/ros/index.js";

export interface TransportCounts {
  messages: number;
  bytes: number;
  firstSeq: number;
  lastSeq: number;
  lagSumMs: number;
  handlerMs: number;
  session: SessionStats | null;
}

export async function startTransport(ws: string, topic: string, type: string, decode: boolean): Promise<() => TransportCounts> {
  const session = await Session.open(ws, {});
  const node = createNode(session, { name: "stress_transport" });
  const c: TransportCounts = { messages: 0, bytes: 0, firstSeq: -1, lastSeq: -1, lagSumMs: 0, handlerMs: 0, session: null };
  const onInfo = (bytes: number, info: { sequence: bigint; sourceTimestampNs: bigint }): void => {
    c.messages++;
    c.bytes += bytes;
    const seq = Number(info.sequence);
    if (c.firstSeq < 0) c.firstSeq = seq;
    c.lastSeq = seq;
    c.lagSumMs += Date.now() - Number(info.sourceTimestampNs / 1000000n);
  };
  if (decode) {
    node.createSubscription<{ data?: Uint8Array }>(topic, type, (m, info) => {
      const t0 = performance.now();
      onInfo(m.data ? m.data.byteLength : 0, info);
      c.handlerMs += performance.now() - t0;
    });
  } else {
    node.createRawSubscription(topic, type, (payload, info) => onInfo(payload.byteLength, info));
  }
  return () => ({ ...c, session: { ...session.stats } });
}
