// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Zenoh 1.x protocol messages (protocol version 0x09) as they appear in a WebSocket batch: transport
// messages (INIT, OPEN, KEEP_ALIVE, CLOSE, FRAME, FRAGMENT, OAM, JOIN), the network messages a
// frame carries (PUSH, DECLARE, INTEREST, REQUEST, RESPONSE, RESPONSE_FINAL, OAM) and the zenoh
// bodies inside them (PUT, DEL, QUERY, REPLY, ERR). Layouts follow zenoh-protocol and zenoh-codec
// of Zenoh 1.10.1. A WebSocket link is not streamed: one WebSocket message is one batch and no
// length prefix is added.

import { DecodeError, Reader, Writer } from "./buffer.js";

export const PROTOCOL_VERSION = 0x09;

export const enum TransportId {
  Oam = 0x00,
  Init = 0x01,
  Open = 0x02,
  Close = 0x03,
  KeepAlive = 0x04,
  Frame = 0x05,
  Fragment = 0x06,
  Join = 0x07,
}

export const enum NetworkId {
  Interest = 0x19,
  ResponseFinal = 0x1a,
  Response = 0x1b,
  Request = 0x1c,
  Push = 0x1d,
  Declare = 0x1e,
  Oam = 0x1f,
}

export const enum DeclareId {
  KeyExpr = 0x00,
  UndeclareKeyExpr = 0x01,
  Subscriber = 0x02,
  UndeclareSubscriber = 0x03,
  Queryable = 0x04,
  UndeclareQueryable = 0x05,
  Token = 0x06,
  UndeclareToken = 0x07,
  Final = 0x1a,
}

const enum ZenohId {
  Put = 0x01,
  Del = 0x02,
  Query = 0x03,
  Reply = 0x04,
  Err = 0x05,
}

/** Header flag bits shared by most messages. */
const FLAG_A = 0x20;
const FLAG_N = 0x20;
const FLAG_M = 0x40;
const FLAG_Z = 0x80;
const FLAG_R = 0x20;
const FLAG_T = 0x20;
const FLAG_E = 0x40;

export const enum WhatAmI {
  Router = 0,
  Peer = 1,
  Client = 2,
}

export type Priority = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const DEFAULT_PRIORITY: Priority = 5;

export interface WireExpr {
  /** 0 is the global scope; otherwise a key-expression id declared by one side. */
  scope: number;
  suffix: string;
  /** True when the id was declared by the sender of the message (flag M). */
  senderMapping: boolean;
}

export interface Timestamp {
  /** NTP64 time. */
  time: bigint;
  zid: Uint8Array;
}

export interface Encoding {
  id: number;
  schema?: Uint8Array;
}

export interface Put {
  kind: "put";
  timestamp?: Timestamp;
  encoding?: Encoding;
  attachment?: Uint8Array;
  payload: Uint8Array;
}

export interface Del {
  kind: "del";
  timestamp?: Timestamp;
  attachment?: Uint8Array;
}

export type PushBody = Put | Del;

export interface Push {
  kind: "push";
  wireExpr: WireExpr;
  body: PushBody;
}

export type DeclareBody =
  | { kind: "keyexpr"; id: number; wireExpr: WireExpr }
  | { kind: "undeclare-keyexpr"; id: number }
  | { kind: "subscriber"; id: number; wireExpr: WireExpr }
  | { kind: "undeclare-subscriber"; id: number; wireExpr?: WireExpr }
  | { kind: "queryable"; id: number; wireExpr: WireExpr; complete: boolean; distance: number }
  | { kind: "undeclare-queryable"; id: number; wireExpr?: WireExpr }
  | { kind: "token"; id: number; wireExpr: WireExpr }
  | { kind: "undeclare-token"; id: number; wireExpr?: WireExpr }
  | { kind: "final" };

export interface Declare {
  kind: "declare";
  /** Present when the declaration answers a current-mode interest. */
  interestId?: number;
  body: DeclareBody;
}

export const enum InterestMode {
  Final = 0,
  Current = 1,
  Future = 2,
  CurrentFuture = 3,
}

export const InterestOption = { KeyExprs: 1, Subscribers: 2, Queryables: 4, Tokens: 8 } as const;

export interface Interest {
  kind: "interest";
  id: number;
  mode: InterestMode;
  options: number;
  wireExpr?: WireExpr;
}

export interface Query {
  kind: "query";
  parameters: string;
  consolidation: number;
  body?: { encoding: Encoding; payload: Uint8Array };
  attachment?: Uint8Array;
}

export interface Request {
  kind: "request";
  id: number;
  wireExpr: WireExpr;
  /** 0 best matching, 1 all, 2 all complete. */
  target: number;
  timeoutMs?: number;
  query: Query;
}

export interface Reply {
  kind: "reply";
  consolidation: number;
  body: PushBody;
}

export interface ReplyErr {
  kind: "err";
  encoding?: Encoding;
  payload: Uint8Array;
}

export interface Response {
  kind: "response";
  requestId: number;
  wireExpr: WireExpr;
  body: Reply | ReplyErr;
}

export interface ResponseFinal {
  kind: "response-final";
  requestId: number;
}

