// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Parser for ROS 2 interface definition text (.msg, .srv, .action).

/** A primitive field type of the interface definition language. */
export type PrimitiveName =
  | "bool"
  | "byte"
  | "char"
  | "float32"
  | "float64"
  | "int8"
  | "uint8"
  | "int16"
  | "uint16"
  | "int32"
  | "uint32"
  | "int64"
  | "uint64"
  | "string"
  | "wstring";

/** The names of the primitive field types. */
export const PRIMITIVES: ReadonlySet<string> = new Set<PrimitiveName>([
  "bool",
  "byte",
  "char",
  "float32",
  "float64",
  "int8",
  "uint8",
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
  "string",
  "wstring",
]);

/** The shape of an array field: `T[N]` (fixed), `T[<=N]` (bounded) or `T[]` (unbounded). */
export type ArrayShape =
  | {
      /** `T[N]`: exactly `size` elements. */
      kind: "fixed";
      /** The element count. */
      size: number;
    }
  | {
      /** `T[<=N]`: at most `size` elements. */
      kind: "bounded";
      /** The largest element count. */
      size: number;
    }
  | {
      /** `T[]`: any number of elements. */
      kind: "unbounded";
    };

/** The value of a constant or of one element of a default. */
export type ScalarValue = boolean | number | bigint | string;
/** The default of a field: a scalar, or an array of scalars. */
export type DefaultValue = ScalarValue | ScalarValue[];

/** One field of a message definition. */
export interface FieldDef {
  /** The field name. */
  name: string;
  /** A primitive name, or the full name of a message (`pkg/msg/Name`). */
  type: string;
  /** True when `type` is a primitive name; false when it is a message name. */
  primitive: boolean;
  /** Maximum length of a bounded string (`string<=N`). */
  stringBound?: number;
  /** The array shape; absent for a scalar field. */
  array?: ArrayShape;
  /** The default declared in the definition text, parsed for the field's type. */
  default?: DefaultValue;
  /** The default exactly as written in the definition text. */
  defaultText?: string;
}

/** A constant declared in a definition. */
export interface ConstantDef {
  /** The constant name. */
  name: string;
  /** The constant's primitive type. */
  type: PrimitiveName;
  /** The parsed value. */
  value: ScalarValue;
  /** The value exactly as written in the definition text. */
  valueText: string;
}

/** A parsed message definition. */
export interface MessageDef {
  /** Full name, `pkg/msg/Name` (or `pkg/srv/Name_Request` and so on for composed types). */
  name: string;
  /** The fields in declaration order. */
  fields: FieldDef[];
  /** The constants in declaration order. */
  constants: ConstantDef[];
}

/** A parsed service definition. */
export interface ServiceDef {
  /** Full name, `pkg/srv/Name`. */
  name: string;
  /** The request message. */
  request: MessageDef;
  /** The response message. */
  response: MessageDef;
}

/** A parsed action definition. */
export interface ActionDef {
  /** Full name, `pkg/action/Name`. */
  name: string;
  /** The goal message. */
  goal: MessageDef;
  /** The result message. */
  result: MessageDef;
  /** The feedback message. */
  feedback: MessageDef;
}

/** The error raised for invalid definition text. */
export class MsgParseError extends Error {
  /** Raised when definition text is invalid. `line` is the 1-based line in the text. */
  constructor(
    message: string,
    /** The 1-based line of the text the error is on. */
    readonly line: number,
  ) {
    super(`line ${line}: ${message}`);
    this.name = "MsgParseError";
  }
}

/** Splits `pkg/kind/Name` and `pkg/Name`; the kind defaults to `msg`. */
export function splitName(name: string): {
  /** The package name. */
  pkg: string;
  /** `msg`, `srv` or `action`. */
  kind: string;
  /** The type name inside the package. */
  type: string;
} {
  const parts = name.split("/");
  if (parts.length === 3) return { pkg: parts[0] as string, kind: parts[1] as string, type: parts[2] as string };
  if (parts.length === 2) return { pkg: parts[0] as string, kind: "msg", type: parts[1] as string };
  throw new Error(`invalid type name "${name}"`);
}

/** The canonical `pkg/kind/Name` form of a type name. */
export function normalizeName(name: string): string {
  const { pkg, kind, type } = splitName(name);
  return `${pkg}/${kind}/${type}`;
}

function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

function parseScalar(type: string, text: string, line: number): ScalarValue {
  const t = text.trim();
  switch (type) {
    case "bool":
      if (/^(true|1)$/i.test(t)) return true;
      if (/^(false|0)$/i.test(t)) return false;
      throw new MsgParseError(`invalid bool "${t}"`, line);
    case "string":
    case "wstring": {
      const q = t[0];
      if ((q === '"' || q === "'") && t.length >= 2 && t.endsWith(q)) {
        return t.slice(1, -1).replace(/\\(.)/g, (_m, ch: string) => (ch === "n" ? "\n" : ch === "t" ? "\t" : ch));
      }
      return t;
    }
    case "int64":
    case "uint64":
      try {
        return BigInt(t);
      } catch {
        throw new MsgParseError(`invalid ${type} "${t}"`, line);
      }
    case "float32":
    case "float64": {
      const v = Number(t);
      if (Number.isNaN(v) && !/^nan$/i.test(t)) throw new MsgParseError(`invalid ${type} "${t}"`, line);
      return v;
    }
    default: {
      const v = Number(t);
      if (Number.isNaN(v)) throw new MsgParseError(`invalid ${type} "${t}"`, line);
      return v;
    }
  }
}

