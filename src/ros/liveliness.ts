// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// rmw_zenoh liveliness tokens (liveliness_utils.cpp, Entity):
//
//   @ros2_lv/<domain>/<zid>/<nid>/<id>/<kind>/<enclave>/<namespace>/<node>[/<topic>/<type>/<hash>/<qos>[/<backends>]]
//
// `kind` is NN (node), MP (publisher), MS (subscription), SS (service server) or SC (service
// client). Names have `/` replaced by `%`. The GID of an entity is the XXH3 hash of its token.

import { demangleName, mangleName } from "./names.js";
import { qosFromToken, qosToToken, type RmwQos } from "./qos.js";
import { gidOf } from "./xxh3.js";

export const ADMIN_SPACE = "@ros2_lv";

/** `NN` node, `MP` publisher, `MS` subscription, `SS` service server, `SC` service client. */
export type EntityKind = "NN" | "MP" | "MS" | "SS" | "SC";

const KINDS: ReadonlySet<string> = new Set<EntityKind>(["NN", "MP", "MS", "SS", "SC"]);

/** The identity of a node. */
export interface NodeIdentity {
  /** The ROS domain id. */
  domain: number;
  /** Absolute, `/` for the root namespace. */
  namespace: string;
  /** The node name, without namespace. */
  name: string;
  /** `/` when the node has no security enclave. */
  enclave: string;
}

/** The topic or service an entity is attached to. */
export interface TopicIdentity {
  /** Fully qualified topic or service name. */
  name: string;
  /** The DDS-style type name (`pkg::msg::dds_::Name_`); services carry their name without `Request_`. */
  type: string;
  /** `RIHS01_<hex>`. */
  hash: string;
  /** The QoS the entity declared. */
  qos: RmwQos;
  /** Buffer backends (`backends:` component), present on subscriptions to topics with buffer fields. */
  backends?: Record<string, string>;
}

/** An rmw_zenoh entity (a node, publisher, subscription, service server or client) as its liveliness token describes it. */
export interface Entity {
  /** The kind of entity. */
  kind: EntityKind;
  /** The Zenoh id of the session the entity lives in, as hex. */
  zid: string;
  /** The id of the node that owns the entity. */
  nid: string;
  /** The entity's id in its session. */
  id: string;
  /** The node that owns the entity. */
  node: NodeIdentity;
  /** The topic or service of the entity; absent for a node. */
  topic?: TopicIdentity;
  /** The token key expression. */
  keyexpr: string;
}

function escapeBackend(s: string): string {
  return s.replaceAll("%", "%25").replaceAll(";", "%3B").replaceAll(":", "%3A").replaceAll("/", "%2F");
}

function unescapeBackend(s: string): string {
  return s.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function backendsComponent(backends: Record<string, string>): string {
  const names = Object.keys(backends).sort();
  return "backends:" + names.map((n) => `${escapeBackend(n)}:${escapeBackend(backends[n] as string)}`).join(";");
}

/** Builds the token of an entity. */
export function entityKeyexpr(e: Omit<Entity, "keyexpr">): string {
  const parts = [
    ADMIN_SPACE,
    String(e.node.domain),
    e.zid,
    e.nid,
    e.id,
    e.kind,
    mangleName(e.node.enclave),
    mangleName(e.node.namespace),
    mangleName(e.node.name),
  ];
  if (e.topic) {
    parts.push(mangleName(e.topic.name), mangleName(e.topic.type), mangleName(e.topic.hash), qosToToken(e.topic.qos));
    if (e.topic.backends && Object.keys(e.topic.backends).length > 0) parts.push(backendsComponent(e.topic.backends));
  }
  return parts.join("/");
}

/** Builds an entity and its token key expression from the rest of its fields. */
export function makeEntity(e: Omit<Entity, "keyexpr">): Entity {
  return { ...e, keyexpr: entityKeyexpr(e) };
}

/** Parses a token; undefined when it is not a valid rmw_zenoh entity token. */
export function parseEntity(keyexpr: string): Entity | undefined {
  const p = keyexpr.split("/");
  if (p.length < 9 || p.some((x) => x === "")) return undefined;
  if (p[0] !== ADMIN_SPACE) return undefined;
  const kind = p[5] as string;
  if (!KINDS.has(kind)) return undefined;
  if (!/^\d+$/.test(p[1] as string)) return undefined;
  const node: NodeIdentity = {
    domain: Number(p[1]),
    enclave: demangleName(p[6] as string),
    namespace: demangleName(p[7] as string),
    name: demangleName(p[8] as string),
  };
  const base = { kind: kind as EntityKind, zid: p[2] as string, nid: p[3] as string, id: p[4] as string, node, keyexpr };
  if (kind === "NN") return base;
  if (p.length < 13) return undefined;
  const qos = qosFromToken(p[12] as string);
  if (!qos) return undefined;
  const topic: TopicIdentity = {
    name: demangleName(p[9] as string),
    type: demangleName(p[10] as string),
    hash: demangleName(p[11] as string),
    qos,
  };
  const extra = p[13];
  if (extra !== undefined && extra.startsWith("backends:")) {
    const backends: Record<string, string> = {};
    for (const entry of extra.slice("backends:".length).split(";")) {
      if (entry === "") continue;
      const colon = entry.indexOf(":");
      const name = unescapeBackend(colon < 0 ? entry : entry.slice(0, colon));
      if (name !== "") backends[name] = colon < 0 ? "" : unescapeBackend(entry.slice(colon + 1));
    }
    if (Object.keys(backends).length > 0) topic.backends = backends;
  }
  return { ...base, topic };
}

/** The 16-byte GID of an entity. */
export function entityGid(e: Pick<Entity, "keyexpr">): Uint8Array {
  return gidOf(e.keyexpr);
}

/** The key expression a graph cache subscribes to: every entity of a domain. */
export function domainTokens(domain: number): string {
  return `${ADMIN_SPACE}/${domain}/**`;
}

/** The key expression of the tokens of every publisher of a topic. */
export function topicPublisherTokens(domain: number, topic: string): string {
  return `${ADMIN_SPACE}/${domain}/*/*/*/MP/*/*/*/${mangleName(topic)}/**`;
}

/** The hex form of a Zenoh id in key expressions: the id's bytes in reverse order. */
export function zidHex(zid: Uint8Array): string {
  return Array.from(zid, (b) => b.toString(16).padStart(2, "0"))
    .reverse()
    .join("");
}
