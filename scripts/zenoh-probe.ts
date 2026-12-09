// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Connects to a router's ws endpoint from Node, subscribes to a key expression and prints what
// arrives. Usage: npx tsx scripts/zenoh-probe.ts ws://127.0.0.1:PORT [key-expression] [seconds]

import { Session } from "../src/zenoh/index.js";

const url = process.argv[2];
const key = process.argv[3] ?? "0/**";
const seconds = Number(process.argv[4] ?? "5");
if (!url) {
  console.error("usage: probe.ts ws://host:port [key-expression] [seconds]");
  process.exit(2);
}

const session = await Session.open(url, { onWarning: (m) => console.warn("warning:", m) });
console.log("open; router lease", session.peer?.leaseMs, "ms, batch", session.peer?.batchSize, "patch", session.peer?.patch);
const seen = new Map<string, { n: number; bytes: number; attachment: number }>();
session.declareSubscriber(key, (s) => {
  const e = seen.get(s.keyexpr) ?? { n: 0, bytes: 0, attachment: s.attachment?.byteLength ?? 0 };
  e.n++;
  e.bytes += s.payload.byteLength;
  seen.set(s.keyexpr, e);
});
const alive = await session.livelinessGet("@ros2_lv/**");
console.log(`liveliness tokens: ${alive.length}`);
for (const k of alive.slice(0, 20)) console.log("  ", k);
await new Promise((r) => setTimeout(r, seconds * 1000));
for (const [k, v] of seen) console.log(`${k}: ${v.n} samples, ${v.bytes} bytes, attachment ${v.attachment} bytes`);
console.log("stats", session.stats);
session.close();
process.exit(0);
