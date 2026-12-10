// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The model of the Route Tool panel of nav2_rviz_plugins (route_tool.cpp): a route graph that is
// loaded from and saved to GeoJSON, edited by id (add, move, reconnect, remove nodes and edges),
// published as markers on `route_graph` (reliable, transient local, keep last 1) after every change,
// and the points published on `clicked_point`, which the panel copies into its position fields.

import { QoS, type Node, type RosPublisher, type RosSubscription, type StandardMessages } from "../ros/index.js";
import { RouteGraph, routeGraphMarkers } from "./route-graph.js";

/** Options of `RouteToolModel`. */
export interface RouteToolOptions {
  /** The marker topic; default `route_graph`. */
  topic?: string;
  /** The frame of the graph; default `map`, as the panel. */
  frame?: string;
  /** The topic of clicked points; default `clicked_point`. Null subscribes to none. */
  clickedPointTopic?: string | null;
}

/** The Route Tool panel's model. */
export class RouteToolModel {
  private graphValue = new RouteGraph();
  private readonly publisher: RosPublisher<unknown>;
  private readonly clicked: RosSubscription | null;
  private readonly listeners = new Set<(graph: RouteGraph) => void>();
  private readonly pointListeners = new Set<(p: { x: number; y: number }) => void>();

  /** Creates the marker publisher and the clicked-point subscription on `node`. */
  constructor(
    node: Node,
    private readonly options: RouteToolOptions = {},
  ) {
    this.publisher = node.createPublisher<unknown>(options.topic ?? "route_graph", "visualization_msgs/msg/MarkerArray", { qos: QoS.transientLocal });
    this.clicked =
      options.clickedPointTopic === null
        ? null
        : node.createSubscription<StandardMessages["geometry_msgs/msg/PointStamped"]>(options.clickedPointTopic ?? "clicked_point", "geometry_msgs/msg/PointStamped", (m) => {
            for (const l of this.pointListeners) l({ x: m.point.x, y: m.point.y });
          });
  }

  /** The graph. Change it through the methods of this model, which publish the markers. */
  get graph(): RouteGraph {
    return this.graphValue;
  }

  /** Reports every change of the graph; returns a function that stops the reports. */
  onChange(listener: (graph: RouteGraph) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Reports each clicked point; returns a function that stops the reports. */
  onClickedPoint(listener: (p: { x: number; y: number }) => void): () => void {
    this.pointListeners.add(listener);
    return () => this.pointListeners.delete(listener);
  }

  /** Publishes the markers of the graph and reports the change. */
  publish(): void {
    this.publisher.publish(routeGraphMarkers(this.graphValue, this.options.frame ?? "map"));
    for (const l of this.listeners) l(this.graphValue);
  }

  /** Replaces the graph with a GeoJSON file's; throws on a malformed file, leaving the graph as it was. */
  load(text: string): void {
    this.graphValue = RouteGraph.fromGeoJson(text);
    this.publish();
  }

  /** The GeoJSON file of the graph. */
  save(): string {
    return this.graphValue.toGeoJson();
  }

  /** Adds a node; returns its id. */
  addNode(x: number, y: number): number {
    const id = this.graphValue.addNode(x, y, this.options.frame ?? "map");
    this.publish();
    return id;
  }

  /** Adds an edge between two nodes; returns its id, or null when a node does not exist. */
  addEdge(start: number, end: number): number | null {
    const id = this.graphValue.addEdge(start, end);
    if (id !== null) this.publish();
    return id;
  }

  /** Moves a node; false when it does not exist. */
  moveNode(id: number, x: number, y: number): boolean {
    const ok = this.graphValue.moveNode(id, x, y);
    if (ok) this.publish();
    return ok;
  }

  /** Reconnects an edge; false when the edge or a node does not exist. */
  reconnectEdge(id: number, start: number, end: number): boolean {
    const ok = this.graphValue.reconnectEdge(id, start, end);
    if (ok) this.publish();
    return ok;
  }

  /** Removes a node and its edges; false when it does not exist. */
  removeNode(id: number): boolean {
    const ok = this.graphValue.removeNode(id);
    if (ok) this.publish();
    return ok;
  }

  /** Removes an edge; false when it does not exist. */
  removeEdge(id: number): boolean {
    const ok = this.graphValue.removeEdge(id);
    if (ok) this.publish();
    return ok;
  }

  /** Withdraws the publisher and the subscription. */
  close(): void {
    this.publisher.close();
    this.clicked?.close();
    this.listeners.clear();
    this.pointListeners.clear();
  }
}
