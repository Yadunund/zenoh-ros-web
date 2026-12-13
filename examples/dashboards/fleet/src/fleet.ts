// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The fleet as the page knows it: the latest value of every topic, kept by the handlers and read once per frame by the views.

import { QoS, type Node } from "zenoh-ros-web/ros";

export type State = "driving" | "handling" | "waiting" | "charging" | "blocked" | "fault" | "paused" | "stopped" | "silent";
export type Action = "" | "detour" | "relocalise" | "charge";

/** A state from a moment on; `place` is the aisle a waiting robot waited for. */
export interface Past {
  t: number;
  state: State;
  place: string;
}

export interface Robot {
  id: number;
  /** The ROS namespace, `amr_3`. */
  name: string;
  /** Two digits, as painted on the robot. */
  no: string;
  state: State;
  since: number;
  /** When the present trouble began; it can outlast changes of state. */
  alertSince: number;
  level: number;
  message: string;
  action: Action;
  waitingFor: string;
  /** The robot it waits for, 0 for none. */
  waitingOn: number;
  /** The robot itself says it has received the fleet stop. */
  stopReceived: boolean;
  order: string;
  goal: string;
  goalXy: [number, number] | null;
  distance: number | null;
  then: string;
  drain: number;
  battery: number;
  speed: number;
  /** When the speed was last reported, on the performance clock. */
  speedAt: number;
  /** [robot time, m/s] of the last ten minutes, five seconds apart. */
  speeds: [number, number][];
  /** Standard deviation of the position estimate, metres. */
  sigma: number;
  /** When the last status arrived, on the performance clock. */
  heard: number;
  past: Past[];
  levels: [number, number][];
  log: { t: number; level: number; text: string }[];
}

export const WORDS: Record<State, string> = { driving: "Driving", handling: "Loading", waiting: "Waiting", charging: "Charging", blocked: "Blocked", fault: "Lost", paused: "Paused", stopped: "Stopped", silent: "No contact" };

/** Without a status for this long a robot is shown as silent. Status comes at 2 Hz. */
const SILENT_MS = 2500;
/** What the page keeps of the past, whether or not the recorder is there to replace it. */
const KEEP_S = 660;
const SPEED_S = 5;

function trim<T>(rows: T[], timeOf: (row: T) => number, now: number): void {
  let n = 0;
  while (n + 1 < rows.length && timeOf(rows[n + 1] as T) < now - KEEP_S) n++;
  if (n) rows.splice(0, n);
}

export class Fleet {
  readonly robots = new Map<number, Robot>();
  /** The fleet manager holds a fleet stop. What each robot did with it is `Robot.stopReceived`. */
  stopped = false;
  /** Latest log line of the fleet manager or a robot, for confirmations. */
  onLog: ((robot: Robot | null, level: number, text: string) => void) | null = null;
  private linked = true;
  private linkedAt = 0;
  private skew: number | null = null;

