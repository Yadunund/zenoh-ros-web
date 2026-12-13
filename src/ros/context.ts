// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A ROS context: what the nodes of one process share on one transport and domain. In rmw_zenoh this
// is the session (rmw_context_impl_s): entity ids are unique per session, the graph cache is one per
// context, and the interface definitions are the process's. Nodes created through `createNode`
// share a context per (transport, domain); `createContext` makes one explicitly.

import type { Registry } from "../cdr/index.js";
import type { CodecMode } from "../cdr/index.js";
import type { Transport } from "../zenoh/index.js";
import { gidHex } from "./attachment.js";
import { Graph } from "./graph.js";
import { entityGid, makeEntity, parseEntity, topicPublisherTokens, zidHex, type Entity, type EntityKind, type NodeIdentity, type TopicIdentity } from "./liveliness.js";
import { Durability } from "./qos.js";
import type { HistoryPublisher } from "./transient-local.js";
import { RosTypes } from "./types.js";

/** Options of a context, and of the node that creates it. */
export interface RosContextOptions {
  /** ROS domain id; default 0. */
  domainId?: number;
  /** Interface definitions; default is a registry holding the bundled standard interfaces. */
  registry?: Registry;
  /** How messages are encoded and decoded; default `auto`. */
  codecMode?: CodecMode;
  /** Receives errors that have no caller: a message that fails to decode, a failed history query. Default: console.warn. */
  onError?: (e: Error) => void;
}

/** An entity's token and ids, held until `release`. */
export interface DeclaredEntity {
  entity: Entity;
  release(): void;
}

/** What the nodes of one transport and domain share: entity ids, the graph, the interface definitions and the codecs. */
export class RosContext {
  /** The ROS domain id. */
  readonly domainId: number;
  /** The interface definitions, codecs and type hashes of the context. */
  readonly types: RosTypes;
  /** Receives errors that have no caller. */
  readonly onError: (e: Error) => void;
  private nextId = 0;
  private readonly _graph: Graph;
  private readonly closers = new Set<() => void>();

  /** Creates a context; `createContext` and `sharedContext` are the usual way. */
  constructor(
    /** The transport the context talks through. */
    readonly transport: Transport,
    opts: RosContextOptions = {},
  ) {
    this.domainId = opts.domainId ?? 0;
    this.types = new RosTypes(opts.registry, opts.codecMode);
    this.onError = opts.onError ?? ((e) => console.warn(`zenoh-ros-web: ${e.message}`));
    this._graph = new Graph(transport, this.domainId, this.onError);
  }

  /** The registry of interface definitions. */
  get registry(): Registry {
    return this.types.registry;
  }

  /** Our Zenoh id in the form key expressions use. */
  get zid(): string {
    return zidHex(this.transport.zid);
  }

  /** The next entity id; node, publisher, subscription, service and client ids share one counter per context. */
  nextEntityId(): number {
    return this.nextId++;
  }

  /** The graph of the domain. The first access starts following the liveliness tokens. */
  get graph(): Graph {
    void this._graph.ready;
    return this._graph;
  }

  /** Registers a message definition (`.msg` text) under a full name such as `my_pkg/msg/Thing`. */
  registerMessage(name: string, text: string): void {
    this.registry.addMessage(name, text);
    this.types.invalidate();
  }

  /** Registers a service (`.srv` text), which defines `<name>_Request` and `<name>_Response` as well. */
  registerService(name: string, text: string): void {
    this.registry.addService(name, text);
    this.types.invalidate();
  }

  /** Registers an action (`.action` text), with its goal, result, feedback and the services around them. */
  registerAction(name: string, text: string): void {
    this.registry.addAction(name, text);
    this.types.invalidate();
  }

  /** Registers definitions keyed by full name; the kind in the name (`msg`, `srv`, `action`) says which parser reads the text. */
  registerDefinitions(definitions: Readonly<Record<string, string>>): void {
    this.registry.addDefinitions(definitions);
    this.types.invalidate();
  }

  /** Declares the liveliness token of an entity and records it in the graph. */
  declareEntity(kind: EntityKind, node: NodeIdentity, nid: string, topic?: TopicIdentity, id?: string): DeclaredEntity {
    const entity = makeEntity({ kind, zid: this.zid, nid, id: id ?? String(this.nextEntityId()), node, ...(topic ? { topic } : {}) });
    const token = this.transport.declareToken(entity.keyexpr);
    this._graph.addLocal(entity.keyexpr);
    return {
      entity,
      release: () => {
        token.undeclare();
        this._graph.removeLocal(entity.keyexpr);
      },
    };
  }

  /** The transient-local publishers of a topic alive now, with the number of samples each keeps. */
  async transientLocalPublishers(topic: string): Promise<HistoryPublisher[]> {
    const tokens = await this.transport.livelinessGet(topicPublisherTokens(this.domainId, topic));
    const out: HistoryPublisher[] = [];
    for (const token of tokens) {
      const entity = parseEntity(token);
      if (entity?.topic?.qos.durability === Durability.TransientLocal) out.push({ gid: gidHex(entityGid(entity)), depth: entity.topic.qos.depth });
    }
    return out;
  }

  /** Registers something to stop when the context closes. */
  onClose(closer: () => void): () => void {
    this.closers.add(closer);
    return () => this.closers.delete(closer);
  }

  /** Closes every node, publisher, subscription and client of the context; the transport stays open. */
  close(): void {
    for (const c of [...this.closers]) c();
    this.closers.clear();
    this._graph.close();
  }
}

const contexts = new WeakMap<Transport, Map<number, RosContext>>();

/** Creates a context on a transport. */
export function createContext(transport: Transport, opts: RosContextOptions = {}): RosContext {
  return new RosContext(transport, opts);
}

/**
 * The context the nodes of a transport and domain share. It is created on first use and kept for as
 * long as the transport lives; `opts` apply to that first use only.
 */
export function sharedContext(transport: Transport, opts: RosContextOptions = {}): RosContext {
  const domain = opts.domainId ?? 0;
  let byDomain = contexts.get(transport);
  if (!byDomain) contexts.set(transport, (byDomain = new Map()));
  let ctx = byDomain.get(domain);
  if (!ctx) byDomain.set(domain, (ctx = new RosContext(transport, opts)));
  return ctx;
}
