// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// REP-2011 type descriptions and RIHS01 type hashes. The hash is the SHA-256 of the type
// description (with the referenced descriptions sorted by name, default values omitted) serialized
// as JSON with `, ` and `: ` separators, the form rosidl_generator_type_description hashes.

import { normalizeName, type ArrayShape, type FieldDef } from "./msg-parser.js";
import type { Registry } from "./registry.js";
import { sha256 } from "./sha256.js";

/** The type of a field in a REP-2011 type description. */
export interface FieldTypeDescription {
  /** The base type id plus the array offset (48 fixed, 96 bounded, 144 unbounded). */
  type_id: number;
  /** The array capacity of a fixed or bounded array; 0 otherwise. */
  capacity: number;
  /** The capacity of a bounded string; 0 otherwise. */
  string_capacity: number;
  /** The full name of a message-typed field; empty otherwise. */
  nested_type_name: string;
}

/** A field in a REP-2011 type description. */
export interface FieldDescription {
  /** The field name. */
  name: string;
  /** The field type. */
  type: FieldTypeDescription;
  /** The default value text; empty when none is declared. */
  default_value: string;
}

/** The description of one message. */
export interface IndividualTypeDescription {
  /** The full name of the message. */
  type_name: string;
  /** The fields in declaration order. */
  fields: FieldDescription[];
}

/** The REP-2011 description of a message: itself and every message it references. */
export interface TypeDescription {
  /** The description of the message itself. */
  type_description: IndividualTypeDescription;
  /** The descriptions of the messages it references, sorted by name. */
  referenced_type_descriptions: IndividualTypeDescription[];
}

const BASE_TYPE_ID: Record<string, number> = {
  nested: 1,
  int8: 2,
  uint8: 3,
  int16: 4,
  uint16: 5,
  int32: 6,
  uint32: 7,
  int64: 8,
  uint64: 9,
  float32: 10,
  float64: 11,
  // `char` in a .msg file is an unsigned 8-bit integer; `byte` is an octet.
  char: 3,
  bool: 15,
  byte: 16,
  string: 17,
  wstring: 18,
  boundedString: 21,
  boundedWstring: 22,
};

function arrayOffset(array: ArrayShape | undefined): number {
  if (!array) return 0;
  return array.kind === "fixed" ? 48 : array.kind === "bounded" ? 96 : 144;
}

function fieldDescription(f: FieldDef): FieldDescription {
  let base: number;
  if (!f.primitive) base = BASE_TYPE_ID["nested"] as number;
  else if (f.stringBound !== undefined) base = BASE_TYPE_ID[f.type === "wstring" ? "boundedWstring" : "boundedString"] as number;
  else base = BASE_TYPE_ID[f.type] as number;
  return {
    name: f.name,
    type: {
      type_id: base + arrayOffset(f.array),
      capacity: f.array && f.array.kind !== "unbounded" ? f.array.size : 0,
      string_capacity: f.stringBound ?? 0,
      nested_type_name: f.primitive ? "" : f.type,
    },
    default_value: f.defaultText === undefined ? "" : unquoteDefault(f),
  };
}

/** ROS stores the default as the text the IDL generator printed (Python `str` of the parsed value). */
function unquoteDefault(f: FieldDef): string {
  const v = f.default;
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number" && (f.type === "float32" || f.type === "float64")) return Number.isInteger(v) ? v.toFixed(1) : String(v);
  if (v === undefined || Array.isArray(v)) return f.defaultText as string;
  return String(v);
}

function individual(registry: Registry, name: string): IndividualTypeDescription {
  return { type_name: name, fields: registry.members(name).map(fieldDescription) };
}

/** The full type description of an interface: its own description and every type it references, sorted by name. */
export function typeDescription(registry: Registry, name: string): TypeDescription {
  const top = normalizeName(name);
  const seen = new Set<string>();
  const queue = registry
    .members(top)
    .filter((f) => !f.primitive)
    .map((f) => f.type);
  while (queue.length > 0) {
    const n = queue.pop() as string;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const f of registry.members(n)) if (!f.primitive) queue.push(f.type);
  }
  return {
    type_description: individual(registry, top),
    referenced_type_descriptions: [...seen].sort().map((n) => individual(registry, n)),
  };
}

function fieldJson(f: FieldDescription): string {
  const t = f.type;
  return (
    `{"name": ${JSON.stringify(f.name)}, "type": {"type_id": ${t.type_id}, "capacity": ${t.capacity}, ` +
    `"string_capacity": ${t.string_capacity}, "nested_type_name": ${JSON.stringify(t.nested_type_name)}}}`
  );
}

function individualJson(d: IndividualTypeDescription): string {
  return `{"type_name": ${JSON.stringify(d.type_name)}, "fields": [${d.fields.map(fieldJson).join(", ")}]}`;
}

/** The text that gets hashed. */
export function hashableText(d: TypeDescription): string {
  return (
    `{"type_description": ${individualJson(d.type_description)}, ` +
    `"referenced_type_descriptions": [${d.referenced_type_descriptions.map(individualJson).join(", ")}]}`
  );
}

/** The RIHS01 hash string (`RIHS01_<64 hex digits>`) of a type description. */
export function hashTypeDescription(d: TypeDescription): string {
  const digest = sha256(new TextEncoder().encode(hashableText(d)));
  return "RIHS01_" + Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The RIHS01 hash of a registered message, service or action. */
export function typeHash(registry: Registry, name: string): string {
  return hashTypeDescription(typeDescription(registry, name));
}
