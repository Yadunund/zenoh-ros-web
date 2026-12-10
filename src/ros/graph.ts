// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The ROS graph as rmw_zenoh publishes it: every node, publisher, subscription, service server and
// service client holds a liveliness token (liveliness.ts). The cache follows the tokens of a domain
// the way rmw_zenoh_cpp's graph_cache does, and lists nodes, topics, services and actions from them.
// Entities of this process are added directly: a router does not echo a session's own tokens back.

import type { LivelinessEvent, Transport } from "../zenoh/index.js";
import { domainTokens, entityGid, parseEntity, type Entity } from "./liveliness.js";
import { rosTypeName } from "./names.js";
import { fromRmwQos, type QosProfile } from "./qos.js";

/** A node in the graph. */
export interface GraphNode {
  /** The node name, without namespace. */
  name: string;
  /** The absolute namespace; `/` is the root. */
  namespace: string;
  /** `/ns/name`. */
  fullName: string;
  /** The security enclave; `/` when there is none. */
  enclave: string;
  /** The Zenoh id of the session the node lives in, as hex. */
  zid: string;
}

/** A publisher, subscription, service server or service client. */
export interface GraphEndpoint {
  /** What the endpoint is. */
  kind: "publisher" | "subscription" | "server" | "client";
  /** Fully qualified name of the node that owns it. */
  node: string;
  /** ROS type name (`pkg/msg/Name`, `pkg/srv/Name`). */
  type: string;
  /** The `RIHS01_<hex>` hash of the endpoint's type. */
  typeHash: string;
  /** The QoS the endpoint declared. */
  qos: QosProfile;
  /** True for entities of this process. */
  local: boolean;
  /** The endpoint's GID, as it appears in the attachment of its samples. */
  gid: Uint8Array;
}

/** A topic in the graph. */
export interface GraphTopic {
  /** The fully qualified topic name. */
  name: string;
  /** The ROS types the endpoints of the topic declare. */
  types: string[];
  /** The number of publishers. */
  publishers: number;
  /** The number of subscriptions. */
  subscriptions: number;
}

/** A service in the graph. */
export interface GraphService {
  /** The fully qualified service name. */
  name: string;
  /** The ROS types the endpoints declare. */
  types: string[];
  /** The number of servers. */
  servers: number;
  /** The number of clients. */
  clients: number;
}

/** An action in the graph. */
export interface GraphAction {
  /** The fully qualified action name. */
  name: string;
  /** `pkg/action/Name`. */
  types: string[];
  /** The number of servers of the action's `send_goal` service. */
  servers: number;
  /** The number of clients of the action's `send_goal` service. */
  clients: number;
}

/** A change of the graph. */
export interface GraphEvent {
  /** `alive` when an entity appeared, `dropped` when it vanished. */
  type: "alive" | "dropped";
  /** The entity that appeared or vanished. */
  entity: Entity;
}

const SEND_GOAL = "/_action/send_goal";

const nodeFullName = (e: Entity): string => (e.node.namespace === "/" ? "" : e.node.namespace) + "/" + e.node.name;

/** The ROS graph of a domain, built from the liveliness tokens of rmw_zenoh entities: nodes, topics, services, actions and the endpoints behind them. */
export class Graph {
  private readonly entities = new Map<string, Entity>();
  private readonly local = new Set<string>();
  private readonly listeners = new Set<(event: GraphEvent) => void>();
  private sub: { undeclare(): void } | undefined;
  private started = false;
  private _ready: Promise<void> | undefined;

  /** Creates a graph on a transport; `Node` users reach it through `node.graph`. */
  constructor(
    private readonly transport: Transport,
    /** The ROS domain id the graph follows. */
    readonly domain: number,
    private readonly onError: (e: Error) => void = () => undefined,
  ) {}

  /**
   * Starts following the domain's tokens (once). Resolves when the tokens alive at that moment are
   * in the cache; later changes arrive as events.
   */
  get ready(): Promise<void> {
    if (!this._ready) this._ready = this.start();
    return this._ready;
  }

  private start(): Promise<void> {
    this.started = true;
    const pattern = domainTokens(this.domain);
    this.sub = this.transport.livelinessSubscribe(pattern, (e) => this.onLiveliness(e), true);
    return this.transport.livelinessGet(pattern, 5000).then(
      (keys) => {
        for (const k of keys) this.put(k, false);
      },
      (e: unknown) => this.onError(e instanceof Error ? e : new Error(String(e))),
    );
  }

  /** Stops following the tokens. */
  close(): void {
    this.sub?.undeclare();
    this.sub = undefined;
    this.listeners.clear();
    this.started = false;
  }

  private onLiveliness(e: LivelinessEvent): void {
    if (e.kind === "alive") this.put(e.keyexpr, false);
    else this.remove(e.keyexpr, false);
  }

  private put(keyexpr: string, local: boolean): void {
    if (this.entities.has(keyexpr)) {
      if (local) this.local.add(keyexpr);
      return;
    }
    const entity = parseEntity(keyexpr);
    if (!entity) return;
    this.entities.set(keyexpr, entity);
    if (local) this.local.add(keyexpr);
    this.emit({ type: "alive", entity });
  }

  private remove(keyexpr: string, local: boolean): void {
    const entity = this.entities.get(keyexpr);
    if (!entity) return;
    if (!local && this.local.has(keyexpr)) return;
    this.entities.delete(keyexpr);
    this.local.delete(keyexpr);
    this.emit({ type: "dropped", entity });
  }