export interface NetworkOam {
  kind: "oam";
  id: number;
}

export type NetworkMessage = Push | Declare | Interest | Request | Response | ResponseFinal | NetworkOam;

export interface InitAck {
  kind: "init-ack";
  version: number;
  whatami: WhatAmI;
  zid: Uint8Array;
  batchSize: number;
  cookie: Uint8Array;
  qos: boolean;
  patch: number;
  lowLatency: boolean;
  compression: boolean;
}

export interface OpenAck {
  kind: "open-ack";
  leaseMs: number;
  initialSn: number;
}

export interface KeepAlive {
  kind: "keep-alive";
}

export interface Close {
  kind: "close";
  reason: number;
  session: boolean;
}

export interface Frame {
  kind: "frame";
  reliable: boolean;
  sn: number;
  priority: Priority;
  messages: NetworkMessage[];
}

export interface Fragment {
  kind: "fragment";
  reliable: boolean;
  more: boolean;
  sn: number;
  priority: Priority;
  /** Extension FIRST: this fragment starts a message. */
  first: boolean;
  /** Extension DROP: the sender discarded the remaining fragments. */
  drop: boolean;
  payload: Uint8Array;
}

export interface TransportOam {
  kind: "transport-oam";
  id: number;
}

export interface Join {
  kind: "join";
}

export type TransportMessage = InitAck | OpenAck | KeepAlive | Close | Frame | Fragment | TransportOam | Join;

// Extensions.

const EXT_ENC_MASK = 0x60;
const EXT_UNIT = 0x00;
const EXT_Z64 = 0x20;
const EXT_ZBUF = 0x40;

/** Header byte of an extension: id, mandatory flag, encoding and the "more extensions" flag. */
function extHeader(id: number, enc: number, mandatory: boolean, more: boolean): number {
  return id | enc | (mandatory ? 0x10 : 0) | (more ? FLAG_Z : 0);
}

interface RawExt {
  /** Header with the "more" flag cleared. */
  eid: number;
  z64?: bigint;
  zbuf?: Uint8Array;
}

function readExt(r: Reader): { ext: RawExt; more: boolean } {
  const h = r.u8();
  const eid = h & 0x7f;
  const more = (h & FLAG_Z) !== 0;
  switch (h & EXT_ENC_MASK) {
    case EXT_UNIT:
      return { ext: { eid }, more };
    case EXT_Z64:
      return { ext: { eid, z64: r.vleBig() }, more };
    case EXT_ZBUF:
      return { ext: { eid, zbuf: r.lengthPrefixed() }, more };
    default:
      throw new DecodeError("reserved extension encoding");
  }
}

function readExts(r: Reader, present: boolean): RawExt[] {
  const out: RawExt[] = [];
  let more = present;
  while (more) {
    const e = readExt(r);
    out.push(e.ext);
    more = e.more;
  }
  return out;
}

// Extension ids as they appear after masking the "more" flag (id | encoding | mandatory).
const EXT_QOS_Z64 = 0x01 | EXT_Z64; // network QoS, transport QoS in INIT is a unit extension
const EXT_FRAME_QOS = 0x01 | EXT_Z64 | 0x10;
const EXT_INIT_QOS = 0x01 | EXT_UNIT;
const EXT_INIT_PATCH = 0x07 | EXT_Z64;
const EXT_FRAGMENT_FIRST = 0x02 | EXT_UNIT;
const EXT_FRAGMENT_DROP = 0x03 | EXT_UNIT;
const EXT_QUERY_TARGET = 0x04 | EXT_Z64 | 0x10;
const EXT_REQUEST_TIMEOUT = 0x06 | EXT_Z64;
const EXT_PUT_ATTACHMENT = 0x03 | EXT_ZBUF;
const EXT_DEL_ATTACHMENT = 0x02 | EXT_ZBUF;
const EXT_QUERY_ATTACHMENT = 0x05 | EXT_ZBUF;
const EXT_QUERY_BODY = 0x03 | EXT_ZBUF;
const EXT_QUERYABLE_INFO = 0x01 | EXT_Z64;
const EXT_WIRE_EXPR = 0x0f | EXT_ZBUF | 0x10;

// Wire expressions.

function readWireExpr(r: Reader, named: boolean, senderMapping: boolean): WireExpr {
  const scope = r.vle();
  const suffix = named ? r.string() : "";
  return { scope, suffix, senderMapping };
}

function writeWireExpr(w: Writer, we: WireExpr): void {
  w.vle(we.scope);
  if (we.suffix.length > 0) w.string(we.suffix);
}

function hasSuffix(we: WireExpr): boolean {
  return we.suffix.length > 0;
}

/** A wire expression for a plain key expression in the global scope. */
export function keyExpr(suffix: string): WireExpr {
  return { scope: 0, suffix, senderMapping: false };
}

// Timestamps and encodings.

function readTimestamp(r: Reader): Timestamp {
  const time = r.vleBig();
  const size = r.vle();
  return { time, zid: r.take(size).slice() };
}

function writeTimestamp(w: Writer, t: Timestamp): void {
  w.vleBig(t.time).lengthPrefixed(t.zid);
}

