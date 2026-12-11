// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Records raw rmw_zenoh samples (key expression, attachment, CDR bytes) published by rclcpp
// nodes, through a private rmw_zenohd router, into a fixture directory with a manifest.
//
//   pixi run capture-fixtures [--set fixtures|bench|rpc|all] [--out dir] [--only name,name]
//
// `fixtures` (the default set, written to test/fixtures/cdr) records one message of each fixture
// type from bench/publisher's fixture_pub. `rpc` records service and action payloads: an rclcpp
// client calls a proxy that this tool serves as a Zenoh queryable; each request is recorded and
// forwarded to the real rclcpp server, and the server's reply is recorded and returned. `--only`
// records just the named fixtures of a topic set and keeps the others in the manifest. `bench`
// records the large payloads of the codec benchmarks into bench/build/codec-payloads. No rclpy.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { ArmStartContext } from "../bench/src/arm.js";
import { rosEnv, startRmwZenohd } from "../bench/src/arms/common.js";
import { BUILD_DIR, REPO_ROOT, RESULTS_DIR } from "../bench/src/paths.js";
import { ProcessSet, sleep, waitForLog, type Managed } from "../bench/src/proc.js";
import { zidHex } from "../bench/pages/ros-token.js";
import { Session } from "../src/zenoh/index.js";

export interface FixtureEntry {
  /** Unique name; the payload is `<name>.cdr`. */
  name: string;
  /** How the sample travelled: a topic publication, a service request or reply. */
  kind: "topic" | "service-request" | "service-response";
  /** The message type the payload decodes as, `pkg/msg/Name` (parts of services use `pkg/srv/Name_Request` and so on). */
  type: string;
  /** The interface the key expression's type name and hash belong to (service types for service parts). */
  interface: string;
  /** Key expression of the Zenoh sample, query or reply. */
  keyexpr: string;
  /** The 33-byte rmw_zenoh attachment as hex, when one was present. */
  attachment: string | null;
  file: string;
  bytes: number;
}

const PIXI_BIN = (name: string): string => path.join(BUILD_DIR, "publisher", name);
const hex = (b: Uint8Array | undefined): string | null => (b ? Buffer.from(b).toString("hex") : null);

/** `pkg::msg::dds_::Name_` to `pkg/msg/Name`. */
export function interfaceFromKey(typeSegment: string): string {
  const m = /^([^:]+)::([^:]+)::dds_::(.+)_$/.exec(typeSegment);
  if (!m) throw new Error(`not a DDS type name: ${typeSegment}`);
  return `${m[1]}/${m[2]}/${m[3]}`;
}

/** Splits a topic key `<domain>/<topic>/<type>/<hash>[/_buf_cpu]` into its parts. */
export function parseKey(key: string): { topic: string; type: string; hash: string; buffer: boolean } {
  const parts = key.split("/");
  const buffer = parts.at(-1) === "_buf_cpu";
  if (buffer) parts.pop();
  const hash = parts.pop() as string;
  const type = parts.pop() as string;
  return { topic: parts.slice(1).join("/"), type, hash, buffer };
}

async function startEnv(runName: string): Promise<{ ctx: ArmStartContext; processes: ProcessSet; env: Record<string, string>; ws: string; runDir: string }> {
  const runDir = path.join(RESULTS_DIR, "logs", `capture-${runName}-${Date.now()}`);
  mkdirSync(runDir, { recursive: true });
  const processes = new ProcessSet();
  const ctx = { runDir, processes } as unknown as ArmStartContext;
  const { port, wsPort } = await startRmwZenohd(ctx, { ws: true });
  return { ctx, processes, env: rosEnv(port), ws: `ws://127.0.0.1:${wsPort}`, runDir };
}

function spawnRos(processes: ProcessSet, env: Record<string, string>, runDir: string, name: string, bin: string, args: string[]): Managed {
  return processes.spawn(name, PIXI_BIN(bin), args, { env, logPath: path.join(runDir, `${name}.log`) });
}

