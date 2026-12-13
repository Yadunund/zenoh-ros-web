// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { createNode, QoS, type Node } from "zenoh-ros-web/ros";
import { Session } from "zenoh-ros-web/zenoh";
import { C, COLUMNS, HELD, STOPPED, STRIDE, type Outcome } from "./model";
import { LATCHED, type Store } from "./store";

export interface Status {
  state: "running" | "paused" | "stopped";
  cycle: number;
  phase: number;
  start: number;
  speed: number;
  rate: number;
  attempt: number;
  armed: string;
  slot: number;
  pallet: string;
  message: string;
}

export type LinkState = "connecting" | "open" | "reconnecting";

const FULL_HISTORY = { ...QoS.transientLocal, depth: LATCHED };
const RECORDINGS = { ...QoS.transientLocal, depth: 32 };
const seconds = (s: { sec: number; nanosec: number }): number => s.sec + s.nanosec / 1e9;

/** The page's ROS node: it fills the store and keeps the latest status. Handlers only store; painting happens per frame. */
export class Link {
  state: LinkState = "connecting";
  attempts = 0;
  status: Status | null = null;
  /** The URDF text, once received. */
  description = "";
  node: Node | null = null;
  /** Newest stamp minus the page's clock, seconds: what turns "now" into data time. */
  skew = -Infinity;
  private readonly row = new Float32Array(STRIDE);
  private lastKept = 0;
  private stillSince = 0;
  private readonly ready: ((node: Node) => void)[] = [];

  constructor(
    readonly url: string,
    private readonly store: Store,
  ) {}

  /** Calls `fn` with the node once the router has been reached. */
  onReady(fn: (node: Node) => void): void {
    if (this.node) fn(this.node);
    else this.ready.push(fn);
  }

  async open(): Promise<void> {
    for (;;) {
      this.attempts++;
      try {
        const session = await Session.open(this.url);
        session.onState((e) => {
          this.state = e.state === "open" ? "open" : "reconnecting";
        });
        this.state = "open";
        this.node = createNode(session, { name: "workcell_inspector" });
        this.subscribe(this.node);
        for (const fn of this.ready.splice(0)) fn(this.node);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
  }

  private subscribe(node: Node): void {
    const row = this.row;
    node.createSubscription("/robot_description", "std_msgs/msg/String", (m) => (this.description = m.data), { qos: QoS.transientLocal });
    node.createSubscription("/tool/wrench", "geometry_msgs/msg/WrenchStamped", (m) => {
      const f = m.wrench.force;
      row[C.fx] = f.x;
      row[C.fy] = f.y;
      row[C.fz] = f.z;
    });
    node.createSubscription("/tool/pose", "geometry_msgs/msg/PoseStamped", (m) => {
      const p = m.pose.position;
      row[C.tx] = p.x;
      row[C.ty] = p.y;
      row[C.tz] = p.z;
    });
    node.createSubscription("/workcell/part", "geometry_msgs/msg/PoseStamped", (m) => {
      const { position: p, orientation: q } = m.pose;
      row[C.px] = p.x;
      row[C.py] = p.y;
      row[C.pz] = p.z;
      row[C.tilt] = 2 * Math.atan2(q.y, q.w);
    });
    node.createSubscription("/workcell/status", "diagnostic_msgs/msg/DiagnosticArray", (m) => {
      const s = m.status[0];
      if (!s) return;
      const v = Object.fromEntries(s.values.map((kv) => [kv.key, kv.value]));
      this.status = {
        state: (v["state"] ?? "paused") as Status["state"],
        cycle: Number(v["cycle"]), phase: Number(v["phase"]), start: Number(v["cycle_start"]),
        speed: Number(v["speed"]), rate: Number(v["rate"]), attempt: Number(v["attempt"]), armed: v["armed"] ?? "",
        slot: Number(v["slot"]), pallet: v["pallet"] ?? "......", message: s.message,
      };
    });
    node.createSubscription("/joint_states", "sensor_msgs/msg/JointState", (m) => {
      for (let i = 0; i < 7; i++) {
        row[C.q1 + i] = m.position[i] ?? 0;
        row[C.tau1 + i] = m.effort[i] ?? 0;
      }
      row[C.finger] = m.position[7] ?? 0;
      this.keep(seconds(m.header.stamp));
    });
    // Latched: the subscription's depth asks for everything the publisher keeps.
    node.createSubscription("/workcell/cycles", "diagnostic_msgs/msg/DiagnosticArray", (m) => {
      const s = m.status[0];
      if (!s) return;
      const v = Object.fromEntries(s.values.map((kv) => [kv.key, kv.value]));
      this.store.report({
        id: Number(v["cycle"]), start: seconds(m.header.stamp), end: Number(v["end"]), outcome: (v["outcome"] ?? "ok") as Outcome,
        reason: s.message, attempts: Number(v["attempts"]), slot: Number(v["slot"]), pallet: v["pallet"] ?? "......",
      });
    }, { qos: FULL_HISTORY });
    node.createSubscription("/workcell/recordings", "sensor_msgs/msg/PointCloud2", (m) => {
      if (m.point_step !== STRIDE * 4 || m.fields.some((f, i) => f.name !== COLUMNS[i])) {
        console.error("a recording has other columns than this page expects", m.fields.map((f) => f.name));
        return;
      }
      // The message is a view of the received buffer: the copy is what the store keeps.
      this.store.recording(seconds(m.header.stamp), new Float32Array(m.data.slice().buffer));
    }, { qos: RECORDINGS });
  }

  /** Stores the sample gathered from the live topics as one row of the running cycle. */
  private keep(stamp: number): void {
    const s = this.status;
    const ahead = stamp - Date.now() / 1000;
    // The fastest delivery seen is the best estimate; the slow leak follows a drifting clock.
    this.skew = Math.max(ahead, this.skew - 2e-5);
    if (!s) return;
    const cycle = this.store.open(s.cycle, s.start);
    this.store.newest = stamp;
    if (cycle.end !== null) return;
    cycle.slot = s.slot;
    cycle.pallet = s.pallet;
    cycle.attempts = s.attempt;
    if (s.state === "stopped") cycle.reason = s.message;
    const still = s.phase === HELD || s.phase === STOPPED;
    if (!still) this.stillSince = stamp;
    if (still && stamp - this.lastKept < (stamp - this.stillSince < 10 ? 0.19 : 0.98)) return;
    this.lastKept = stamp;
    this.row[C.t] = stamp - s.start;
    this.row[C.phase] = s.phase;
    this.row[C.rate] = s.rate;
    cycle.append(this.row);
  }

  /** Seconds since the newest sample was due; about zero while data flows. */
  get silence(): number {
    return this.store.newest === 0 ? Infinity : Math.max(0, Date.now() / 1000 + this.skew - this.store.newest);
  }
}
