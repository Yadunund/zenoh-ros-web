// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The ros layer (src/ros) on the TypeScript Zenoh client: a node with one raw subscription per
// stream. The subscription declares the node and subscription liveliness tokens itself, so no ROS
// sink runs. The handler's first line is the callback stage; the payload is then decoded by the ros
// layer's own codecs (src/cdr), which is the decoded stage. The Zenoh session reports the receive
// stages of each sample (`Sample.timing`); a forwarding transport hands them to the handler.

import { createContext, createNode } from "../../src/ros/index.js";
import { Session } from "../../src/zenoh/index.js";
import { stampMs } from "./cdr.js";
import { TimingTransport } from "./timing-transport.js";
import { nowMs, parseConfig, Recorder, SampleTally } from "./common.js";

const ROS_TYPES = {
  joint_state: "sensor_msgs/msg/JointState",
  pointcloud: "sensor_msgs/msg/PointCloud2",
  image: "sensor_msgs/msg/Image",
} as const;

const cfg = parseConfig();
const recorder = new Recorder(cfg.mode);
recorder.install();
const tally = new SampleTally();

async function main(): Promise<void> {
  const session = await Session.open(cfg.params.get("ws") ?? "", { onWarning: (m) => console.warn(m), timing: true });
  session.onClose((reason) => {
    recorder.error = `session closed: ${reason}`;
  });
  const transport = new TimingTransport(session);
  const context = createContext(transport, { onError: (e) => console.warn(e.message) });
  const node = createNode(context, { name: "zenoh_web" });
  for (const stream of cfg.streams) {
    const type = ROS_TYPES[stream.type];
    node.createRawSubscription(`/${stream.topic}`, type, (payload) => {
      const callbackMs = nowMs();
      const t = transport.current;
      const msg = context.types.decode<{ header: { frame_id: string } }>(type, payload);
      const decodedMs = nowMs();
      tally.add(stream.topic, payload.byteLength);
      const stamp = stampMs(payload);
      recorder.record(
        stream.topic,
        payload.byteLength,
        Number.parseInt(msg.header.frame_id, 10),
        stamp,
        callbackMs,
        decodedMs,
        decodedMs,
        t ? { first: t.firstFragmentAt, last: t.lastFragmentAt, reassembled: t.reassembledAt } : undefined,
      );
    });
  }
  recorder.ready = true;
}

main().catch((e: unknown) => {
  recorder.error = String(e);
});