function readEncoding(r: Reader): Encoding {
  const v = r.vle();
  const id = Math.floor(v / 2);
  if ((v & 1) === 0) return { id };
  return { id, schema: r.lengthPrefixed() };
}

function writeEncoding(w: Writer, e: Encoding): void {
  w.vle(e.id * 2 + (e.schema ? 1 : 0));
  if (e.schema) w.lengthPrefixed(e.schema);
}

// Zenoh bodies.

function readPushBody(r: Reader): PushBody {
  const h = r.u8();
  switch (h & 0x1f) {
    case ZenohId.Put: {
      const timestamp = (h & FLAG_T) !== 0 ? readTimestamp(r) : undefined;
      const encoding = (h & FLAG_E) !== 0 ? readEncoding(r) : undefined;
      let attachment: Uint8Array | undefined;
      for (const e of readExts(r, (h & FLAG_Z) !== 0)) {
        if (e.eid === EXT_PUT_ATTACHMENT && e.zbuf) attachment = e.zbuf;
      }
      const payload = r.payload();
      const put: Put = { kind: "put", payload };
      if (timestamp) put.timestamp = timestamp;
      if (encoding) put.encoding = encoding;
      if (attachment) put.attachment = attachment;
      return put;
    }
    case ZenohId.Del: {
      const timestamp = (h & FLAG_T) !== 0 ? readTimestamp(r) : undefined;
      let attachment: Uint8Array | undefined;
      for (const e of readExts(r, (h & FLAG_Z) !== 0)) {
        if (e.eid === EXT_DEL_ATTACHMENT && e.zbuf) attachment = e.zbuf;
      }
      const del: Del = { kind: "del" };
      if (timestamp) del.timestamp = timestamp;
      if (attachment) del.attachment = attachment;
      return del;
    }
    default:
      throw new DecodeError(`unknown push body ${h & 0x1f}`);
  }
}

function writePut(w: Writer, p: Put): void {
  let header: number = ZenohId.Put;
  if (p.timestamp) header |= FLAG_T;
  if (p.encoding && (p.encoding.id !== 0 || p.encoding.schema)) header |= FLAG_E;
  if (p.attachment) header |= FLAG_Z;
  w.u8(header);
  if (p.timestamp) writeTimestamp(w, p.timestamp);
  if (header & FLAG_E) writeEncoding(w, p.encoding as Encoding);
  if (p.attachment) {
    w.u8(extHeader(0x03, EXT_ZBUF, false, false));
    w.lengthPrefixed(p.attachment);
  }
  w.lengthPrefixed(p.payload);
}

// Network messages.

function readPush(r: Reader, header: number): Push {
  const wireExpr = readWireExpr(r, (header & FLAG_N) !== 0, (header & FLAG_M) !== 0);
  readExts(r, (header & FLAG_Z) !== 0);
  return { kind: "push", wireExpr, body: readPushBody(r) };
}

function readUndeclareWireExpr(exts: RawExt[]): WireExpr | undefined {
  for (const e of exts) {
    if (e.eid !== EXT_WIRE_EXPR || !e.zbuf) continue;
    const r = new Reader(e.zbuf);
    const flags = r.u8();
    const scope = r.vle();
    const suffix = (flags & 1) !== 0 ? Reader.decodeUtf8(r.take(r.remaining)) : "";
    return { scope, suffix, senderMapping: (flags & 2) !== 0 };
  }
  return undefined;
}

function readDeclareBody(r: Reader): DeclareBody {
  const h = r.u8();
  const named = (h & FLAG_N) !== 0;
  const mapping = (h & FLAG_M) !== 0;
  const z = (h & FLAG_Z) !== 0;
  switch (h & 0x1f) {
    case DeclareId.KeyExpr: {
      const id = r.vle();
      const wireExpr = readWireExpr(r, named, false);
      readExts(r, z);
      return { kind: "keyexpr", id, wireExpr };
    }
    case DeclareId.UndeclareKeyExpr: {
      const id = r.vle();
      readExts(r, z);
      return { kind: "undeclare-keyexpr", id };
    }
    case DeclareId.Subscriber: {
      const id = r.vle();
      const wireExpr = readWireExpr(r, named, mapping);
      readExts(r, z);
      return { kind: "subscriber", id, wireExpr };
    }
    case DeclareId.UndeclareSubscriber: {
      const id = r.vle();
      const wireExpr = readUndeclareWireExpr(readExts(r, z));
      return wireExpr ? { kind: "undeclare-subscriber", id, wireExpr } : { kind: "undeclare-subscriber", id };
    }
    case DeclareId.Queryable: {
      const id = r.vle();
      const wireExpr = readWireExpr(r, named, mapping);
      let complete = false;
      let distance = 0;
      for (const e of readExts(r, z)) {
        if (e.eid === EXT_QUERYABLE_INFO && e.z64 !== undefined) {
          complete = (e.z64 & 1n) !== 0n;
          distance = Number((e.z64 >> 8n) & 0xffffn);
        }
      }
      return { kind: "queryable", id, wireExpr, complete, distance };
    }
    case DeclareId.UndeclareQueryable: {
      const id = r.vle();
      const wireExpr = readUndeclareWireExpr(readExts(r, z));
      return wireExpr ? { kind: "undeclare-queryable", id, wireExpr } : { kind: "undeclare-queryable", id };
    }
    case DeclareId.Token: {
      const id = r.vle();
      const wireExpr = readWireExpr(r, named, mapping);
      readExts(r, z);
      return { kind: "token", id, wireExpr };
    }
    case DeclareId.UndeclareToken: {
      const id = r.vle();
      const wireExpr = readUndeclareWireExpr(readExts(r, z));
      return wireExpr ? { kind: "undeclare-token", id, wireExpr } : { kind: "undeclare-token", id };
    }
    case DeclareId.Final:
      readExts(r, z);
      return { kind: "final" };
    default:
      throw new DecodeError(`unknown declaration ${h & 0x1f}`);
  }
}