  private emit(event: GraphEvent): void {
    for (const l of [...this.listeners]) {
      try {
        l(event);
      } catch (e) {
        this.onError(e instanceof Error ? e : new Error(String(e)));
      }
    }
  }

  /** Records an entity of this process. */
  addLocal(keyexpr: string): void {
    this.put(keyexpr, true);
  }

  /** Forgets an entity of this process. */
  removeLocal(keyexpr: string): void {
    this.remove(keyexpr, true);
  }

  /** Reports entities appearing and disappearing; returns a function that stops the reports. */
  onChange(listener: (event: GraphEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Every entity token alive in the domain. */
  allEntities(): Entity[] {
    return [...this.entities.values()];
  }

  /** The nodes alive in the domain, sorted by full name. */
  nodes(): GraphNode[] {
    const out: GraphNode[] = [];
    for (const e of this.entities.values()) {
      if (e.kind !== "NN") continue;
      out.push({ name: e.node.name, namespace: e.node.namespace, fullName: nodeFullName(e), enclave: e.node.enclave, zid: e.zid });
    }
    return out.sort((a, b) => (a.fullName < b.fullName ? -1 : a.fullName > b.fullName ? 1 : 0));
  }

  /** The topics that have a publisher or a subscription, with their types and endpoint counts, sorted by name. */
  topics(): GraphTopic[] {
    const map = new Map<string, { types: Set<string>; publishers: number; subscriptions: number }>();
    for (const e of this.entities.values()) {
      if ((e.kind !== "MP" && e.kind !== "MS") || !e.topic) continue;
      let t = map.get(e.topic.name);
      if (!t) map.set(e.topic.name, (t = { types: new Set(), publishers: 0, subscriptions: 0 }));
      t.types.add(rosTypeName(e.topic.type));
      if (e.kind === "MP") t.publishers++;
      else t.subscriptions++;
    }
    return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, t]) => ({ name, types: [...t.types].sort(), publishers: t.publishers, subscriptions: t.subscriptions }));
  }

  private serviceMap(): Map<string, { types: Set<string>; servers: number; clients: number }> {
    const map = new Map<string, { types: Set<string>; servers: number; clients: number }>();
    for (const e of this.entities.values()) {
      if ((e.kind !== "SS" && e.kind !== "SC") || !e.topic) continue;
      let s = map.get(e.topic.name);
      if (!s) map.set(e.topic.name, (s = { types: new Set(), servers: 0, clients: 0 }));
      s.types.add(rosTypeName(e.topic.type));
      if (e.kind === "SS") s.servers++;
      else s.clients++;
    }
    return map;
  }

  /** Services with at least one server, as `ros2 service list` shows them (action services included). */
  services(): GraphService[] {
    return [...this.serviceMap().entries()]
      .filter(([, s]) => s.servers > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, s]) => ({ name, types: [...s.types].sort(), servers: s.servers, clients: s.clients }));
  }

  /**
   * Actions, derived as `ros2 action list` does: an action `/a` of type `pkg/action/T` is the pair of
   * service `/a/_action/send_goal` and type `pkg/action/T_SendGoal`.
   */
  actions(): GraphAction[] {
    const out: GraphAction[] = [];
    for (const [name, s] of this.serviceMap()) {
      if (!name.endsWith(SEND_GOAL)) continue;
      const types = [...s.types].filter((t) => /\/action\/.+_SendGoal$/.test(t)).map((t) => t.slice(0, -"_SendGoal".length));
      if (types.length === 0) continue;
      out.push({ name: name.slice(0, -SEND_GOAL.length) || "/", types: types.sort(), servers: s.servers, clients: s.clients });
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  private endpoints(kind: Entity["kind"], name: string): GraphEndpoint[] {
    const out: GraphEndpoint[] = [];
    for (const e of this.entities.values()) {
      if (e.kind !== kind || e.topic?.name !== name) continue;
      out.push({
        kind: kind === "MP" ? "publisher" : kind === "MS" ? "subscription" : kind === "SS" ? "server" : "client",
        node: nodeFullName(e),
        type: rosTypeName(e.topic.type),
        typeHash: e.topic.hash,
        qos: fromRmwQos(e.topic.qos),
        local: this.local.has(e.keyexpr),
        gid: entityGid(e),
      });
    }
    return out;
  }

  /** The publishers of a topic. */
  publishers(topic: string): GraphEndpoint[] {
    return this.endpoints("MP", topic);
  }

  /** The subscriptions of a topic. */
  subscriptions(topic: string): GraphEndpoint[] {
    return this.endpoints("MS", topic);
  }

  /** The servers of a service. */
  servers(service: string): GraphEndpoint[] {
    return this.endpoints("SS", service);
  }

  /** The clients of a service. */
  clients(service: string): GraphEndpoint[] {
    return this.endpoints("SC", service);
  }

  /** Resolves true as soon as a server of the service is alive, false after `timeoutMs`. */
  async waitForService(service: string, timeoutMs = 5000): Promise<boolean> {
    await this.ready;
    return this.waitFor(() => this.servers(service).length > 0, timeoutMs);
  }

  /** Resolves true as soon as the condition holds (checked now and on every graph change), false after `timeoutMs`. */
  waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
    if (condition()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (v: boolean): void => {
        clearTimeout(timer);
        off();
        resolve(v);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      const off = this.onChange(() => {
        if (condition()) done(true);
      });
    });
  }

  /** True once the graph has started following the domain's tokens. */
  get isStarted(): boolean {
    return this.started;
  }
}
