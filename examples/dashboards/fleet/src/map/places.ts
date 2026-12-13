// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Named places, read from the latched layout markers: aisles as [name, centre x, centre y, half length, direction], stations as poses.

import { QoS, type Node } from "zenoh-ros-web/ros";

export const AISLES: [string, number, number, number, number][] = [];

export interface Station {
  name: string;
  kind: "charger" | "dock" | "pick";
  x: number;
  y: number;
  yaw: number;
}

export function readPlaces(node: Node, onStations: (stations: Station[]) => void): void {
  node.createSubscription(
    "/warehouse/layout",
    "visualization_msgs/msg/MarkerArray",
    (m) => {
      AISLES.length = 0;
      const stations: Station[] = [];
      for (const k of m.markers) {
        const { position: p, orientation: o } = k.pose;
        const yaw = 2 * Math.atan2(o.z, o.w);
        if (k.ns === "aisle") AISLES.push([k.text, p.x, p.y, k.scale.x / 2, Math.cos(yaw) > 0 ? 1 : -1]);
        else if (k.ns === "charger" || k.ns === "dock" || k.ns === "pick") stations.push({ name: k.text, kind: k.ns, x: p.x, y: p.y, yaw });
      }
      onStations(stations);
    },
    { qos: QoS.transientLocal },
  );
}