function splitList(text: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quote) {
      cur += c;
      if (c === "\\") cur += text[++i] ?? "";
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "[") {
      depth++;
      cur += c;
    } else if (c === "]") {
      depth--;
      cur += c;
    } else if (c === "," && depth === 0) {
      items.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim() !== "") items.push(cur);
  return items;
}

function parseDefault(field: FieldDef, text: string, line: number): DefaultValue {
  const t = text.trim();
  if (field.array) {
    if (!t.startsWith("[") || !t.endsWith("]")) throw new MsgParseError(`array default must be a [...] list: "${t}"`, line);
    return splitList(t.slice(1, -1)).map((s) => parseScalar(field.type, s, line));
  }
  return parseScalar(field.type, t, line);
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
const TYPE_RE = /^([A-Za-z][A-Za-z0-9_/]*)(<=(\d+))?(\[(<=)?(\d*)\])?$/;

function resolveType(raw: string, pkg: string, line: number): string {
  const parts = raw.split("/");
  if (parts.length === 1) return `${pkg}/msg/${raw}`;
  if (parts.length === 2) return `${parts[0]}/msg/${parts[1]}`;
  if (parts.length === 3) return raw;
  throw new MsgParseError(`invalid type "${raw}"`, line);
}

/**
 * Parses the text of a .msg file. `name` is the full name (`pkg/msg/Name`); unqualified nested types
 * resolve to the same package.
 */
export function parseMsg(text: string, name: string, firstLine = 1): MessageDef {
  const { pkg } = splitName(name);
  const fields: FieldDef[] = [];
  const constants: ConstantDef[] = [];
  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const lineNo = firstLine + li;
    const body = stripComment(lines[li] as string).trim();
    if (body === "") continue;
    const m = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(body);
    if (!m) throw new MsgParseError(`cannot parse "${body}"`, lineNo);
    const [, typeText, nameText, rest] = m as unknown as [string, string, string, string | undefined];
    // Constants are written `type NAME=value` or `type NAME = value`.
    const constMatch = /^(\S+)\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(body);
    if (constMatch) {
      const ctype = constMatch[1] as string;
      if (!PRIMITIVES.has(ctype)) throw new MsgParseError(`constant of non-primitive type "${ctype}"`, lineNo);
      const valueText = (constMatch[3] as string).trim();
      constants.push({
        name: constMatch[2] as string,
        type: ctype as PrimitiveName,
        value: parseScalar(ctype, valueText, lineNo),
        valueText,
      });
      continue;
    }
    const tm = TYPE_RE.exec(typeText);
    if (!tm) throw new MsgParseError(`invalid type "${typeText}"`, lineNo);
    if (!NAME_RE.test(nameText)) throw new MsgParseError(`invalid field name "${nameText}"`, lineNo);
    const baseType = tm[1] as string;
    const primitive = PRIMITIVES.has(baseType);
    const field: FieldDef = { name: nameText, type: primitive ? baseType : resolveType(baseType, pkg, lineNo), primitive };
    if (tm[2] !== undefined) {
      if (baseType !== "string" && baseType !== "wstring") throw new MsgParseError(`only strings can be bounded: "${typeText}"`, lineNo);
      field.stringBound = Number(tm[3]);
    }
    if (tm[4] !== undefined) {
      const size = tm[6] as string;
      if (tm[5]) field.array = { kind: "bounded", size: Number(size) };
      else if (size === "") field.array = { kind: "unbounded" };
      else field.array = { kind: "fixed", size: Number(size) };
    }
    if (rest !== undefined && rest.trim() !== "") {
      field.defaultText = rest.trim();
      field.default = parseDefault(field, rest, lineNo);
    }
    fields.push(field);
  }
  return { name, fields, constants };
}

function splitSections(text: string, count: number, what: string): { text: string; firstLine: number }[] {
  const sections: { text: string; firstLine: number }[] = [];
  let cur: string[] = [];
  let first = 1;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i] as string)) {
      sections.push({ text: cur.join("\n"), firstLine: first });
      cur = [];
      first = i + 2;
    } else cur.push(lines[i] as string);
  }
  sections.push({ text: cur.join("\n"), firstLine: first });
  if (sections.length !== count) throw new MsgParseError(`a ${what} has ${count} sections separated by ---, found ${sections.length}`, 1);
  return sections;
}

/** Parses the text of a .srv file; the parts are named `<name>_Request` and `<name>_Response`. */
export function parseSrv(text: string, name: string): ServiceDef {
  const [req, res] = splitSections(text, 2, "service") as [{ text: string; firstLine: number }, { text: string; firstLine: number }];
  return {
    name,
    request: parseMsg(req.text, `${name}_Request`, req.firstLine),
    response: parseMsg(res.text, `${name}_Response`, res.firstLine),
  };
}

/** Parses the text of a .action file; the parts are `<name>_Goal`, `<name>_Result` and `<name>_Feedback`. */
export function parseAction(text: string, name: string): ActionDef {
  const [goal, result, feedback] = splitSections(text, 3, "action") as [
    { text: string; firstLine: number },
    { text: string; firstLine: number },
    { text: string; firstLine: number },
  ];
  return {
    name,
    goal: parseMsg(goal.text, `${name}_Goal`, goal.firstLine),
    result: parseMsg(result.text, `${name}_Result`, result.firstLine),
    feedback: parseMsg(feedback.text, `${name}_Feedback`, feedback.firstLine),
  };
}