  constructor(private readonly node: Node) {
    node.createSubscription("/diagnostics", "diagnostic_msgs/msg/DiagnosticArray", (m, info) => {
      const stamp = m.header.stamp.sec + m.header.stamp.nanosec * 1e-9;
      const skew = info.receivedAtMs / 1000 - stamp;
      this.skew = this.skew === null ? skew : this.skew + (skew - this.skew) * 0.1;
      for (const s of m.status) {
        if (s.name === "fleet: stop") this.stopped = s.values[0]?.value === "true";
        if (!/^amr_\d+: fleet$/.test(s.name)) continue;
        const kv = Object.fromEntries(s.values.map((v) => [v.key, v.value]));
        const r = this.robot(s.hardware_id);
        const xy = (kv["goal_xy"] ?? "").split(" ").map(Number);
        Object.assign(r, {
          state: (kv["state"] ?? "fault") as State,
          since: Number(kv["since"]),
          alertSince: Number(kv["alert_since"] ?? kv["since"]),
          level: Number(s.level),
          message: s.message,
          action: (kv["action"] ?? "") as Action,
          waitingFor: kv["waiting_for"] ?? "",
          waitingOn: Number((kv["waiting_on"] ?? "").slice(4)),
          stopReceived: kv["stop_received"] === "true",
          order: kv["order"] ?? "",
          goal: kv["goal"] ?? "",
          goalXy: xy.length === 2 ? [xy[0], xy[1]] : null,
          distance: kv["distance_left"] ? Number(kv["distance_left"]) : null,
          then: kv["then"] ?? "",
          drain: Number(kv["drain_per_min"]),
          heard: performance.now(),
        });
        const aisle = r.state === "waiting" ? this.queueOf(r) : "";
        const last = r.past.at(-1);
        if (last?.state !== r.state) r.past.push({ t: r.since, state: r.state, place: aisle });
        else if (!last.place) last.place = aisle;
        trim(r.past, (p) => p.t, stamp);
      }
    });
    // Latched: a page opened late still gets the minutes before it.
    node.createSubscription(
      "/fleet/history",
      "diagnostic_msgs/msg/DiagnosticArray",
      (m) => {
        for (const s of m.status) {
          const r = this.robot(s.hardware_id);
          if (s.name.endsWith(": state")) r.past = s.values.map((v) => {
            const [state, place] = v.value.split(":");
            return { t: Number(v.key), state: state as State, place: place ?? "" };
          });
          else {
            const rows = s.values.map((v): [number, number] => [Number(v.key), Number(v.value)]);
            if (s.name.endsWith(": battery")) r.levels = rows;
            else r.speeds = rows.concat(r.speeds.filter(([t]) => t > (rows.at(-1)?.[0] ?? 0) + SPEED_S / 2));
          }
        }
      },
      { qos: QoS.transientLocal },
    );
    node.createSubscription(
      "/rosout",
      "rcl_interfaces/msg/Log",
      (m) => {
        const r = [...this.robots.values()].find((q) => m.name.endsWith(`.${q.name}`)) ?? null;
        if (!r && !m.name.endsWith(".fleet")) return;
        if (r) {
          r.log.unshift({ t: m.stamp.sec, level: m.level, text: m.msg });
          r.log.length = Math.min(r.log.length, 6);
        }
        this.onLog?.(r, m.level, m.msg);
      },
      { qos: { ...QoS.transientLocal, depth: 60 } },
    );
  }

  /** Seconds since the epoch on the robots' clock. */
  now(): number {
    return Date.now() / 1000 - (this.skew ?? 0);
  }

  /** Tells the fleet whether the page has a router: without one nobody is heard, which says nothing about the robots. */
  setLinked(linked: boolean): void {
    if (linked && !this.linked) this.linkedAt = performance.now();
    this.linked = linked;
  }

  /** This robot has gone quiet while the others can be heard. */
  silent(r: Robot): boolean {
    return this.linked && performance.now() - Math.max(r.heard, this.linkedAt) > SILENT_MS;
  }

  /** Nothing has come from the robot for a while, whoever's fault it is. */
  unheard(r: Robot): boolean {
    return performance.now() - r.heard > SILENT_MS;
  }

  stateOf(r: Robot): State {
    return this.silent(r) ? "silent" : r.state;
  }

  /** This robot has confirmed a fleet stop: it received the order and, within the last second, reported that it is not moving. */
  standsStill(r: Robot): boolean {
    return this.linked && !this.silent(r) && r.stopReceived && performance.now() - r.speedAt < 1000 && Math.abs(r.speed) < 0.02;
  }

  /** The robot at the head of the line `r` stands in, or null when it waits for nobody. */
  rootOf(r: Robot): Robot | null {
    const seen = new Set<number>([r.id]);
    let q = this.robots.get(r.waitingOn);
    let root: Robot | null = null;
    while (q && !seen.has(q.id)) {
      seen.add(q.id);
      root = q;
      q = this.stateOf(q) === "waiting" ? this.robots.get(q.waitingOn) : undefined;
    }
    return root;
  }

  /** The aisle a waiting robot is queueing for, directly or through the robots ahead of it. */
  queueOf(r: Robot): string {
    const seen = new Set<number>();
    let q: Robot | undefined = r;
    while (q && !seen.has(q.id)) {
      seen.add(q.id);
      const aisle = /^aisle (\w+)/.exec(q.waitingFor)?.[1];
      if (aisle) return aisle;
      q = this.robots.get(q.waitingOn);
    }
    return "";
  }

