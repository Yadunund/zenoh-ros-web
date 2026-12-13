// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The page's ROS node, the samples of every station, and the state of the link.

import { Session } from "zenoh-ros-web/zenoh";
import { createNode, type Node, type RosSubscription } from "zenoh-ros-web/ros";
import { pageNow, RobotClock } from "./clock.js";
import { DESTINATION, ROUTER, ROUTES, type RouteConfig } from "./config.js";
import { findRoute, type Station } from "./route.js";
import { Line, Traffic } from "./trace.js";

export type LinkState = "connecting" | "waiting" | "live" | "lost";

/** Reads `header.stamp` from the first bytes of a CDR payload whose message starts with a Header; the rest is never touched. */
export function stampOf(p: Uint8Array): { key: string; ms: number } {
  const dv = new DataView(p.buffer, p.byteOffset, 12);
  const little = (p[1]! & 1) === 1;
  const sec = dv.getInt32(4, little);
  const nsec = dv.getUint32(8, little);
  return { key: `${sec}.${nsec}`, ms: sec * 1000 + nsec / 1e6 };
}

/** Silence on every station after which contact counts as lost. */
const SILENCE_MS = 2500;

export class Robot {
  readonly clock = new RobotClock();
  readonly lines = new Map<string, Line>();
  readonly traffic = new Map<string, Traffic>();
  node: Node | null = null;
  linkUp = false;
  /** Page time of the last sample. */
  heardAt = 0;
  attempt = 0;
  /** Publication time of the newest sample. */
  private newest = 0;
  /** True from a loss of contact until the next sample. */
  private blind = false;
  private readonly subs = new Map<string, RosSubscription>();

  constructor(private readonly onNode: (node: Node) => void, private readonly onRoute: (route: RouteConfig) => void) {}

  /** Samples this page missed on any station whose last gap is recent. */
  missed(now: number): number {
    return [...this.traffic.values()].reduce((n, t) => n + (now - t.unseenAt < 10_000 ? t.unseen : 0), 0);
  }

  /** The robot's time up to which the page can speak: samples still queued in a busy page must not look like a late robot. */
  now(): number {
    return Math.min(this.clock.now(), this.newest + 100);
  }

  get state(): LinkState {
    if (!this.linkUp) return this.heardAt ? "lost" : "connecting";
    if (!this.heardAt) return "waiting";
    return pageNow() - this.heardAt > SILENCE_MS ? "lost" : "live";
  }

  async connect(): Promise<void> {
    let session: Session;
    for (;;) {
      try {
        session = await Session.open(ROUTER);
        break;
      } catch {
        this.attempt++;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    this.linkUp = true;
    session.onState((e) => {
      this.linkUp = e.state === "open";
      this.blind ||= !this.linkUp;
      if (e.attempt) this.attempt = e.attempt;
    });
    const node = createNode(session, { name: "stringline" });
    this.node = node;
    let due = false;
    const look = (): void => {
      due = false;
      this.discover(node);
    };
    node.graph.onChange(() => {
      if (!due) setTimeout(look, 150);
      due = true;
    });
    await node.graph.ready;
    look();
    this.onNode(node);
  }

  /** Follows the graph: a route is replaced when the graph gives a different complete one, and kept while a node is missing. */
  private discover(node: Node): void {
    for (const route of ROUTES) {
      const found = findRoute(node.graph, route.origin, DESTINATION);
      if (!found) continue;
      const known = this.lines.get(route.id);
      if (known && known.stations.map((s) => s.topic).join() === found.map((s) => s.topic).join()) continue;
      this.lines.set(route.id, new Line(found));
      for (const s of found) this.follow(node, s);
      this.onRoute(route);
    }
  }

  private follow(node: Node, s: Station): void {
    if (this.subs.has(s.topic)) return;
    const traffic = new Traffic();
    this.traffic.set(s.topic, traffic);
    const sub = node.createRawSubscription(s.topic, s.type, (payload, info) => {
      const at = Number(info.sourceTimestampNs / 1000n) / 1000;
      const stamp = stampOf(payload);
      this.clock.observe(at);
      if (this.blind || (this.heardAt && pageNow() - this.heardAt > SILENCE_MS)) {
        for (const line of this.lines.values()) line.clear();
        for (const t of this.traffic.values()) t.ticks.length = 0;
        this.blind = false;
      }
      this.heardAt = pageNow();
      this.newest = Math.max(this.newest, at);
      const gap = traffic.add(at, info.sequence, info.publisherGid);
      for (const line of this.lines.values()) {
        const i = line.stations.findIndex((q) => q.topic === s.topic);
        if (i < 0) continue;
        if (gap !== null) line.miss(i, gap, at);
        line.observe(i, stamp.key, stamp.ms, at);
      }
    });
    this.subs.set(s.topic, sub);
  }
}
