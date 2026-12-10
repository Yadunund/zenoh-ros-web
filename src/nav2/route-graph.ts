// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The route graph of the Route Tool panel of nav2_rviz_plugins (route_tool.cpp): nodes and directed
// edges of a nav2_route graph, read from and written to its GeoJSON file (the format of nav2_route's
// GeoJsonGraphFileLoader and GeoJsonGraphFileSaver), edited by id, and drawn as the MarkerArray
// nav2_route::utils::toMsg makes (red node spheres, green edge lines, id labels).

/** A node of the graph. */
export interface RouteNode {
  /** The node id. */
  id: number;
  /** Metres, in `frame` (the panel works in `map`). */
  x: number;
  /** Metres. */
  y: number;
  /** The frame the file names for the node; empty when it names none. */
  frame: string;
  /** `metadata` of the file, kept as read. */
  metadata?: unknown;
  /** `operations` of the file, kept as read. */
  operations?: unknown;
}

/** A directed edge. */
export interface RouteEdge {
  /** The edge id. */
  id: number;
  /** The id of the node it starts at. */
  start: number;
  /** The id of the node it ends at. */
  end: number;
  /** The edge's cost; 0 when the file gives none. */
  cost: number;
  /** Whether a cost function may override the cost. */
  overridable: boolean;
  /** `metadata` of the file, kept as read. */
  metadata?: unknown;
  /** `operations` of the file, kept as read. */
  operations?: unknown;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A route graph: nodes and edges by id. Ids of new nodes and edges come from one counter, as in the panel. */
export class RouteGraph {
  private readonly nodeMap = new Map<number, RouteNode>();
  private readonly edgeMap = new Map<number, RouteEdge>();
  private nextId = 0;

  /** The nodes, in insertion order. */
  get nodes(): RouteNode[] {
    return [...this.nodeMap.values()];
  }

  /** The edges, in insertion order. */
  get edges(): RouteEdge[] {
    return [...this.edgeMap.values()];
  }

  /** The node with `id`. */
  node(id: number): RouteNode | undefined {
    return this.nodeMap.get(id);
  }

  /** The edge with `id`. */
  edge(id: number): RouteEdge | undefined {
    return this.edgeMap.get(id);
  }

  /** The id the next node or edge gets. */
  get nextFreeId(): number {
    return this.nextId;
  }

  /**
   * Reads a GeoJSON graph file: `Point` features are nodes (`properties.id`, `properties.frame`, the coordinates),
   * `MultiLineString` and `LineString` features are edges (`properties.id`, `startid`, `endid`, `cost`, `overridable`).
   * Throws on a repeated node id or an edge to a missing node, as the loader does.
   */
  static fromGeoJson(text: string): RouteGraph {
    const doc: unknown = JSON.parse(text);
    const features = isObj(doc) ? doc["features"] : undefined;
    if (!Array.isArray(features)) throw new Error("route graph: the file has no features");
    const g = new RouteGraph();
    const edges: Obj[] = [];
    for (const f of features) {
      if (!isObj(f) || !isObj(f["geometry"]) || !isObj(f["properties"])) continue;
      const type = f["geometry"]["type"];
      if (type === "Point") {
        const p = f["properties"];
        const id = Number(p["id"]);
        if (g.nodeMap.has(id)) throw new Error(`route graph: node id ${id} is repeated, node ids must be unique`);
        const c = f["geometry"]["coordinates"];
        if (!Array.isArray(c) || c.length < 2) throw new Error(`route graph: node ${id} has no coordinates`);
        g.nodeMap.set(id, { id, x: Number(c[0]), y: Number(c[1]), frame: typeof p["frame"] === "string" ? p["frame"] : "", ...extras(p) });
      } else if (type === "MultiLineString" || type === "LineString") edges.push(f["properties"]);
    }
    for (const p of edges) {
      const id = Number(p["id"]);
      const start = Number(p["startid"]);
      const end = Number(p["endid"]);
      if (!g.nodeMap.has(start)) throw new Error(`route graph: start id ${start} does not exist for edge id ${id}`);
      if (!g.nodeMap.has(end)) throw new Error(`route graph: end id ${end} does not exist for edge id ${id}`);
      g.edgeMap.set(id, { id, start, end, cost: typeof p["cost"] === "number" ? p["cost"] : 0, overridable: p["overridable"] === true, ...extras(p) });
    }
    const ids = [...g.nodeMap.keys(), ...g.edgeMap.keys()];
    g.nextId = ids.length === 0 ? 0 : Math.max(...ids) + 1;
    return g;
  }