function readDeclare(r: Reader, header: number): Declare {
  const interestId = (header & FLAG_A) !== 0 ? r.vle() : undefined;
  readExts(r, (header & FLAG_Z) !== 0);
  const body = readDeclareBody(r);
  return interestId === undefined ? { kind: "declare", body } : { kind: "declare", interestId, body };
}

function readInterest(r: Reader, header: number): Interest {
  const id = r.vle();
  const mode = ((header >> 5) & 0b11) as InterestMode;
  let options = 0;
  let wireExpr: WireExpr | undefined;
  if (mode !== InterestMode.Final) {
    options = r.u8();
    if ((options & 0x10) !== 0) wireExpr = readWireExpr(r, (options & 0x20) !== 0, (options & 0x40) !== 0);
  }
  readExts(r, (header & FLAG_Z) !== 0);
  const out: Interest = { kind: "interest", id, mode, options: options & 0x0f };
  if (wireExpr) out.wireExpr = wireExpr;
  return out;
}

function readResponse(r: Reader, header: number): Response {
  const requestId = r.vle();
  const wireExpr = readWireExpr(r, (header & FLAG_N) !== 0, (header & FLAG_M) !== 0);
  readExts(r, (header & FLAG_Z) !== 0);
  const bh = r.u8();
  switch (bh & 0x1f) {
    case ZenohId.Reply: {
      const consolidation = (bh & 0x20) !== 0 ? r.vle() : 0;
      readExts(r, (bh & FLAG_Z) !== 0);
      return { kind: "response", requestId, wireExpr, body: { kind: "reply", consolidation, body: readPushBody(r) } };
    }
    case ZenohId.Err: {
      const encoding = (bh & FLAG_E) !== 0 ? readEncoding(r) : undefined;
      readExts(r, (bh & FLAG_Z) !== 0);
      const body: ReplyErr = { kind: "err", payload: r.lengthPrefixed() };
      if (encoding) body.encoding = encoding;
      return { kind: "response", requestId, wireExpr, body };
    }
    default:
      throw new DecodeError(`unknown response body ${bh & 0x1f}`);
  }
}

function readQuery(r: Reader): Query {
  const h = r.u8();
  if ((h & 0x1f) !== ZenohId.Query) throw new DecodeError("expected a query body");
  const consolidation = (h & FLAG_T) !== 0 ? r.vle() : 0;
  const parameters = (h & FLAG_E) !== 0 ? r.string() : "";
  const q: Query = { kind: "query", parameters, consolidation };
  for (const e of readExts(r, (h & FLAG_Z) !== 0)) {
    if (e.eid === EXT_QUERY_ATTACHMENT && e.zbuf) q.attachment = e.zbuf;
    else if (e.eid === EXT_QUERY_BODY && e.zbuf) {
      const br = new Reader(e.zbuf);
      const encoding = readEncoding(br);
      q.body = { encoding, payload: br.take(br.remaining) };
    }
  }
  return q;
}

function readRequest(r: Reader, header: number): Request {
  const id = r.vle();
  const wireExpr = readWireExpr(r, (header & FLAG_N) !== 0, (header & FLAG_M) !== 0);
  let target = 0;
  let timeoutMs: number | undefined;
  for (const e of readExts(r, (header & FLAG_Z) !== 0)) {
    if (e.eid === EXT_QUERY_TARGET && e.z64 !== undefined) target = Number(e.z64);
    else if (e.eid === EXT_REQUEST_TIMEOUT && e.z64 !== undefined) timeoutMs = Number(e.z64);
  }
  const req: Request = { kind: "request", id, wireExpr, target, query: readQuery(r) };
  if (timeoutMs !== undefined) req.timeoutMs = timeoutMs;
  return req;
}

/** True when the byte starts a network message (as opposed to the next transport message). */
export function isNetworkHeader(header: number): boolean {
  const mid = header & 0x1f;
  return mid >= NetworkId.Interest && mid <= NetworkId.Oam;
}

