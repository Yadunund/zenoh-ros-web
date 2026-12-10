// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Name conventions of rmw_zenoh_cpp: mangling of names inside liveliness tokens, the DDS-style type
// names in key expressions (type_support_common.cpp, graph_cache.cpp), and the key expression of a
// topic or service (liveliness_utils.cpp, TopicInfo).

import { normalizeName, splitName } from "../cdr/index.js";

/** rmw_zenoh puts `/` of a name in a token as `%`, since a key expression has no empty chunks. */
export function mangleName(name: string): string {
  return name.replaceAll("/", "%");
}

export function demangleName(name: string): string {
  return name.replaceAll("%", "/");
}

/** `pkg/msg/Name` to `pkg::msg::dds_::Name_`; services and action parts use their kind the same way. */
export function ddsTypeName(rosType: string): string {
  const { pkg, kind, type } = splitName(normalizeName(rosType));
  return `${pkg}::${kind}::dds_::${type}_`;
}

/** `pkg::msg::dds_::Name_` to `pkg/msg/Name`; a string that is not a DDS-style name is returned as is. */
export function rosTypeName(dds: string): string {
  if (!dds.endsWith("_")) return dds;
  const at = dds.indexOf("dds_::");
  if (at < 0) return dds;
  return dds.slice(0, at).replaceAll("::", "/") + dds.slice(at + "dds_::".length, dds.length - 1);
}

const VALID_NAME = /^[A-Za-z0-9_/~{}]+$/;

/**
 * The fully qualified name of a topic or service as the node sees it: absolute names stay,
 * `~` and `~/x` expand to the node's own name, anything else is relative to the node's namespace.
 */
export function expandName(name: string, namespace: string, nodeName: string): string {
  if (name.length === 0 || !VALID_NAME.test(name) || name.includes("//")) throw new Error(`invalid topic or service name "${name}"`);
  const ns = namespace === "/" ? "" : namespace;
  let out: string;
  if (name.startsWith("/")) out = name;
  else if (name === "~") out = `${ns}/${nodeName}`;
  else if (name.startsWith("~/")) out = `${ns}/${nodeName}/${name.slice(2)}`;
  else out = `${ns}/${name}`;
  if (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
  return out;
}

/** A node namespace as rcl normalizes it: it starts with `/`, has no trailing `/`, and `/` is the root. */
export function normalizeNamespace(ns: string): string {
  if (ns === "" || ns === "/") return "/";
  const withLead = ns.startsWith("/") ? ns : `/${ns}`;
  return withLead.endsWith("/") ? withLead.slice(0, -1) : withLead;
}

function stripSlashes(name: string): string {
  let start = 0;
  let end = name.length;
  if (name.startsWith("/")) start = 1;
  if (end > start && name.endsWith("/")) end--;
  return name.slice(start, end);
}

/** `<domain>/<name without outer slashes>/<DDS type>/<hash>`: where a topic's samples and a service's queries go. */
export function topicKeyexpr(domain: number, name: string, ddsType: string, hash: string): string {
  return `${domain}/${stripSlashes(name)}/${ddsType}/${hash}`;
}
