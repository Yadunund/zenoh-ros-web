// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Compiled codec: JavaScript source generated per message type and instantiated with `new Function`.
// Nested messages are inlined, so one type decodes in a single function with no calls per field.
// Environments that forbid string evaluation (a Content-Security-Policy without 'unsafe-eval')
// throw at instantiation; the interpreted codec serves them.

import { NUMERIC, type Plan, type PlanField } from "./plan.js";
import { CdrError, EMPTY, EMPTY_ARRAY, checkHeader, copyArray, exceeds, readString, readWide, short, toBigInt, utf8Length, writeString, writeWide } from "./runtime.js";

const HELPERS = {
  CdrError,
  EMPTY,
  EMPTY_ARRAY,
  checkHeader,
  copyArray,
  exceeds,
  readString,
  readWide,
  short,
  toBigInt,
  utf8Length,
  writeString,
  writeWide,
  Int8Array,
  Uint8Array,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
  DataView,
  Array,
};

const PRELUDE = `const {${Object.keys(HELPERS).join(", ")}} = h;`;

/** True when this environment lets the compiled codec instantiate its generated source. */
export function codegenAvailable(): boolean {
  try {
    return (new Function("return 7") as () => number)() === 7;
  } catch {
    return false;
  }
}

class Emitter {
  private lines: string[] = [];
  private counter = 0;

  id(prefix: string): string {
    return `${prefix}${this.counter++}`;
  }

  line(s: string): void {
    this.lines.push(s);
  }

  text(): string {
    return this.lines.join("\n");
  }
}

const align = (n: number): string => (n === 1 ? "" : `p = (p + ${n - 1}) & ~${n - 1};`);

function literal(v: boolean | number | bigint | string): string {
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : Number.isNaN(v) ? "NaN" : v === Infinity ? "Infinity" : v === -Infinity ? "-Infinity" : String(v);
  return JSON.stringify(v);
}

// Decoder -------------------------------------------------------------------------------------

function decodeField(g: Emitter, f: PlanField): string {
  const v = g.id("v");
  if (f.array === null) return decodeScalar(g, f, v);
  const arr = f.array;
  const n = g.id("n");
  if (arr.kind === "seq") {
    g.line(align(4));
    g.line(`const ${n} = dv.getUint32(p, true); p += 4;`);
    if (arr.bound !== null) g.line(`if (${n} > ${arr.bound}) exceeds(${JSON.stringify(f.name)}, "sequence", ${n}, ${arr.bound});`);
  } else g.line(`const ${n} = ${arr.size};`);
  if (f.kind === "num" && f.num) {
    const info = NUMERIC[f.num];
    // An empty sequence is not padded.
    if (info.size > 1 && (arr.kind === "fixed" || info.size === 8)) g.line(`if (${n} > 0) {${align(info.size)}}`);
    g.line(`if (p + ${n} * ${info.size} > size) short();`);
    if (f.num === "uint8") g.line(`const ${v} = bytes.subarray(4 + p, 4 + p + ${n});`);
    else {
      const a = g.id("a");
      g.line(`const ${a} = abs0 + p;`);
      g.line(
        `const ${v} = (${a} & ${info.size - 1}) === 0 ? new ${info.array}(buf, ${a}, ${n}) : copyArray(${info.array}, ${info.size}, buf, ${a}, ${n});`,
      );
    }
    g.line(`p += ${n} * ${info.size};`);
    return v;
  }
  g.line(`if (${n} > size - p) short();`);
  g.line(`const ${v} = new Array(${n});`);
  const i = g.id("i");
  g.line(`for (let ${i} = 0; ${i} < ${n}; ${i}++) {`);
  const e = decodeScalar(g, f, g.id("e"));
  g.line(`${v}[${i}] = ${e};`);
  g.line("}");
  return v;
}

