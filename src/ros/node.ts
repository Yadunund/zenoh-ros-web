// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A ROS node as rmw_zenoh_cpp makes it (rmw_node_data.cpp): a node liveliness token (NN) under which
// the node's publishers, subscriptions and clients declare their own tokens. Nothing is global: any
// number of nodes can share a transport, each with its own name.

import type { Transport } from "../zenoh/index.js";
import { ActionClient, type ActionClientOptions } from "./action-client.js";
import { ServiceClient, type ClientOptions } from "./client.js";
import { RosContext, sharedContext, type DeclaredEntity, type RosContextOptions } from "./context.js";
import type { NodeIdentity } from "./liveliness.js";
import { expandName, normalizeNamespace } from "./names.js";
import { RosPublisher, type PublisherOptions } from "./publisher.js";
import type { StandardActions, StandardMessages, StandardServices } from "./standard-types.js";
import { RosSubscription, type MessageHandler, type RawHandler, type SubscriptionOptions } from "./subscription.js";

/** Options of `createNode`. */
export interface NodeOptions extends RosContextOptions {
  /** Node name, without namespace. */
  name: string;
  /** Node namespace; default `/`. */
  namespace?: string;
  /** Security enclave; default `/` (none). */
  enclave?: string;
}

type Loose = Record<string, unknown>;

/** A ROS 2 node: it appears in the graph and creates publishers, subscriptions, service clients and action clients. Create it with `createNode`. */
export class Node {
  /** The context the node belongs to. */
  readonly context: RosContext;
  /** The node name, without namespace. */
  readonly name: string;
  /** Absolute namespace; `/` is the root. */
  readonly namespace: string;
  /** The identity the node's token carries. */
  readonly identity: NodeIdentity;
  private readonly nid: string;
  private readonly declared: DeclaredEntity;
  private readonly children = new Set<{ close(): void }>();
  private closed = false;
  private readonly unregister: () => void;

  /** Creates the node in a context; `createNode` is the usual way. */
  constructor(context: RosContext, opts: Pick<NodeOptions, "name" | "namespace" | "enclave">) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(opts.name)) throw new Error(`invalid node name "${opts.name}"`);
    this.context = context;
    this.name = opts.name;
    this.namespace = normalizeNamespace(opts.namespace ?? "/");
    this.identity = { domain: context.domainId, namespace: this.namespace, name: this.name, enclave: opts.enclave ?? "/" };
    const id = String(context.nextEntityId());
    this.nid = id;
    this.declared = context.declareEntity("NN", this.identity, id, undefined, id);
    this.unregister = context.onClose(() => this.close());
  }

  /** `/ns/name`. */
  get fullName(): string {
    return (this.namespace === "/" ? "" : this.namespace) + "/" + this.name;
  }

  /** The ROS graph of the node's domain. */
  get graph(): RosContext["graph"] {
    return this.context.graph;
  }

  private qualify(name: string): string {
    return expandName(name, this.namespace, this.name);
  }

  private track<C extends { close(): void }>(child: C): C {
    this.children.add(child);
    const close = child.close.bind(child);
    child.close = () => {
      this.children.delete(child);
      close();
    };
    return child;
  }

  /** Publishes on a topic. The message type is inferred for the bundled types. */
  createPublisher<K extends keyof StandardMessages>(topic: string, type: K, opts?: PublisherOptions): RosPublisher<StandardMessages[K]>;
  /** Publishes a custom type registered with `registerMessage`; the message type is loose. */
  createPublisher<T = Loose>(topic: string, type: string, opts?: PublisherOptions): RosPublisher<T>;
  createPublisher(topic: string, type: string, opts?: PublisherOptions): RosPublisher<unknown> {
    return this.track(new RosPublisher<unknown>(this.context, this.identity, this.nid, this.qualify(topic), type, opts));
  }

  /** Subscribes to a topic; the handler receives the decoded message and its info. */
  createSubscription<K extends keyof StandardMessages>(topic: string, type: K, handler: MessageHandler<StandardMessages[K]>, opts?: SubscriptionOptions): RosSubscription;
  createSubscription<T = Loose>(topic: string, type: string, handler: MessageHandler<T>, opts?: SubscriptionOptions): RosSubscription;
  createSubscription(topic: string, type: string, handler: MessageHandler<never>, opts?: SubscriptionOptions): RosSubscription {
    const types = this.context.types;
    const decode = (payload: Uint8Array, info: Parameters<RawHandler>[1]): void => (handler as MessageHandler<unknown>)(types.decode(type, payload), info);
    return this.track(new RosSubscription(this.context, this.identity, this.nid, this.qualify(topic), type, decode, opts));
  }

  /**
   * Subscribes without decoding: the handler receives the CDR payload (with its 4-byte header) as a
   * view of the received buffer, valid only until the handler returns unless it copies it out.
   */
  createRawSubscription(topic: string, type: string, handler: RawHandler, opts?: SubscriptionOptions): RosSubscription {
    return this.track(new RosSubscription(this.context, this.identity, this.nid, this.qualify(topic), type, handler, opts));
  }

  /** Creates a client of a service. The request and response types are inferred for the bundled services. */
  createClient<K extends keyof StandardServices>(service: string, type: K, opts?: ClientOptions): ServiceClient<StandardServices[K]["request"], StandardServices[K]["response"]>;
  createClient<Req = Loose, Res = Loose>(service: string, type: string, opts?: ClientOptions): ServiceClient<Req, Res>;
  createClient(service: string, type: string, opts?: ClientOptions): ServiceClient<unknown, unknown> {
    return this.track(new ServiceClient<unknown, unknown>(this.context, this.identity, this.nid, this.qualify(service), type, opts));
  }

  /**
   * Creates a client of an action (`pkg/action/Name`): the goal, result and cancel services and the
   * feedback and status topics under `<name>/_action`. The goal, result and feedback types are
   * inferred for the bundled actions.
   */
  createActionClient<K extends keyof StandardActions>(name: string, type: K, opts?: ActionClientOptions): ActionClient<StandardActions[K]["goal"], StandardActions[K]["result"], StandardActions[K]["feedback"]>;
  createActionClient<Goal = Loose, Result = Loose, Feedback = Loose>(name: string, type: string, opts?: ActionClientOptions): ActionClient<Goal, Result, Feedback>;
  createActionClient(name: string, type: string, opts?: ActionClientOptions): ActionClient<unknown, unknown, unknown> {
    return this.track(new ActionClient<unknown, unknown, unknown>(this, this.qualify(name), type, opts));
  }

  /** Withdraws the node and everything created through it. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unregister();
    for (const c of [...this.children]) c.close();
    this.declared.release();
  }
}

/**
 * Creates a node. Nodes created with the same transport and domain share a context (entity ids, the
 * graph, the interface definitions); pass a `RosContext` to choose the context explicitly.
 */
export function createNode(target: Transport | RosContext, opts: NodeOptions): Node {
  const context = target instanceof RosContext ? target : sharedContext(target, opts);
  return new Node(context, opts);
}
