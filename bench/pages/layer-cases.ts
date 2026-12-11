// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Per-layer CPU cost of one message, each layer alone. Captured link payloads are replayed through
// the zenoh layer's receive path (a Session on a scripted link), through the ros layer from the
// Sample it receives to the handler (and from publish to the transport's put), and through the cdr
// codecs. This module holds the cases; layer-overhead.ts serves them to the harness.

import { createCodecs, standardRegistry } from "../../src/cdr/index.js";
import { ATTACHMENT_SIZE, createContext, createNode, QoS, type Node, type RosContext } from "../../src/ros/index.js";
import { Session, type Declaration, type LinkSocket, type Publisher, type Sample, type SampleTiming, type Subscription, type Transport } from "../../src/zenoh/index.js";
import { encodeDeclare, encodeFragment, encodeFrame, encodeInitAck, encodeOpenAck, encodePush, keyExpr, type WireExpr } from "../../src/zenoh/messages.js";
import { TimingTransport } from "./timing-transport.js";
import { hold, type NsSummary } from "./timing.js";

export type LayerName = "transport" | "ros" | "codec" | "instrument";

export interface CaseInfo {
  id: string;
  layer: LayerName;
  op: string;
  payload: string;
  /** Size of the CDR payload the case moves. */
  bytes: number;
}

export interface CaseResult extends CaseInfo {
  batch: number;
  batches: number;
  ns: NsSummary;
  /** Facts about the replayed message that the timing depends on (link messages, alignment copies). */
  detail: Record<string, number | string | boolean>;
  error?: string;
}

export interface TokenCost {
  entity: string;
  tokens: { keyexpr: string; keyBytes: number; declareBytes: number }[];
  subscribers: number;
}

export interface FixedCosts {
  attachmentBytes: number;
  /** Bytes a Push message gains from the attachment and from the key expression, per replayed payload. */
  push: { payload: string; payloadBytes: number; keyexprBytes: number; withoutAttachment: number; withAttachment: number; mappedKeyWithAttachment: number }[];
  tokens: TokenCost[];
}

export interface Fixture {
  name: string;
  type: string;
  keyexpr: string;
  attachment: Uint8Array;
  /** The CDR payload placed so that its body is 8-byte aligned in memory, as the transport delivers it. */
  cdr: Uint8Array;
}

export interface PreparedCase {
  run: () => unknown;
  detail?: Record<string, number | string | boolean>;
}

export interface CaseDef extends CaseInfo {
  setup: () => Promise<PreparedCase>;
}

const registry = standardRegistry();
const codecs = createCodecs(registry, "compiled");
/** The replayed payloads by name; the page fills it from the captured fixtures. */
export const fixtures = new Map<string, Fixture>();
const sessions: Session[] = [];