  /** The GeoJSON file of the graph, as the saver writes it (edges carry no coordinates). */
  toGeoJson(): string {
    const features: Obj[] = [];
    for (const n of this.nodeMap.values()) {
      features.push({ type: "Feature", geometry: { type: "Point", coordinates: [n.x, n.y] }, properties: { id: n.id, frame: n.frame, ...extrasOut(n) } });
    }
    for (const e of this.edgeMap.values()) {
      features.push({ type: "Feature", geometry: { type: "MultiLineString" }, properties: { id: e.id, startid: e.start, endid: e.end, ...extrasOut(e), cost: e.cost, overridable: e.overridable } });
    }
    const doc = { type: "FeatureCollection", name: "graph", crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::3857" } }, features };
    return `${JSON.stringify(doc, null, 4)}\n`;
  }

  /** Adds a node at (`x`, `y`) of `map`; returns its id. */
  addNode(x: number, y: number, frame = "map"): number {
    const id = this.nextId++;
    this.nodeMap.set(id, { id, x, y, frame });
    return id;
  }

  /** Adds an edge from node `start` to node `end`; returns its id, or null when a node does not exist. */
  addEdge(start: number, end: number): number | null {
    if (!this.nodeMap.has(start) || !this.nodeMap.has(end)) return null;
    const id = this.nextId++;
    this.edgeMap.set(id, { id, start, end, cost: 0, overridable: false });
    return id;
  }

  /** Moves a node; false when it does not exist. */
  moveNode(id: number, x: number, y: number): boolean {
    const n = this.nodeMap.get(id);
    if (!n) return false;
    n.x = x;
    n.y = y;
    return true;
  }

  /** Connects an edge to other nodes, keeping its id; false when the edge or a node does not exist. */
  reconnectEdge(id: number, start: number, end: number): boolean {
    const e = this.edgeMap.get(id);
    if (!e || !this.nodeMap.has(start) || !this.nodeMap.has(end)) return false;
    e.start = start;
    e.end = end;
    return true;
  }

  /** Removes a node and every edge into or out of it; false when it does not exist. */
  removeNode(id: number): boolean {
    if (!this.nodeMap.delete(id)) return false;
    for (const [eid, e] of this.edgeMap) if (e.start === id || e.end === id) this.edgeMap.delete(eid);
    return true;
  }

  /** Removes an edge; false when it does not exist. */
  removeEdge(id: number): boolean {
    return this.edgeMap.delete(id);
  }
}

function extras(p: Obj): { metadata?: unknown; operations?: unknown } {
  return { ...(p["metadata"] !== undefined ? { metadata: p["metadata"] } : {}), ...(p["operations"] !== undefined ? { operations: p["operations"] } : {}) };
}

function extrasOut(x: { metadata?: unknown; operations?: unknown }): Obj {
  return { ...(x.metadata !== undefined ? { metadata: x.metadata } : {}), ...(x.operations !== undefined ? { operations: x.operations } : {}) };
}

/** A `visualization_msgs/MarkerArray` as a publisher takes it. */
export interface MarkerArrayMessage {
  /** The markers, each a `visualization_msgs/Marker` with the fields it sets. */
  markers: Record<string, unknown>[];
}

const SPHERE_LIST = 7;
const LINE_LIST = 5;
const TEXT_VIEW_FACING = 9;

/**
 * The `visualization_msgs/MarkerArray` of a graph as nav2_route's `toMsg` makes it: a label per node (namespace
 * `route_graph_node_ids`, red) and per edge (`route_graph_edge_ids`, green, beside the edge's middle, offset by
 * direction so the two edges of a pair do not overlap), then all edges as one line list (`route_graph_edges`,
 * green, half transparent) and all nodes as one sphere list (`route_graph_nodes`, red).
 */
export function routeGraphMarkers(graph: RouteGraph, frame = "map", stamp = { sec: 0, nanosec: 0 }): MarkerArrayMessage {
  const header = { stamp, frame_id: frame };
  const markers: Record<string, unknown>[] = [];
  const nodePoints: { x: number; y: number; z: number }[] = [];
  const edgePoints: { x: number; y: number; z: number }[] = [];
  const identity = { x: 0, y: 0, z: 0, w: 1 };
  let nodeLabel = 0;
  let edgeLabel = 0;
  const outgoing = new Map<number, RouteEdge[]>();
  for (const e of graph.edges) {
    const list = outgoing.get(e.start);
    if (list) list.push(e);
    else outgoing.set(e.start, [e]);
  }
  for (const n of graph.nodes) {
    nodePoints.push({ x: n.x, y: n.y, z: 0 });
    markers.push({ header, ns: "route_graph_node_ids", id: ++nodeLabel, type: TEXT_VIEW_FACING, action: 0, pose: { position: { x: n.x + 0.07, y: n.y, z: 0 }, orientation: identity }, scale: { x: 0.1, y: 0.1, z: 0.1 }, color: { r: 1, g: 0, b: 0, a: 1 }, text: String(n.id) });
    for (const e of outgoing.get(n.id) ?? []) {
      const end = graph.node(e.end);
      if (!end) continue;
      edgePoints.push({ x: n.x, y: n.y, z: 0 }, { x: end.x, y: end.y, z: 0 });
      const dy = n.id > end.id ? 0.05 : -0.05;
      markers.push({
        header,
        ns: "route_graph_edge_ids",
        id: ++edgeLabel,
        type: TEXT_VIEW_FACING,
        action: 0,
        pose: { position: { x: n.x + (end.x - n.x) / 2 + 0.07, y: n.y + (end.y - n.y) / 2 + dy, z: 0 }, orientation: identity },
        scale: { x: 0.1, y: 0.1, z: 0.1 },
        color: { r: 0, g: 1, b: 0, a: 1 },
        text: String(e.id),
      });
    }
  }
  markers.push(
    { header, ns: "route_graph_edges", id: 0, type: LINE_LIST, action: 0, pose: { position: { x: 0, y: 0, z: 0 }, orientation: identity }, scale: { x: 0.05, y: 0, z: 0 }, color: { r: 0, g: 1, b: 0, a: 0.5 }, points: edgePoints },
    { header, ns: "route_graph_nodes", id: 0, type: SPHERE_LIST, action: 0, pose: { position: { x: 0, y: 0, z: 0 }, orientation: identity }, scale: { x: 0.1, y: 0.1, z: 0.1 }, color: { r: 1, g: 0, b: 0, a: 1 }, points: nodePoints },
  );
  return { markers };
}