export function readNetworkMessage(r: Reader): NetworkMessage {
  const header = r.u8();
  switch (header & 0x1f) {
    case NetworkId.Push:
      return readPush(r, header);
    case NetworkId.Declare:
      return readDeclare(r, header);
    case NetworkId.Interest:
      return readInterest(r, header);
    case NetworkId.Request:
      return readRequest(r, header);
    case NetworkId.Response:
      return readResponse(r, header);
    case NetworkId.ResponseFinal: {
      const requestId = r.vle();
      readExts(r, (header & FLAG_Z) !== 0);
      return { kind: "response-final", requestId };
    }
    case NetworkId.Oam: {
      const id = r.vle();
      readExts(r, (header & FLAG_Z) !== 0);
      switch (header & EXT_ENC_MASK) {
        case EXT_UNIT:
          break;
        case EXT_Z64:
          r.vleBig();
          break;
        case EXT_ZBUF:
          r.lengthPrefixed();
          break;
        default:
          throw new DecodeError("reserved OAM encoding");
      }
      return { kind: "oam", id };
    }
    default:
      throw new DecodeError(`unknown network message ${header & 0x1f}`);
  }
}

// Transport messages.

function priorityOf(exts: RawExt[]): Priority {
  for (const e of exts) {
    if ((e.eid === EXT_FRAME_QOS || e.eid === EXT_QOS_Z64) && e.z64 !== undefined) return (Number(e.z64) & 7) as Priority;
  }
  return DEFAULT_PRIORITY;
}

function readInitAck(r: Reader, header: number): InitAck {
  const version = r.u8();
  const flags = r.u8();
  const whatami = (flags & 0b11) as WhatAmI;
  const zid = r.take(1 + (flags >> 4)).slice();
  let batchSize = 0xffff;
  if ((header & 0x40) !== 0) {
    r.u8();
    batchSize = r.u8() | (r.u8() << 8);
  }
  const cookie = r.lengthPrefixed().slice();
  const out: InitAck = { kind: "init-ack", version, whatami, zid, batchSize, cookie, qos: false, patch: 0, lowLatency: false, compression: false };
  for (const e of readExts(r, (header & FLAG_Z) !== 0)) {
    if (e.eid === EXT_INIT_QOS) out.qos = true;
    else if (e.eid === EXT_INIT_PATCH && e.z64 !== undefined) out.patch = Number(e.z64);
    else if (e.eid === (0x05 | EXT_UNIT)) out.lowLatency = true;
    else if (e.eid === (0x06 | EXT_UNIT)) out.compression = true;
  }
  return out;
}

function readOpenAck(r: Reader, header: number): OpenAck {
  const lease = r.vle();
  const leaseMs = (header & 0x40) !== 0 ? lease * 1000 : lease;
  const initialSn = r.vle();
  readExts(r, (header & FLAG_Z) !== 0);
  return { kind: "open-ack", leaseMs, initialSn };
}

function readFrame(r: Reader, header: number): Frame {
  const reliable = (header & FLAG_R) !== 0;
  const sn = r.vle();
  const priority = priorityOf(readExts(r, (header & FLAG_Z) !== 0));
  const messages: NetworkMessage[] = [];
  while (r.canRead() && isNetworkHeader(r.peek())) messages.push(readNetworkMessage(r));
  return { kind: "frame", reliable, sn, priority, messages };
}

function readFragment(r: Reader, header: number): Fragment {
  const reliable = (header & FLAG_R) !== 0;
  const more = (header & FLAG_M) !== 0;
  const sn = r.vle();
  const exts = readExts(r, (header & FLAG_Z) !== 0);
  const priority = priorityOf(exts);
  const first = exts.some((e) => e.eid === EXT_FRAGMENT_FIRST);
  const drop = exts.some((e) => e.eid === EXT_FRAGMENT_DROP);
  return { kind: "fragment", reliable, more, sn, priority, first, drop, payload: r.take(r.remaining) };
}

/** Decodes the transport messages of one batch. */
export function decodeBatch(batch: Uint8Array): TransportMessage[] {
  const r = new Reader(batch);
  const out: TransportMessage[] = [];
  while (r.canRead()) {
    const header = r.u8();
    switch (header & 0x1f) {
      case TransportId.Oam: {
        const id = r.vle();
        readExts(r, (header & FLAG_Z) !== 0);
        switch (header & EXT_ENC_MASK) {
          case EXT_UNIT:
            break;
          case EXT_Z64:
            r.vleBig();
            break;
          case EXT_ZBUF:
            r.lengthPrefixed();
            break;
          default:
            throw new DecodeError("reserved OAM encoding");
        }
        out.push({ kind: "transport-oam", id });
        break;
      }
      case TransportId.Init:
        if ((header & FLAG_A) === 0) throw new DecodeError("unexpected InitSyn");
        out.push(readInitAck(r, header));
        break;
      case TransportId.Open:
        if ((header & FLAG_A) === 0) throw new DecodeError("unexpected OpenSyn");
        out.push(readOpenAck(r, header));
        break;
      case TransportId.Close: {
        const reason = r.u8();
        readExts(r, (header & FLAG_Z) !== 0);
        out.push({ kind: "close", reason, session: (header & 0x20) !== 0 });
        break;
      }
      case TransportId.KeepAlive:
        readExts(r, (header & FLAG_Z) !== 0);
        out.push({ kind: "keep-alive" });
        break;
      case TransportId.Frame:
        out.push(readFrame(r, header));
        break;
      case TransportId.Fragment:
        out.push(readFragment(r, header));
        r.skip(r.remaining);
        break;
      case TransportId.Join:
        out.push({ kind: "join" });
        r.skip(r.remaining);
        break;
      default:
        throw new DecodeError(`unknown transport message ${header & 0x1f}`);
    }
  }
  return out;
}