function decodeScalar(g: Emitter, f: PlanField, v: string): string {
  switch (f.kind) {
    case "num": {
      const info = NUMERIC[f.num as keyof typeof NUMERIC];
      g.line(align(info.size));
      g.line(`const ${v} = dv.get${info.accessor}(p${info.size === 1 ? "" : ", true"}); p += ${info.size};`);
      return v;
    }
    case "bool":
      g.line(`const ${v} = dv.getUint8(p) !== 0; p += 1;`);
      return v;
    case "string": {
      const n = g.id("n");
      g.line(align(4));
      g.line(`const ${n} = dv.getUint32(p, true); p += 4;`);
      if (f.wide) {
        if (f.stringBound !== null) g.line(`if (${n} > ${f.stringBound}) exceeds(${JSON.stringify(f.name)}, "string", ${n}, ${f.stringBound});`);
        g.line(`if (${n} > (size - p) / 4) short();`);
        g.line(`const ${v} = readWide(dv, p, ${n}); p += ${n} * 4;`);
        return v;
      }
      if (f.stringBound !== null) g.line(`if (${n} > ${f.stringBound + 1}) exceeds(${JSON.stringify(f.name)}, "string", ${n} === 0 ? 0 : ${n} - 1, ${f.stringBound});`);
      g.line(`if (${n} > size - p) short();`);
      g.line(`const ${v} = readString(bytes, 4 + p, ${n} === 0 ? 0 : ${n} - 1); p += ${n};`);
      return v;
    }
    case "msg":
      return decodeMessage(g, f.msg as Plan, v);
  }
}

function decodeMessage(g: Emitter, plan: Plan, v: string): string {
  const vars = plan.fields.map((f) => decodeField(g, f));
  g.line(`const ${v} = {${plan.fields.map((f, i) => `${JSON.stringify(f.name)}: ${vars[i]}`).join(", ")}};`);
  return v;
}

export function generateDecoderSource(plan: Plan): string {
  const g = new Emitter();
  g.line(PRELUDE);
  g.line("return function decode(bytes) {");
  g.line("checkHeader(bytes);");
  g.line("const size = bytes.length - 4, buf = bytes.buffer, abs0 = bytes.byteOffset + 4;");
  g.line("const dv = new DataView(buf, abs0, size);");
  g.line("let p = 0;");
  const out = decodeMessage(g, plan, "root");
  g.line(`return ${out};`);
  g.line("};");
  return g.text();
}

// Encoder -------------------------------------------------------------------------------------

type Mode = "size" | "write";

function encodeField(g: Emitter, f: PlanField, val: string, mode: Mode): void {
  if (f.array === null) {
    encodeScalar(g, f, val, mode);
    return;
  }
  const arr = f.array;
  const a = g.id("a");
  const n = g.id("n");
  g.line(`const ${a} = ${val} ?? EMPTY_ARRAY;`);
  if (arr.kind === "seq") {
    g.line(`const ${n} = ${a}.length;`);
    if (arr.bound !== null) g.line(`if (${n} > ${arr.bound}) exceeds(${JSON.stringify(f.name)}, "sequence", ${n}, ${arr.bound});`);
    g.line(align(4));
    if (mode === "write") g.line(`dv.setUint32(p, ${n}, true);`);
    g.line("p += 4;");
  } else {
    g.line(`const ${n} = ${arr.size};`);
    g.line(`if (${a}.length !== 0 && ${a}.length !== ${n}) throw new CdrError("field ${f.name} has ${arr.size} elements, got " + ${a}.length);`);
  }
  if (f.kind === "num" && f.num) {
    const info = NUMERIC[f.num];
    if (info.size > 1 && (arr.kind === "fixed" || info.size === 8)) g.line(`if (${n} > 0) {${align(info.size)}}`);
    if (mode === "size") {
      g.line(`p += ${n} * ${info.size};`);
      return;
    }
    const i = g.id("i");
    // A missing fixed-size array stays zero in the fresh output buffer.
    const guard = arr.kind === "fixed" ? `if (${a}.length !== 0) ` : "";
    g.line(`${guard}if (${a} instanceof ${info.array}) out.set(new Uint8Array(${a}.buffer, ${a}.byteOffset, ${n} * ${info.size}), 4 + p);`);
    g.line(`else ${guard}for (let ${i} = 0; ${i} < ${n}; ${i}++) dv.set${info.accessor}(p + ${i} * ${info.size}, ${info.bigint ? `toBigInt(${a}[${i}])` : `${a}[${i}]`}${info.size === 1 ? "" : ", true"});`);
    g.line(`p += ${n} * ${info.size};`);
    return;
  }
  const i = g.id("i");
  g.line(`for (let ${i} = 0; ${i} < ${n}; ${i}++) {`);
  const e = g.id("e");
  g.line(`const ${e} = ${a}[${i}];`);
  encodeScalar(g, f, e, mode, true);
  g.line("}");
}

