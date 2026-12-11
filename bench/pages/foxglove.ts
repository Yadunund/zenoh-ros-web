// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// foxglove_bridge over the Foxglove WebSocket protocol, read with the @foxglove/ws-protocol client.
// Channels are subscribed as they are advertised; each message is decoded from its CDR payload.

import { FoxgloveClient } from "@foxglove/ws-protocol";
import { decodeByType, stampMs } from "./cdr.js";
import { nowMs, parseConfig, Recorder, type PageStream } from "./common.js";

const cfg = parseConfig();
const recorder = new Recorder(cfg.mode);
recorder.install();

// foxglove_bridge built on the Foxglove SDK accepts only the "foxglove.sdk.v1" subprotocol and
// serves the same wire protocol the client implements.
const ws = new WebSocket(cfg.params.get("ws") ?? "", ["foxglove.sdk.v1"]);
ws.binaryType = "arraybuffer";
// One link message carries one sample; its arrival time is read when the event is dispatched, before
// the client parses it and calls the handler below.
let wireMs = 0;
ws.addEventListener("message", () => {
  wireMs = nowMs();
});
const client = new FoxgloveClient({ ws: ws as unknown as ConstructorParameters<typeof FoxgloveClient>[0]["ws"] });
const wanted = new Map<string, PageStream>(cfg.streams.map((s) => [s.topic.startsWith("/") ? s.topic : "/" + s.topic, s]));
const subscriptions = new Map<number, PageStream>();

client.on("open", () => {
  recorder.ready = true;
});
client.on("error", (e) => {
  recorder.error = String(e);
});
client.on("advertise", (channels) => {
  for (const ch of channels) {
    const stream = wanted.get(ch.topic);
    if (stream) subscriptions.set(client.subscribe(ch.id), stream);
  }
});
client.on("message", ({ subscriptionId, data }) => {
  const callbackMs = nowMs();
  const stream = subscriptions.get(subscriptionId);
  if (!stream) return;
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const msg = decodeByType(stream.type, bytes);
  const decodedMs = nowMs();
  const stamp = stampMs(bytes);
  const seq = Number.parseInt(msg.header.frameId, 10);
  recorder.record(stream.topic, bytes.byteLength, seq, stamp, callbackMs, decodedMs, decodedMs, { first: wireMs, last: wireMs, reassembled: wireMs });
});
