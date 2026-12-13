// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Session } from "zenoh-ros-web/zenoh";
import { createNode, type Node } from "zenoh-ros-web/ros";

export interface Link {
  /** `trying`: no session yet. `lost`: there was one and the library is reconnecting it. */
  state: "trying" | "open" | "lost";
  url: string;
  /** When the state was entered, on the performance clock. */
  at: number;
  reason: string;
  attempt: number;
}

export const ROUTER = new URLSearchParams(location.search).get("router") ?? "ws://127.0.0.1:7612";

/**
 * Opens the session, retrying until a router answers, and reports every change of the link. `Session.open` rejects when the first
 * attempt fails; once it has succeeded the session reconnects by itself and keeps its subscriptions.
 */
export async function connect(onChange: (link: Link) => void): Promise<Node> {
  const link: Link = { state: "trying", url: ROUTER, at: performance.now(), reason: "", attempt: 0 };
  onChange(link);
  for (;;) {
    try {
      const session = await Session.open(ROUTER);
      const enter = (state: Link["state"], reason = "", attempt = 0): void => {
        if (state !== link.state) link.at = performance.now();
        Object.assign(link, { state, reason, attempt });
        onChange(link);
      };
      session.onState((e) => enter(e.state === "open" ? "open" : "lost", e.reason, e.attempt));
      enter("open");
      return createNode(session, { name: "fleet_floor" });
    } catch (e) {
      link.attempt++;
      link.reason = e instanceof Error ? e.message : String(e);
      onChange(link);
      await new Promise((r) => setTimeout(r, Math.min(4000, 700 * link.attempt)));
    }
  }
}