export interface PayloadLocation {
  /** Offset of the payload inside the network message. */
  offset: number;
  /** Declared length of the payload; the message ends with it. */
  length: number;
}

/**
 * Where the payload of a PUSH or reply PUT sits inside a network message, read from the first
 * fragment alone. Undefined when the fragment does not reach the payload's length field, the
 * payload is already complete in it, or the message has none.
 */
export function payloadLocation(firstFragment: Uint8Array): PayloadLocation | undefined {
  const r = new Reader(firstFragment);
  r.probing = true;
  try {
    readNetworkMessage(r);
  } catch {
    // The message is cut off before its payload.
  }
  return r.payloadAt === undefined ? undefined : { offset: r.payloadAt, length: r.payloadLength };
}

/** The request a Response answers, read from the first fragment of the message; undefined for any other message. */
export function responseRequestId(firstFragment: Uint8Array): number | undefined {
  if (firstFragment.byteLength === 0 || ((firstFragment[0] as number) & 0x1f) !== NetworkId.Response) return undefined;
  try {
    const r = new Reader(firstFragment);
    r.u8();
    return r.vle();
  } catch {
    return undefined;
  }
}

/** Decodes one network message that was reassembled from fragments. */
export function decodeNetworkMessage(bytes: Uint8Array): NetworkMessage {
  const r = new Reader(bytes);
  const m = readNetworkMessage(r);
  if (r.canRead()) throw new DecodeError("trailing bytes after a reassembled message");
  return m;
}

// Encoders for the messages a client sends.

export interface InitSynOptions {
  zid: Uint8Array;
  whatami?: WhatAmI;
  /** Offer the QoS extension (priority channels). */
  qos?: boolean;
  /** Offer protocol patch 1 (fragment start and drop markers). */
  patch?: boolean;
}

export function encodeInitSyn(o: InitSynOptions): Uint8Array {
  if (o.zid.byteLength < 1 || o.zid.byteLength > 16) throw new RangeError("a Zenoh id has 1 to 16 bytes");
  const w = new Writer();
  const exts: ((more: boolean) => void)[] = [];
  if (o.qos) exts.push((more) => w.u8(extHeader(0x01, EXT_UNIT, false, more)));
  if (o.patch !== false) {
    exts.push((more) => {
      w.u8(extHeader(0x07, EXT_Z64, false, more));
      w.vle(1);
    });
  }
  w.u8(TransportId.Init | (exts.length > 0 ? FLAG_Z : 0));
  w.u8(PROTOCOL_VERSION);
  w.u8(((o.zid.byteLength - 1) << 4) | (o.whatami ?? WhatAmI.Client));
  w.bytes(o.zid);
  exts.forEach((e, i) => e(i < exts.length - 1));
  return w.finish();
}

export interface OpenSynOptions {
  leaseMs: number;
  initialSn: number;
  cookie: Uint8Array;
}

export function encodeOpenSyn(o: OpenSynOptions): Uint8Array {
  const w = new Writer();
  const seconds = o.leaseMs % 1000 === 0;
  w.u8(TransportId.Open | (seconds ? 0x40 : 0));
  w.vle(seconds ? o.leaseMs / 1000 : o.leaseMs);
  w.vle(o.initialSn);
  w.lengthPrefixed(o.cookie);
  return w.finish();
}

export function encodeKeepAlive(): Uint8Array {
  return new Uint8Array([TransportId.KeepAlive]);
}

export function encodeClose(reason: number, session: boolean): Uint8Array {
  return new Uint8Array([TransportId.Close | (session ? 0x20 : 0), reason]);
}

/** A frame header followed by already-encoded network messages. */
export function encodeFrame(reliable: boolean, sn: number, networkMessages: Uint8Array[], priority?: Priority): Uint8Array {
  const w = new Writer();
  const qos = priority !== undefined && priority !== DEFAULT_PRIORITY;
  w.u8(TransportId.Frame | (reliable ? FLAG_R : 0) | (qos ? FLAG_Z : 0));
  w.vle(sn);
  if (qos) {
    w.u8(extHeader(0x01, EXT_Z64, true, false));
    w.vle(priority);
  }
  for (const m of networkMessages) w.bytes(m);
  return w.finish();
}

