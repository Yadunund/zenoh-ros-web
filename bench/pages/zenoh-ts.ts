// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The TypeScript Zenoh client (src/zenoh) connected straight to rmw_zenohd's ws
// endpoint. One subscriber per stream on the key expression `0/<topic>/**`; each sample's CDR
// payload is read for its header.stamp and decoded like in every other arm.

import { Session, type Sample } from "../../src/zenoh/index.js";
import { decodeByType, stampMs } from "./cdr.js";
import { nowMs, parseConfig, Prober, Recorder, SampleTally, sleep, type PageStream } from "./common.js";
import { declareRosSubscription } from "./ros-token.js";

const cfg = parseConfig();
const recorder = new Recorder(cfg.mode);
recorder.install();

const tally = new SampleTally();

function handle(stream: PageStream, sample: Sample): void {
  const callbackMs = nowMs();
  const payload = sample.payload;
  const msg = decodeByType(stream.type, payload);
  const decodedMs = nowMs();
  tally.add(stream.topic, payload.byteLength);
  const stamp = stampMs(payload);
  const seq = Number.parseInt(msg.header.frameId, 10);
  const t = sample.timing;
  recorder.record(
    stream.topic,
    payload.byteLength,
    seq,
    stamp,
    callbackMs,
    decodedMs,
    decodedMs,
    t ? { first: t.firstFragmentAt, last: t.lastFragmentAt, reassembled: t.reassembledAt } : undefined,
  );
}

async function main(): Promise<void> {
  const session = await Session.open(cfg.params.get("ws") ?? "", { onWarning: (m) => console.warn(m), timing: true, reassembly: cfg.params.get("reassembly") === "deferred" ? "deferred" : "incremental" });
  session.onClose((reason) => {
    recorder.error = `session closed: ${reason}`;
  });
  for (const stream of cfg.streams) {
    session.declareSubscriber(`0/${stream.topic}/**`, (s) => {
      if (s.kind === "put") handle(stream, s);
    });
  }
  if (cfg.params.get("token") === "1") {
    for (const stream of cfg.streams) if (stream.type !== "joint_state") declareRosSubscription(session, stream.topic);
  }
  recorder.ready = true;
  if (cfg.params.get("probe") === "1") await probe(session);
}

/**
 * Protocol coverage: what this transport does against rmw_zenohd. A query, the token and a
 * liveliness query run on an idle link, before the harness starts the publishers; the streaming
 * checks and a second liveliness query follow.
 */
async function probe(session: Session): Promise<void> {
  const p = new Prober();
  const replies = await session.get("@/*/router", { timeoutMs: 3000 });
  const first = replies[0];
  p.set("query", replies.length > 0 && (first?.payload.byteLength ?? 0) > 0, `${replies.length} replies, first payload ${first?.payload.byteLength ?? 0} bytes`);
  session.declareToken("@bench_probe/ts");
  p.set("liveliness_token_declare", true, "declared");
  await p.tokenForPeer();
  const idle = await session.livelinessGet("@ros2_lv/**", 10000);
  p.set("liveliness_query_idle", idle.length > 0, `${idle.length} tokens answered with no stream running`);
  p.idleFinished();
  await sleep(5000);
  p.set("subscribe", (tally.counts["bench/joint_states"] ?? 0) > 0, `${tally.counts["bench/joint_states"] ?? 0} samples on bench/joint_states in 5 s`);
  p.set("fragmentation", tally.largest > 65535, `largest sample ${tally.largest} bytes, ${session.stats.messagesReassembled} reassembled from ${session.stats.fragmentsReceived} fragments`);
  const tokens = await session.livelinessGet("@ros2_lv/**", 10000);
  p.set("liveliness_query_under_load", tokens.length > 0, `${tokens.length} tokens answered while the streams run`);
  const before = tally.counts["bench/joint_states"] ?? 0;
  await sleep(3000);
  const after = tally.counts["bench/joint_states"] ?? 0;
  p.set("subscribe_after_liveliness_query", after > before, `${after - before} samples on bench/joint_states in the 3 s after the second query`);
  p.finish();
}

main().catch((e: unknown) => {
  recorder.error = String(e);
});