  /** The waiting robots by the aisle they queue for, the longest queue first. */
  queues(): [string, Robot[]][] {
    const out = new Map<string, Robot[]>();
    for (const r of this.robots.values()) {
      const aisle = this.stateOf(r) === "waiting" ? this.queueOf(r) : "";
      if (aisle) out.set(aisle, [...(out.get(aisle) ?? []), r]);
    }
    return [...out].sort((a, b) => b[1].length - a[1].length);
  }

  /** Seconds a robot has been in trouble, silent, or in its current state. */
  age(r: Robot): number {
    if (this.silent(r)) return r.heard > 0 ? (performance.now() - r.heard) / 1000 : this.now() - (r.past.at(-1)?.t ?? this.now());
    return this.now() - r.alertSince;
  }

  /** 3: needs a person now. 2: will need one. 1: held up. 0: fine. */
  need(r: Robot): number {
    if (!this.linked) return 0;
    if (this.silent(r) || r.level >= 2) return 3;
    if (r.level === 1) return 2;
    return r.state === "waiting" ? 1 : 0;
  }

  /** The robots that need attention first, the longest trouble first; the rest by what they are doing, then number. */
  ranked(): Robot[] {
    const rest: Partial<Record<State, number>> = { paused: 0, stopped: 1, driving: 2, handling: 2, charging: 3 };
    return [...this.robots.values()].sort((a, b) => this.need(b) - this.need(a) || (this.need(a) > 0 ? this.age(b) - this.age(a) : (rest[a.state] ?? 2) - (rest[b.state] ?? 2)) || a.id - b.id);
  }

  /** One or two words for what a robot is doing, or for what is wrong with it. */
  word(r: Robot): string {
    const state = this.stateOf(r);
    if (state === "fault" && r.battery <= 0.5) return "Empty";
    return this.need(r) === 2 ? "Low battery" : WORDS[state];
  }

  say(r: Robot): string {
    if (!this.silent(r)) return r.message;
    return r.heard === -Infinity ? "No radio contact since before this page opened" : "No radio contact, last position shown";
  }

  private robot(name: string): Robot {
    const id = Number(name.slice(4));
    let r = this.robots.get(id);
    if (r) return r;
    r = { id, name, no: String(id).padStart(2, "0"), state: "silent", since: 0, alertSince: 0, level: 0, message: "", action: "", waitingFor: "", waitingOn: 0, stopReceived: false, order: "", goal: "", goalXy: null, distance: null, then: "", drain: 0, battery: Number.NaN, speed: 0, speedAt: -Infinity, speeds: [], sigma: 0, heard: -Infinity, past: [], levels: [], log: [] };
    const robot = r;
    this.robots.set(id, robot);
    this.node.createSubscription(`/${name}/battery_state`, "sensor_msgs/msg/BatteryState", (m) => {
      robot.battery = m.percentage * 100;
      const t = m.header.stamp.sec;
      if (t - (robot.levels.at(-1)?.[0] ?? 0) < 12) return;
      // The recorder adds a level every ten seconds; without it the page keeps its own.
      robot.levels.push([t, robot.battery]);
      trim(robot.levels, (p) => p[0], t);
    });
    this.node.createSubscription(`/${name}/odom`, "nav_msgs/msg/Odometry", (m) => {
      robot.speed = m.twist.twist.linear.x;
      robot.speedAt = performance.now();
      const t = m.header.stamp.sec + m.header.stamp.nanosec * 1e-9;
      const last = robot.speeds.at(-1);
      if (last && t - last[0] < SPEED_S) return;
      robot.speeds.push([t, robot.speed]);
      trim(robot.speeds, (p) => p[0], t);
    });
    this.node.createSubscription(`/${name}/amcl_pose`, "geometry_msgs/msg/PoseWithCovarianceStamped", (m) => (robot.sigma = Math.sqrt(Math.max(m.pose.covariance[0] ?? 0, 0))), { qos: QoS.transientLocal });
    return robot;
  }
}