export function encodeDeclare(body: DeclareBody, interestId?: number): Uint8Array {
  const w = new Writer();
  w.u8(NetworkId.Declare | (interestId !== undefined ? FLAG_A : 0));
  if (interestId !== undefined) w.vle(interestId);
  const named = (we: WireExpr): number => (hasSuffix(we) ? FLAG_N : 0);
  const mapped = (we: WireExpr): number => (we.senderMapping ? FLAG_M : 0);
  const undeclareExt = (we: WireExpr | undefined): void => {
    // The wire-expression extension is mandatory on token undeclarations and optional elsewhere.
    const ext = new Writer();
    ext.u8((hasSuffix(we ?? keyExpr("")) ? 1 : 0) | (we?.senderMapping ? 2 : 0));
    ext.vle(we?.scope ?? 0);
    if (we && hasSuffix(we)) ext.bytes(new TextEncoder().encode(we.suffix));
    w.u8(extHeader(0x0f, EXT_ZBUF, true, false));
    w.lengthPrefixed(ext.finish());
  };
  switch (body.kind) {
    case "keyexpr":
      w.u8(DeclareId.KeyExpr | named(body.wireExpr)).vle(body.id);
      writeWireExpr(w, body.wireExpr);
      break;
    case "undeclare-keyexpr":
      w.u8(DeclareId.UndeclareKeyExpr).vle(body.id);
      break;
    case "subscriber":
      w.u8(DeclareId.Subscriber | named(body.wireExpr) | mapped(body.wireExpr)).vle(body.id);
      writeWireExpr(w, body.wireExpr);
      break;
    case "undeclare-subscriber":
      w.u8(DeclareId.UndeclareSubscriber | (body.wireExpr ? FLAG_Z : 0)).vle(body.id);
      if (body.wireExpr) undeclareExt(body.wireExpr);
      break;
    case "queryable": {
      const info = (body.complete ? 1 : 0) | (body.distance << 8);
      w.u8(DeclareId.Queryable | named(body.wireExpr) | mapped(body.wireExpr) | (info !== 0 ? FLAG_Z : 0)).vle(body.id);
      writeWireExpr(w, body.wireExpr);
      if (info !== 0) w.u8(extHeader(0x01, EXT_Z64, false, false)).vle(info);
      break;
    }
    case "undeclare-queryable":
      w.u8(DeclareId.UndeclareQueryable | (body.wireExpr ? FLAG_Z : 0)).vle(body.id);
      if (body.wireExpr) undeclareExt(body.wireExpr);
      break;
    case "token":
      w.u8(DeclareId.Token | named(body.wireExpr) | mapped(body.wireExpr)).vle(body.id);
      writeWireExpr(w, body.wireExpr);
      break;
    case "undeclare-token":
      w.u8(DeclareId.UndeclareToken | FLAG_Z).vle(body.id);
      undeclareExt(body.wireExpr ?? keyExpr(""));
      break;
    case "final":
      w.u8(DeclareId.Final);
      break;
  }
  return w.finish();
}

export function encodeInterest(i: { id: number; mode: InterestMode; options: number; wireExpr?: WireExpr }): Uint8Array {
  const w = new Writer();
  w.u8(NetworkId.Interest | (i.mode << 5));
  w.vle(i.id);
  if (i.mode !== InterestMode.Final) {
    let options = i.options & 0x8f;
    if (i.wireExpr) {
      options |= 0x10;
      if (hasSuffix(i.wireExpr)) options |= 0x20;
      if (i.wireExpr.senderMapping) options |= 0x40;
    }
    w.u8(options);
    if (i.wireExpr) writeWireExpr(w, i.wireExpr);
  }
  return w.finish();
}

export function encodePush(wireExpr: WireExpr, body: PushBody): Uint8Array {
  const w = new Writer();
  w.u8(NetworkId.Push | (hasSuffix(wireExpr) ? FLAG_N : 0) | (wireExpr.senderMapping ? FLAG_M : 0));
  writeWireExpr(w, wireExpr);
  if (body.kind === "put") writePut(w, body);
  else {
    w.u8(ZenohId.Del | (body.timestamp ? FLAG_T : 0) | (body.attachment ? FLAG_Z : 0));
    if (body.timestamp) writeTimestamp(w, body.timestamp);
    if (body.attachment) {
      w.u8(extHeader(0x02, EXT_ZBUF, false, false));
      w.lengthPrefixed(body.attachment);
    }
  }
  return w.finish();
}

export interface RequestOptions {
  id: number;
  wireExpr: WireExpr;
  parameters?: string;
  body?: { encoding: Encoding; payload: Uint8Array };
  attachment?: Uint8Array;
  target?: number;
  timeoutMs?: number;
  consolidation?: number;
}

export function encodeRequest(o: RequestOptions): Uint8Array {
  const w = new Writer();
  const exts: ((more: boolean) => void)[] = [];
  if (o.target) {
    exts.push((more) => {
      w.u8(extHeader(0x04, EXT_Z64, true, more));
      w.vle(o.target as number);
    });
  }
  if (o.timeoutMs !== undefined) {
    exts.push((more) => {
      w.u8(extHeader(0x06, EXT_Z64, false, more));
      w.vle(o.timeoutMs as number);
    });
  }
  w.u8(NetworkId.Request | (hasSuffix(o.wireExpr) ? FLAG_N : 0) | (o.wireExpr.senderMapping ? FLAG_M : 0) | (exts.length > 0 ? FLAG_Z : 0));
  w.vle(o.id);
  writeWireExpr(w, o.wireExpr);
  exts.forEach((e, i) => e(i < exts.length - 1));
  // Query body.
  const qexts: ((more: boolean) => void)[] = [];
  if (o.body) {
    qexts.push((more) => {
      const inner = new Writer();
      writeEncoding(inner, (o.body as { encoding: Encoding }).encoding);
      inner.bytes((o.body as { payload: Uint8Array }).payload);
      w.u8(extHeader(0x03, EXT_ZBUF, false, more));
      w.lengthPrefixed(inner.finish());
    });
  }
  if (o.attachment) {
    qexts.push((more) => {
      w.u8(extHeader(0x05, EXT_ZBUF, false, more));
      w.lengthPrefixed(o.attachment as Uint8Array);
    });
  }
  const params = o.parameters ?? "";
  const consolidation = o.consolidation ?? 0;
  w.u8(ZenohId.Query | (consolidation !== 0 ? FLAG_T : 0) | (params.length > 0 ? FLAG_E : 0) | (qexts.length > 0 ? FLAG_Z : 0));
  if (consolidation !== 0) w.vle(consolidation);
  if (params.length > 0) w.string(params);
  qexts.forEach((e, i) => e(i < qexts.length - 1));
  return w.finish();
}