/** Closes the sessions the cases opened. */
export function closeSessions(): void {
  for (const s of sessions) s.close();
  sessions.length = 0;
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const hex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

/** A copy of `bytes` at byteOffset 4 (mod 8) in its own buffer. */
export function alignedCopy(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(new ArrayBuffer(bytes.length + 16), 4, bytes.length);
  out.set(bytes);
  return out;
}

function fixture(name: string): Fixture {
  const f = fixtures.get(name);
  if (!f) throw new Error(`payload ${name} is not available; run capture-fixtures --set bench`);
  return f;
}

/** A link the Session believes is a router: it answers the handshake and swallows everything else. */
class ScriptedLink implements LinkSocket {
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  /** Link messages the session sent. */
  sent = 0;

  send(data: Uint8Array): void {
    this.sent++;
    const id = (data[0] as number) & 0x1f;
    if (id === 0x01) this.deliver(encodeInitAck({ zid: Uint8Array.from([9, 9, 9, 9]), cookie: Uint8Array.from([1, 2, 3]), patch: 1 }));
    else if (id === 0x02) this.deliver(encodeOpenAck({ leaseMs: 60_000, initialSn: 77 }));
  }

  close(): void {
    this.readyState = 3;
  }

  connect(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  deliver(batch: Uint8Array): void {
    this.onmessage?.({ data: batch.buffer.slice(batch.byteOffset, batch.byteOffset + batch.byteLength) });
  }
}

async function openSession(timing: boolean): Promise<{ session: Session; link: ScriptedLink }> {
  const link = new ScriptedLink();
  const opened = Session.open("ws://scripted", { createSocket: () => link, reconnect: false, timing, onWarning: (m) => console.warn(m) });
  link.connect();
  const session = await opened;
  sessions.push(session);
  return { session, link };
}

/** Link messages a router sends for one Push: one frame, or fragments of a batch each. */
function linkMessages(push: Uint8Array): ArrayBuffer[] {
  const own = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  if (push.byteLength + 16 <= 0xffff) return [own(encodeFrame(true, 1, [push]))];
  const out: ArrayBuffer[] = [];
  const chunk = 0xffff - 16;
  for (let at = 0, sn = 1; at < push.byteLength; at += chunk, sn++) {
    const end = Math.min(push.byteLength, at + chunk);
    out.push(own(encodeFragment({ reliable: true, more: end < push.byteLength, sn, first: at === 0, payload: push.subarray(at, end) })));
  }
  return out;
}

async function transportRx(f: Fixture, opts: { timing: boolean; mapped: boolean }): Promise<PreparedCase> {
  const { session, link } = await openSession(opts.timing);
  let got: Sample | undefined;
  session.declareSubscriber(f.keyexpr, (s) => {
    got = s;
  });
  let wire: WireExpr = keyExpr(f.keyexpr);
  if (opts.mapped) {
    link.deliver(encodeFrame(true, 1, [encodeDeclare({ kind: "keyexpr", id: 7, wireExpr: keyExpr(f.keyexpr) })]));
    wire = { scope: 7, suffix: "", senderMapping: true };
  }
  const messages = linkMessages(encodePush(wire, { kind: "put", payload: f.cdr, attachment: f.attachment }));
  const events = messages.map((data) => ({ data }));
  const deliver = (): Sample | undefined => {
    for (const ev of events) link.onmessage?.(ev);
    return got;
  };
  const realignedBefore = session.stats.payloadsRealigned;
  const first = deliver();
  if (!first || first.payload.byteLength !== f.cdr.byteLength || first.payload.some((b, i) => b !== f.cdr[i])) throw new Error(`${f.name}: the session did not deliver the replayed payload intact`);
  const detail = { linkMessages: messages.length, linkBytes: messages.reduce((n, b) => n + b.byteLength, 0), realigned: session.stats.payloadsRealigned > realignedBefore, payloadOffsetMod8: first.payload.byteOffset % 8, hasAttachment: first.attachment?.byteLength === ATTACHMENT_SIZE };
  return { run: deliver, detail };
}

async function transportTx(f: Fixture): Promise<PreparedCase> {
  const { session, link } = await openSession(false);
  const pub = session.declarePublisher(f.keyexpr);
  const before = link.sent;
  pub.put(f.cdr, { attachment: f.attachment });
  return { run: () => pub.put(f.cdr, { attachment: f.attachment }), detail: { linkMessages: link.sent - before } };
}

/** A transport that only records what the ros layer declares and hands the test the subscribers' handlers. */
class InjectTransport implements Transport {
  state: Transport["state"] = "open";
  readonly zid = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  readonly handlers: ((s: Sample) => void)[] = [];
  readonly tokens: string[] = [];
  puts = 0;
  private nextId = 1;
  onState(): () => void {
    return () => undefined;
  }
  declareSubscriber(_key: string, handler: (s: Sample) => void): Subscription {
    this.handlers.push(handler);
    return { id: this.nextId++, undeclare: () => undefined };
  }
  declarePublisher(keyexpr: string): Publisher {
    return {
      id: this.nextId++,
      keyexpr,
      put: () => {
        this.puts++;
        return true;
      },
      undeclare: () => undefined,
    };
  }
  put(): boolean {
    this.puts++;
    return true;
  }
  declareQueryable(): Subscription {
    return { id: this.nextId++, undeclare: () => undefined };
  }
  get(): Promise<never[]> {
    return Promise.resolve([]);
  }
  declareToken(keyexpr: string): Declaration {
    this.tokens.push(keyexpr);
    return { id: this.nextId++, undeclare: () => undefined };
  }
  livelinessGet(): Promise<string[]> {
    return Promise.resolve([]);
  }
  livelinessSubscribe(): Subscription {
    return { id: this.nextId++, undeclare: () => undefined };
  }
  close(): void {
    this.state = "closed";
  }
}

function rosNode(transport: Transport): { ctx: RosContext; node: Node } {
  const ctx = createContext(transport, {
    onError: (e) => {
      throw e;
    },
  });
  return { ctx, node: createNode(ctx, { name: "layer_bench" }) };
}

type RosRxVariant = "volatile" | "transient-local" | "timing-transport" | "baseline";

/** From the Sample a subscriber receives to the ros layer's handler, for a volatile or transient-local raw subscription. */
async function rosRx(f: Fixture, variant: RosRxVariant): Promise<PreparedCase> {
  const inject = new InjectTransport();
  const timing = new TimingTransport(inject);
  const transport: Transport = variant === "timing-transport" ? timing : inject;
  const { node } = rosNode(transport);
  let delivered = 0;
  let last: Uint8Array | undefined;
  let lastTiming: SampleTiming | undefined;
  const handler = (payload: Uint8Array): void => {
    delivered++;
    last = payload;
    if (variant === "timing-transport") lastTiming = timing.current;
  };
  const attachment = f.attachment.slice();
  const dv = new DataView(attachment.buffer);
  const sample: Sample = { keyexpr: f.keyexpr, kind: "put", payload: f.cdr, attachment };
  if (variant === "timing-transport") sample.timing = { firstFragmentAt: 1, lastFragmentAt: 2, reassembledAt: 3 };
  let seq = 1000;
  if (variant === "baseline") {
    return { run: () => {
      dv.setUint32(0, ++seq, true);
      handler(sample.payload);
      return delivered;
    }, detail: {} };
  }
  node.createRawSubscription("/layer_bench/rx", f.type, handler, variant === "transient-local" ? { qos: QoS.transientLocal } : {});
  // The history query of a transient-local subscription resolves empty; the live path is measured.
  await sleep(10);
  const deliver = inject.handlers[0] as (s: Sample) => void;
  const run = (): unknown => {
    dv.setUint32(0, ++seq, true);
    deliver(sample);
    return delivered;
  };
  run();
  if (delivered !== 1 || last !== f.cdr) throw new Error(`${f.name}: the ros layer did not hand over the replayed payload (${variant})`);
  hold(lastTiming);
  return { run, detail: { subscribers: inject.handlers.length } };
}

async function rosTx(f: Fixture, encode: boolean): Promise<PreparedCase> {
  const inject = new InjectTransport();
  const { node } = rosNode(inject);
  const pub = node.createPublisher("/layer_bench/tx", f.type);
  const value = codecs.decode<never>(f.type, f.cdr);
  const run = encode ? (): unknown => pub.publish(value) : (): unknown => pub.publishRaw(f.cdr);
  run();
  if (inject.puts !== 1) throw new Error(`${f.name}: the ros publisher did not put`);
  return { run, detail: {} };
}

function codecCase(f: Fixture, op: "decode" | "encode"): PreparedCase {
  const value = codecs.decode<never>(f.type, f.cdr);
  return { run: op === "decode" ? () => codecs.decode(f.type, f.cdr) : () => codecs.encode(f.type, value), detail: {} };
}

const RX = ["bench_joint_state", "bench_point_cloud2_1mb", "bench_image_640x480"] as const;
const TX = ["bench_twist_stamped", "bench_pose_stamped"] as const;

export function defs(): CaseDef[] {
  const out: CaseDef[] = [];
  const add = (layer: LayerName, op: string, payload: string, setup: () => Promise<PreparedCase>): void => {
    const f = fixtures.get(payload);
    out.push({ id: `${layer}/${op}/${payload}`, layer, op, payload, bytes: f?.cdr.byteLength ?? 0, setup });
  };
  for (const p of RX) {
    add("transport", "receive to Sample", p, () => transportRx(fixture(p), { timing: false, mapped: false }));
    if (p !== "bench_image_640x480") add("transport", "receive to Sample, timing on", p, () => transportRx(fixture(p), { timing: true, mapped: false }));
  }
  add("transport", "receive to Sample, key by id", "bench_joint_state", () => transportRx(fixture("bench_joint_state"), { timing: false, mapped: true }));
  for (const p of TX) add("transport", "publisher.put with attachment", p, () => transportTx(fixture(p)));
  for (const p of RX) {
    add("ros", "dispatch, volatile", p, () => rosRx(fixture(p), "volatile"));
    add("ros", "dispatch, transient local", p, () => rosRx(fixture(p), "transient-local"));
  }
  for (const p of ["bench_joint_state", "bench_point_cloud2_1mb"]) add("ros", "dispatch, volatile, timing transport", p, () => rosRx(fixture(p), "timing-transport"));
  add("ros", "baseline: sequence bump and handler call, no ros layer", "bench_joint_state", () => rosRx(fixture("bench_joint_state"), "baseline"));
  for (const p of TX) {
    add("ros", "publishRaw to put (encode excluded)", p, () => rosTx(fixture(p), false));
    add("ros", "publish to put (encode included)", p, () => rosTx(fixture(p), true));
  }
  for (const p of RX) add("codec", "decode", p, async () => codecCase(fixture(p), "decode"));
  for (const p of TX) add("codec", "encode", p, async () => codecCase(fixture(p), "encode"));
  const clock = async (read: () => number): Promise<PreparedCase> => ({ run: read });
  add("instrument", "performance.now() read", "-", () => clock(() => performance.now()));
  add("instrument", "epoch clock read (timeOrigin + now)", "-", () => clock(() => performance.timeOrigin + performance.now()));
  return out;
}

const utf8 = (s: string): number => new TextEncoder().encode(s).length;

export async function fixedCosts(): Promise<FixedCosts> {
  const push: FixedCosts["push"] = [];
  for (const name of [...RX, ...TX]) {
    const f = fixture(name);
    const bare = encodePush(keyExpr(f.keyexpr), { kind: "put", payload: f.cdr }).byteLength;
    const withAtt = encodePush(keyExpr(f.keyexpr), { kind: "put", payload: f.cdr, attachment: f.attachment }).byteLength;
    const mapped = encodePush({ scope: 7, suffix: "", senderMapping: true }, { kind: "put", payload: f.cdr, attachment: f.attachment }).byteLength;
    push.push({ payload: name, payloadBytes: f.cdr.byteLength, keyexprBytes: utf8(f.keyexpr), withoutAttachment: bare, withAttachment: withAtt, mappedKeyWithAttachment: mapped });
  }
  const tokens: TokenCost[] = [];
  const entity = (label: string, create: (node: Node) => void): void => {
    const inject = new InjectTransport();
    const { node } = rosNode(inject);
    const nodeTokens = inject.tokens.length;
    const handlers = inject.handlers.length;
    create(node);
    const made = label === "node" ? inject.tokens.slice(0, nodeTokens) : inject.tokens.slice(nodeTokens);
    tokens.push({
      entity: label,
      tokens: made.map((k, i) => ({ keyexpr: k, keyBytes: utf8(k), declareBytes: encodeDeclare({ kind: "token", id: i + 1, wireExpr: keyExpr(k) }).byteLength })),
      subscribers: label === "node" ? 0 : inject.handlers.length - handlers,
    });
  };
  entity("node", () => undefined);
  entity("publisher, volatile", (n) => n.createPublisher("/layer_bench/p", "geometry_msgs/msg/TwistStamped"));
  entity("publisher, transient local", (n) => n.createPublisher("/layer_bench/p", "geometry_msgs/msg/TwistStamped", { qos: QoS.transientLocal }));
  entity("subscription, volatile (JointState)", (n) => n.createRawSubscription("/layer_bench/s", "sensor_msgs/msg/JointState", () => undefined));
  entity("subscription, buffer fields (PointCloud2)", (n) => n.createRawSubscription("/layer_bench/s", "sensor_msgs/msg/PointCloud2", () => undefined));
  entity("subscription, transient local (JointState)", (n) => n.createRawSubscription("/layer_bench/s", "sensor_msgs/msg/JointState", () => undefined, { qos: QoS.transientLocal }));
  entity("service client", (n) => n.createClient("/layer_bench/c", "example_interfaces/srv/AddTwoInts"));
  return { attachmentBytes: ATTACHMENT_SIZE, push, tokens };
}
