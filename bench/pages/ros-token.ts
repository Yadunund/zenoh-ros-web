// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Declares the liveliness tokens of a ROS 2 node with subscriptions (rmw_zenoh's graph convention),
// so that publishers discover the session as a ROS subscriber. A subscription's type, type hash and
// QoS are copied from the publisher's own token.

import type { Session } from "../../src/zenoh/index.js";

const NODE_NAME = "zenoh_web";

/** The hex form rmw_zenoh puts in key expressions: the id's bytes in reverse order. */
export function zidHex(zid: Uint8Array): string {
  return Array.from(zid, (b) => b.toString(16).padStart(2, "0"))
    .reverse()
    .join("");
}

let nextEntity = 1;

/**
 * Declares the node token once and, as soon as a publisher on the topic is alive, a subscription
 * token for the topic. Returns after the liveliness subscription is sent; the token follows when the
 * publisher's own token arrives.
 */
export function declareRosSubscription(session: Session, topic: string): void {
  const mangled = "%" + topic.replaceAll("/", "%");
  const zid = zidHex(session.zid);
  if (nextEntity === 1) session.declareToken(`@ros2_lv/0/${zid}/0/0/NN/%/%/${NODE_NAME}`);
  let declared = false;
  session.livelinessSubscribe(`@ros2_lv/0/*/*/*/MP/%/%/*/${mangled}/**`, (e) => {
    if (e.kind !== "alive" || declared) return;
    declared = true;
    // @ros2_lv/<domain>/<zid>/<nid>/<eid>/MP/<enclave>/<namespace>/<node>/<topic>/<type>/<hash>/<qos>[/<backends>]
    const tail = e.keyexpr.split("/").slice(9).join("/");
    session.declareToken(`@ros2_lv/0/${zid}/0/${nextEntity++}/MS/%/%/${NODE_NAME}/${tail}`);
  });
}