// Encoders of messages a client normally receives. They serve tests and in-process peers.

export function encodeInitAck(o: {
  zid: Uint8Array;
  cookie: Uint8Array;
  whatami?: WhatAmI;
  batchSize?: number;
  qos?: boolean;
  patch?: number;
}): Uint8Array {
  const w = new Writer();
  const exts: ((more: boolean) => void)[] = [];
  if (o.qos) exts.push((more) => w.u8(extHeader(0x01, EXT_UNIT, false, more)));
  if (o.patch) {
    exts.push((more) => {
      w.u8(extHeader(0x07, EXT_Z64, false, more));
      w.vle(o.patch as number);
    });
  }
  const sized = o.batchSize !== undefined && o.batchSize !== 0xffff;
  w.u8(TransportId.Init | FLAG_A | (sized ? 0x40 : 0) | (exts.length > 0 ? FLAG_Z : 0));
  w.u8(PROTOCOL_VERSION);
  w.u8(((o.zid.byteLength - 1) << 4) | (o.whatami ?? WhatAmI.Router));
  w.bytes(o.zid);
  if (sized) {
    // Resolution byte (32-bit sequence numbers and request ids), then the batch size.
    w.u8(0x0a);
    w.u8((o.batchSize as number) & 0xff).u8(((o.batchSize as number) >> 8) & 0xff);
  }
  w.lengthPrefixed(o.cookie);
  exts.forEach((e, i) => e(i < exts.length - 1));
  return w.finish();
}

export function encodeOpenAck(o: { leaseMs: number; initialSn: number }): Uint8Array {
  const w = new Writer();
  const seconds = o.leaseMs % 1000 === 0;
  w.u8(TransportId.Open | FLAG_A | (seconds ? 0x40 : 0));
  w.vle(seconds ? o.leaseMs / 1000 : o.leaseMs);
  w.vle(o.initialSn);
  return w.finish();
}

export function encodeFragment(o: {
  reliable: boolean;
  more: boolean;
  sn: number;
  first?: boolean;
  drop?: boolean;
  /** Priority channel, written when QoS is negotiated and the priority is not the default. */
  priority?: Priority;
  payload: Uint8Array;
}): Uint8Array {
  const w = new Writer();
  const exts: ((more: boolean) => void)[] = [];
  if (o.priority !== undefined && o.priority !== DEFAULT_PRIORITY) {
    const priority = o.priority;
    exts.push((more) => {
      w.u8(extHeader(0x01, EXT_Z64, true, more));
      w.vle(priority);
    });
  }
  if (o.first) exts.push((more) => w.u8(extHeader(0x02, EXT_UNIT, false, more)));
  if (o.drop) exts.push((more) => w.u8(extHeader(0x03, EXT_UNIT, false, more)));
  w.u8(TransportId.Fragment | (o.reliable ? FLAG_R : 0) | (o.more ? FLAG_M : 0) | (exts.length > 0 ? FLAG_Z : 0));
  w.vle(o.sn);
  exts.forEach((e, i) => e(i < exts.length - 1));
  w.bytes(o.payload);
  return w.finish();
}

export function encodeResponse(o: { requestId: number; wireExpr: WireExpr; body: PushBody | { kind: "err"; payload: Uint8Array; encoding?: Encoding } }): Uint8Array {
  const w = new Writer();
  w.u8(NetworkId.Response | (hasSuffix(o.wireExpr) ? FLAG_N : 0) | (o.wireExpr.senderMapping ? FLAG_M : 0));
  w.vle(o.requestId);
  writeWireExpr(w, o.wireExpr);
  if (o.body.kind === "err") {
    w.u8(ZenohId.Err | (o.body.encoding ? FLAG_E : 0));
    if (o.body.encoding) writeEncoding(w, o.body.encoding);
    w.lengthPrefixed(o.body.payload);
  } else {
    w.u8(ZenohId.Reply);
    if (o.body.kind === "put") writePut(w, o.body);
    else w.u8(ZenohId.Del);
  }
  return w.finish();
}

export function encodeResponseFinal(requestId: number): Uint8Array {
  return new Writer().u8(NetworkId.ResponseFinal).vle(requestId).finish();
}