function encodeScalar(g: Emitter, f: PlanField, val: string, mode: Mode, element = false): void {
  switch (f.kind) {
    case "num": {
      const info = NUMERIC[f.num as keyof typeof NUMERIC];
      g.line(align(info.size));
      if (mode === "write") {
        const dflt = element ? "0" : f.default !== null ? literal(f.default) : "0";
        const x = info.bigint ? `toBigInt(${val} ?? ${dflt})` : `${val} ?? ${dflt}`;
        g.line(`dv.set${info.accessor}(p, ${x}${info.size === 1 ? "" : ", true"});`);
      }
      g.line(`p += ${info.size};`);
      return;
    }
    case "bool":
      if (mode === "write") g.line(`dv.setUint8(p, ${val} ? 1 : 0);`);
      g.line("p += 1;");
      return;
    case "string": {
      const s = g.id("s");
      const n = g.id("n");
      const dflt = !element && f.default !== null ? literal(f.default) : '""';
      g.line(`const ${s} = ${val} ?? ${dflt};`);
      if (f.wide) {
        if (f.stringBound !== null) g.line(`if (${s}.length > ${f.stringBound}) exceeds(${JSON.stringify(f.name)}, "string", ${s}.length, ${f.stringBound});`);
        g.line(align(4));
        if (mode === "write") {
          g.line(`dv.setUint32(p, ${s}.length, true);`);
          g.line(`writeWide(dv, p + 4, ${s});`);
        }
        g.line(`p += 4 + ${s}.length * 4;`);
        return;
      }
      g.line(`const ${n} = utf8Length(${s});`);
      if (f.stringBound !== null) g.line(`if (${n} > ${f.stringBound}) exceeds(${JSON.stringify(f.name)}, "string", ${n}, ${f.stringBound});`);
      g.line(align(4));
      if (mode === "write") {
        g.line(`dv.setUint32(p, ${n} + 1, true);`);
        g.line(`writeString(out, 4 + p + 4, ${s});`);
      }
      g.line(`p += 4 + ${n} + 1;`);
      return;
    }
    case "msg": {
      const m = g.id("m");
      g.line(`const ${m} = ${val} ?? EMPTY;`);
      encodeMessage(g, f.msg as Plan, m, mode);
      return;
    }
  }
}

function encodeMessage(g: Emitter, plan: Plan, val: string, mode: Mode): void {
  for (const f of plan.fields) encodeField(g, f, `${val}[${JSON.stringify(f.name)}]`, mode);
}

export function generateSizerSource(plan: Plan): string {
  const g = new Emitter();
  g.line(PRELUDE);
  g.line("return function size(root) {");
  g.line("let p = 0;");
  encodeMessage(g, plan, "root", "size");
  g.line("return p + 4;");
  g.line("};");
  return g.text();
}

export function generateWriterSource(plan: Plan): string {
  const g = new Emitter();
  g.line(PRELUDE);
  g.line("return function write(root, out) {");
  g.line("const dv = new DataView(out.buffer, out.byteOffset + 4, out.length - 4);");
  g.line("let p = 0;");
  encodeMessage(g, plan, "root", "write");
  g.line("};");
  return g.text();
}

export interface CompiledCodec {
  decode(bytes: Uint8Array): unknown;
  encode(value: unknown): Uint8Array;
}

export function compileCodec(plan: Plan): CompiledCodec {
  const make = (src: string): unknown => new Function("h", src)(HELPERS);
  const decode = make(generateDecoderSource(plan)) as (bytes: Uint8Array) => unknown;
  const size = make(generateSizerSource(plan)) as (v: unknown) => number;
  const write = make(generateWriterSource(plan)) as (v: unknown, out: Uint8Array) => void;
  return {
    decode,
    encode(value) {
      const out = new Uint8Array(size(value));
      out[1] = 1;
      write(value, out);
      return out;
    },
  };
}