function writeEntry(outDir: string, entry: Omit<FixtureEntry, "file" | "bytes">, payload: Uint8Array): FixtureEntry {
  const file = `${entry.name}.cdr`;
  writeFileSync(path.join(outDir, file), payload);
  return { ...entry, file, bytes: payload.byteLength };
}

/** Records the first sample of every topic the fixture publisher lists in its manifest. */
async function captureTopics(set: "fixtures" | "bench", outDir: string, only: ReadonlySet<string> | null): Promise<FixtureEntry[]> {
  const { processes, env, ws, runDir } = await startEnv(set);
  const entries: FixtureEntry[] = [];
  try {
    const manifestPath = path.join(runDir, "manifest.csv");
    const pub = spawnRos(processes, env, runDir, "fixture_pub", "fixture_pub", ["--set", set, "--manifest", manifestPath]);
    await waitForLog(pub, /fixture_pub ready/, 60000);
    const topics = readFileSync(manifestPath, "utf8")
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => l.split(",") as [string, string])
      .filter(([t]) => only === null || only.has(t.replace(/^fixture\//, "").replace(/\//g, "_")));
    if (topics.length === 0) throw new Error("no fixture topic matches --only");
    // rmw_zenoh publishes messages with array fields only while a ROS subscription exists.
    const sink = spawnRos(processes, env, runDir, "bench_sink", "bench_sink", topics.map(([t, ty]) => `${t},${ty}`));
    await waitForLog(sink, /bench_sink ready/, 30000);

    const session = await Session.open(ws, { onWarning: (m) => console.warn("warning:", m) });
    const seen = new Map<string, { key: string; payload: Uint8Array; attachment?: Uint8Array }>();
    session.declareSubscriber("0/fixture/**", (s) => {
      if (s.kind !== "put") return;
      const { topic } = parseKey(s.keyexpr);
      if (seen.has(topic)) return;
      const copy = new Uint8Array(s.payload);
      const rec: { key: string; payload: Uint8Array; attachment?: Uint8Array } = { key: s.keyexpr, payload: copy };
      if (s.attachment) rec.attachment = new Uint8Array(s.attachment);
      seen.set(topic, rec);
    });
    const deadline = Date.now() + 120000;
    while (seen.size < topics.length && Date.now() < deadline) await sleep(200);
    session.close();
    for (const [topic, type] of topics) {
      const got = seen.get(topic);
      if (!got) throw new Error(`no sample captured for ${topic}`);
      const parsed = parseKey(got.key);
      const iface = interfaceFromKey(parsed.type);
      if (iface !== type) throw new Error(`${topic}: key says ${iface}, publisher says ${type}`);
      const name = topic.replace(/^fixture\//, "").replace(/\//g, "_");
      entries.push(writeEntry(outDir, { name, kind: "topic", type, interface: type, keyexpr: got.key, attachment: hex(got.attachment) }, got.payload));
      console.log(`captured ${name} (${got.payload.byteLength} bytes)${parsed.buffer ? " [_buf_cpu]" : ""}`);
    }
  } finally {
    await processes.stopAll();
    const left = processes.survivors();
    if (left.length > 0) {
      console.error(`processes left running: ${left.join(", ")}`);
      process.exitCode = 1;
    }
  }
  return entries;
}

interface Capture {
  key: string;
  payload: Uint8Array;
  attachment?: Uint8Array;
}

/** Service and action payloads through a proxy queryable between rclcpp clients and servers. */
async function captureRpc(outDir: string): Promise<FixtureEntry[]> {
  const { processes, env, ws, runDir } = await startEnv("rpc");
  const entries: FixtureEntry[] = [];
  try {
    const server = spawnRos(processes, env, runDir, "fixture_rpc_server", "fixture_rpc", ["serve"]);
    await waitForLog(server, /fixture_rpc serving/, 30000);
    // Feedback and status are published only while a ROS subscription exists.
    const sink = spawnRos(processes, env, runDir, "bench_sink", "bench_sink", [
      "fixture/rpc/fibonacci/_action/feedback,example_interfaces/action/Fibonacci_FeedbackMessage",
      "fixture/rpc/fibonacci/_action/status,action_msgs/msg/GoalStatusArray",
    ]);
    await waitForLog(sink, /bench_sink ready/, 30000);
    await sleep(1500);

    const session = await Session.open(ws, { onWarning: (m) => console.warn("warning:", m) });
    const requests = new Map<string, Capture>();
    const responses = new Map<string, Capture>();
    const topicSamples = new Map<string, Capture>();

    session.declareSubscriber("0/fixture/rpc/fibonacci/_action/**", (s) => {
      if (s.kind !== "put") return;
      const { topic } = parseKey(s.keyexpr);
      // The first status sample is an empty list; keep the first one that lists a goal.
      const isStatus = topic.endsWith("/status");
      if (isStatus && s.payload.byteLength <= 12) return;
      if (topicSamples.has(topic)) return;
      const rec: Capture = { key: s.keyexpr, payload: new Uint8Array(s.payload) };
      if (s.attachment) rec.attachment = new Uint8Array(s.attachment);
      topicSamples.set(topic, rec);
    });

    session.declareQueryable("0/fixture/proxy/**", (q) => {
      const real = q.keyexpr.replace("0/fixture/proxy/", "0/fixture/rpc/");
      const service = parseKey(q.keyexpr).topic.replace(/^fixture\/proxy\//, "");
      if (!q.payload) {
        q.finish();
        return;
      }
      // One capture per service name; later calls are still forwarded so the client proceeds.
      if (!requests.has(service)) {
        const rec: Capture = { key: q.keyexpr, payload: new Uint8Array(q.payload) };
        if (q.attachment) rec.attachment = new Uint8Array(q.attachment);
        requests.set(service, rec);
      }
      const opts: Parameters<Session["get"]>[1] = { payload: q.payload, timeoutMs: 8000 };
      if (q.attachment) opts.attachment = q.attachment;
      if (q.parameters) opts.parameters = q.parameters;
      void session.get(real, opts).then((replies) => {
        for (const r of replies) {
          if (r.kind !== "put") continue;
          if (!responses.has(service)) {
            const rec: Capture = { key: r.keyexpr, payload: new Uint8Array(r.payload) };
            if (r.attachment) rec.attachment = new Uint8Array(r.attachment);
            responses.set(service, rec);
          }
          const ropts: { attachment?: Uint8Array; keyexpr?: string } = { keyexpr: q.keyexpr };
          if (r.attachment) ropts.attachment = r.attachment;
          q.reply(r.payload, ropts);
        }
        q.finish();
      });
    }, { complete: true });

    // rmw_zenoh clients query only services they see in the graph, so the proxy advertises a server
    // token for each real service under the proxy name.
    const zid = zidHex(session.zid);
    session.declareToken(`@ros2_lv/0/${zid}/0/0/NN/%/%/fixture_proxy`);
    let entity = 1;
    session.livelinessSubscribe("@ros2_lv/0/*/*/*/SS/%/%/fixture_rpc_server/**", (e) => {
      if (e.kind !== "alive") return;
      const rest = e.keyexpr.split("/").slice(9).join("/").replace("%fixture%rpc%", "%fixture%proxy%");
      session.declareToken(`@ros2_lv/0/${zid}/0/${entity++}/SS/%/%/fixture_proxy/${rest}`);
    });
    await sleep(500);
    const client = spawnRos(processes, env, runDir, "fixture_rpc_client", "fixture_rpc", ["call"]);
    await waitForLog(client, /fixture_rpc calling/, 30000);
    const wanted = ["add_two_ints", "set_bool", "trigger", "fibonacci/_action/send_goal", "fibonacci/_action/get_result", "fibonacci/_action/cancel_goal"];
    const deadline = Date.now() + 90000;
    const done = (): boolean => wanted.every((w) => requests.has(w) && responses.has(w)) && topicSamples.size >= 2;
    while (!done() && Date.now() < deadline) await sleep(250);
    session.close();
    const missing = wanted.filter((w) => !requests.has(w) || !responses.has(w));
    if (missing.length > 0 || topicSamples.size < 2) {
      throw new Error(`incomplete capture: missing ${missing.join(", ")}; topics ${[...topicSamples.keys()].join(", ")}`);
    }

    const service = (svc: string, short: string, iface: string): void => {
      for (const [part, map, kind] of [
        ["Request", requests, "service-request"],
        ["Response", responses, "service-response"],
      ] as const) {
        const c = map.get(short) as Capture;
        const name = `${short.replace(/\//g, "_").replace(/^fibonacci__action_/, "action_")}_${part.toLowerCase()}`;
        entries.push(writeEntry(outDir, { name, kind, type: `${iface}_${part}`, interface: iface, keyexpr: c.key, attachment: hex(c.attachment) }, c.payload));
        console.log(`captured ${name} (${c.payload.byteLength} bytes) for ${svc}`);
      }
    };
    service("AddTwoInts", "add_two_ints", "example_interfaces/srv/AddTwoInts");
    service("SetBool", "set_bool", "example_interfaces/srv/SetBool");
    service("Trigger", "trigger", "example_interfaces/srv/Trigger");
    service("Fibonacci SendGoal", "fibonacci/_action/send_goal", "example_interfaces/action/Fibonacci_SendGoal");
    service("Fibonacci GetResult", "fibonacci/_action/get_result", "example_interfaces/action/Fibonacci_GetResult");
    service("CancelGoal", "fibonacci/_action/cancel_goal", "action_msgs/srv/CancelGoal");
    for (const [topic, c] of topicSamples) {
      const parsed = parseKey(c.key);
      const iface = interfaceFromKey(parsed.type);
      const name = `action_${topic.endsWith("/feedback") ? "feedback" : "status"}`;
      entries.push(writeEntry(outDir, { name, kind: "topic", type: iface, interface: iface, keyexpr: c.key, attachment: hex(c.attachment) }, c.payload));
      console.log(`captured ${name} (${c.payload.byteLength} bytes)`);
    }
  } finally {
    await processes.stopAll();
    const left = processes.survivors();
    if (left.length > 0) {
      console.error(`processes left running: ${left.join(", ")}`);
      process.exitCode = 1;
    }
  }
  return entries;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { set: { type: "string", default: "fixtures" }, out: { type: "string" }, only: { type: "string" } } });
  const set = values.set as string;
  const known = ["fixtures", "rpc", "bench", "all"];
  if (!known.includes(set)) throw new Error(`--set must be one of ${known.join(", ")}`);
  const defaultOut = (s: string): string => (s === "bench" ? path.join(BUILD_DIR, "codec-payloads") : path.join(REPO_ROOT, "test/fixtures/cdr"));
  const plan: ("fixtures" | "rpc" | "bench")[] = set === "all" ? ["fixtures", "rpc"] : [set as "fixtures" | "rpc" | "bench"];
  const only = values.only ? new Set(values.only.split(",")) : null;
  const byDir = new Map<string, FixtureEntry[]>();
  for (const s of plan) {
    const out = values.out ?? defaultOut(s);
    mkdirSync(out, { recursive: true });
    const entries = s === "rpc" ? await captureRpc(out) : await captureTopics(s, out, only);
    byDir.set(out, [...(byDir.get(out) ?? []), ...entries]);
  }
  for (const [out, entries] of byDir) {
    const manifestFile = path.join(out, "manifest.json");
    // A run of one set keeps the entries of the sets already in the manifest.
    let existing: FixtureEntry[] = [];
    try {
      existing = (JSON.parse(readFileSync(manifestFile, "utf8")) as { fixtures: FixtureEntry[] }).fixtures;
    } catch {
      // first run
    }
    const names = new Set(entries.map((e) => e.name));
    const merged = [...existing.filter((e) => !names.has(e.name)), ...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const stale of existing.filter((e) => !merged.some((m) => m.name === e.name))) rmSync(path.join(out, stale.file), { force: true });
    writeFileSync(manifestFile, JSON.stringify({ fixtures: merged }, null, 1) + "\n");
    console.log(`wrote ${merged.length} fixtures to ${out}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    },
  );
}
