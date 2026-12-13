// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Finds the stations between two topics by walking the ROS graph: topic, its subscribers, the topics they publish, and so on.

import type { Graph } from "zenoh-ros-web/ros";

export interface Station {
  topic: string;
  type: string;
  /** The node that publishes the topic. */
  node: string;
}

/** The shortest chain of topics from `origin` to `destination`, or null while the graph does not connect them. */
export function findRoute(graph: Graph, origin: string, destination: string): Station[] | null {
  const published = new Map<string, Station[]>();
  for (const t of graph.topics())
    for (const p of graph.publishers(t.name)) {
      if (p.local) continue;
      const list = published.get(p.node) ?? [];
      list.push({ topic: t.name, type: p.type, node: p.node });
      published.set(p.node, list);
    }
  const first = graph.publishers(origin).find((p) => !p.local);
  if (!first) return null;
  const start: Station = { topic: origin, type: first.type, node: first.node };
  const from = new Map<string, Station | null>([[origin, null]]);
  const queue = [start];
  for (let at = queue.shift(); at; at = queue.shift()) {
    if (at.topic === destination) {
      const path: Station[] = [];
      for (let s: Station | null | undefined = at; s; s = from.get(s.topic)) path.unshift(s);
      return path;
    }
    for (const sub of graph.subscriptions(at.topic)) {
      if (sub.local) continue;
      for (const next of published.get(sub.node) ?? [])
        if (!from.has(next.topic)) {
          from.set(next.topic, at);
          queue.push(next);
        }
    }
  }
  return null;
}

/** Topics somebody waits for and nobody publishes: where a chain is likely broken. */
export const unserved = (graph: Graph): string[] =>
  graph
    .topics()
    .filter((t) => graph.subscriptions(t.name).some((s) => !s.local) && !graph.publishers(t.name).some((p) => !p.local))
    .map((t) => t.name);

export const isOpen = (graph: Graph, s: Station): boolean => graph.publishers(s.topic).some((p) => !p.local);
