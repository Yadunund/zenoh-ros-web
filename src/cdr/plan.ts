// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A message definition resolved into a plan: every nested type is linked, byte and char are
// unsigned 8-bit integers, and each field is one of number, bool, string or nested message,
// optionally an array.

import type { FieldDef } from "./msg-parser.js";
import type { Registry } from "./registry.js";

export type NumericName = "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "int64" | "uint64" | "float32" | "float64";

export interface NumericInfo {
  size: number;
  /** DataView accessor suffix, as in `getInt8`. */
  accessor: string;
  /** Typed array constructor name. */
  array: string;
  bigint: boolean;
}

export const NUMERIC: Readonly<Record<NumericName, NumericInfo>> = {
  int8: { size: 1, accessor: "Int8", array: "Int8Array", bigint: false },
  uint8: { size: 1, accessor: "Uint8", array: "Uint8Array", bigint: false },
  int16: { size: 2, accessor: "Int16", array: "Int16Array", bigint: false },
  uint16: { size: 2, accessor: "Uint16", array: "Uint16Array", bigint: false },
  int32: { size: 4, accessor: "Int32", array: "Int32Array", bigint: false },
  uint32: { size: 4, accessor: "Uint32", array: "Uint32Array", bigint: false },
  int64: { size: 8, accessor: "BigInt64", array: "BigInt64Array", bigint: true },
  uint64: { size: 8, accessor: "BigUint64", array: "BigUint64Array", bigint: true },
  float32: { size: 4, accessor: "Float32", array: "Float32Array", bigint: false },
  float64: { size: 8, accessor: "Float64", array: "Float64Array", bigint: false },
};

/** A sequence may carry a bound (`T[<=N]`); the codecs reject a longer one on encode and decode. */
export type PlanArray = null | { kind: "fixed"; size: number } | { kind: "seq"; bound: number | null };

export interface PlanField {
  name: string;
  kind: "num" | "bool" | "string" | "msg";
  /** Maximum length of a bounded string (bytes of UTF-8; characters for a wstring), or null. */
  stringBound: number | null;
  /** A wstring: a character count and one 32-bit unit per UTF-16 code unit, without a terminator. */
  wide: boolean;
  num: NumericName | null;
  msg: Plan | null;
  array: PlanArray;
  /** The declared scalar default, used by the encoder when the value omits the field. */
  default: boolean | number | bigint | string | null;
}

export interface Plan {
  name: string;
  fields: PlanField[];
}

function toNumeric(type: string): NumericName | null {
  switch (type) {
    case "byte":
    case "char":
      return "uint8";
    case "float32":
    case "float64":
    case "int8":
    case "uint8":
    case "int16":
    case "uint16":
    case "int32":
    case "uint32":
    case "int64":
    case "uint64":
      return type;
    default:
      return null;
  }
}

/** Resolves a registered message into a plan; nested types are planned once and shared. */
export class Planner {
  private readonly plans = new Map<string, Plan>();

  constructor(private readonly registry: Registry) {}

  plan(name: string): Plan {
    const def = this.registry.message(name);
    const hit = this.plans.get(def.name);
    if (hit) return hit;
    const plan: Plan = { name: def.name, fields: [] };
    this.plans.set(def.name, plan);
    plan.fields = def.fields.map((f) => this.field(f));
    return plan;
  }

  private field(f: FieldDef): PlanField {
    const array: PlanArray = !f.array
      ? null
      : f.array.kind === "fixed"
        ? { kind: "fixed", size: f.array.size }
        : { kind: "seq", bound: f.array.kind === "bounded" ? f.array.size : null };
    const base = { name: f.name, array, stringBound: f.stringBound ?? null, wide: f.type === "wstring", default: null as PlanField["default"] };
    const def = f.default;
    const scalarDefault = def !== undefined && !Array.isArray(def) && !f.array ? def : null;
    if (!f.primitive) return { ...base, kind: "msg", num: null, msg: this.plan(f.type) };
    if (f.type === "string" || f.type === "wstring") return { ...base, kind: "string", num: null, msg: null, default: typeof scalarDefault === "string" ? scalarDefault : null };
    if (f.type === "bool") return { ...base, kind: "bool", num: null, msg: null, default: typeof scalarDefault === "boolean" ? scalarDefault : null };
    const num = toNumeric(f.type);
    if (!num) throw new Error(`unsupported primitive ${f.type}`);
    return { ...base, kind: "num", num, msg: null, default: typeof scalarDefault === "boolean" || typeof scalarDefault === "string" ? null : scalarDefault };
  }
}
