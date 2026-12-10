// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// QoS profiles and their encoding in rmw_zenoh liveliness tokens (liveliness_utils.cpp:
// qos_to_keyexpr and keyexpr_to_qos, qos.cpp for the defaults and the adaptation of a profile).

/** A duration in seconds and nanoseconds, as rmw carries it. */
export interface Duration {
  /** Whole seconds. */
  sec: number;
  /** Nanoseconds beyond `sec`. */
  nsec: number;
}

/** What an application asks for. Missing fields take the values of `QoS.default`. */
export interface QosProfile {
  /** `reliable` retransmits; `best_effort` does not. */
  reliability?: "reliable" | "best_effort";
  /** `transient_local` keeps published samples for subscribers that join later. */
  durability?: "volatile" | "transient_local";
  /** `keep_last` keeps `depth` samples; `keep_all` keeps every sample. */
  history?: "keep_last" | "keep_all";
  /** Queue depth for `keep_last`; also the number of samples a transient-local publisher keeps. */
  depth?: number;
  /** The period within which a new sample is expected. */
  deadline?: Duration;
  /** How long a published sample stays valid. */
  lifespan?: Duration;
  /** `automatic` asserts liveliness on its own; `manual_by_topic` requires the application to. */
  liveliness?: "automatic" | "manual_by_topic";
  /** How long an endpoint may stay silent before it is considered not alive. */
  livelinessLeaseDuration?: Duration;
}

/** Profiles for the common cases (the values rclcpp and rcl use for the same names). */
export const QoS = {
  /** Reliable, volatile, keep last 10: rclcpp's default for topics. */
  default: { reliability: "reliable", durability: "volatile", history: "keep_last", depth: 10 },
  /** Best effort, volatile, keep last 5. */
  sensorData: { reliability: "best_effort", durability: "volatile", history: "keep_last", depth: 5 },
  /** Reliable, transient local, keep last 1: a latched topic such as `/map` or `/robot_description`. */
  transientLocal: { reliability: "reliable", durability: "transient_local", history: "keep_last", depth: 1 },
  /** Reliable, transient local, keep last 100: `/tf_static`. */
  staticTransforms: { reliability: "reliable", durability: "transient_local", history: "keep_last", depth: 100 },
  /** Reliable, volatile, keep last 10: services. */
  services: { reliability: "reliable", durability: "volatile", history: "keep_last", depth: 10 },
} as const satisfies Record<string, QosProfile>;

// rmw enum values (rmw/types.h).
export const enum Reliability {
  SystemDefault = 0,
  Reliable = 1,
  BestEffort = 2,
  Unknown = 3,
  BestAvailable = 4,
}
export const enum Durability {
  SystemDefault = 0,
  TransientLocal = 1,
  Volatile = 2,
  Unknown = 3,
  BestAvailable = 4,
}
export const enum History {
  SystemDefault = 0,
  KeepLast = 1,
  KeepAll = 2,
  Unknown = 3,
}
export const enum Liveliness {
  SystemDefault = 0,
  Automatic = 1,
  ManualByTopic = 3,
  Unknown = 4,
  BestAvailable = 5,
}

/** A profile as rmw carries it: enum numbers and durations. */
export interface RmwQos {
  reliability: number;
  durability: number;
  history: number;
  depth: number;
  deadline: Duration;
  lifespan: Duration;
  liveliness: number;
  livelinessLeaseDuration: Duration;
}

/** RMW_DURATION_INFINITE. */
const INFINITE: Duration = { sec: 9223372036, nsec: 854775807 };

/** rmw_zenoh's default profile; a field equal to it is left out of a token. */
export const RMW_ZENOH_DEFAULT_QOS: Readonly<RmwQos> = {
  reliability: Reliability.Reliable,
  durability: Durability.Volatile,
  history: History.KeepLast,
  depth: 42,
  deadline: INFINITE,
  lifespan: INFINITE,
  liveliness: Liveliness.Automatic,
  livelinessLeaseDuration: INFINITE,
};

/** The profile rmw_zenoh ends up with for an application's: unspecified fields get rclcpp's defaults, a zero depth rmw_zenoh's. */
export function toRmwQos(profile: QosProfile = {}): RmwQos {
  const p = { ...QoS.default, ...profile } as QosProfile;
  const depth = p.depth ?? QoS.default.depth;
  return {
    reliability: p.reliability === "best_effort" ? Reliability.BestEffort : Reliability.Reliable,
    durability: p.durability === "transient_local" ? Durability.TransientLocal : Durability.Volatile,
    history: p.history === "keep_all" ? History.KeepAll : History.KeepLast,
    depth: depth === 0 ? RMW_ZENOH_DEFAULT_QOS.depth : depth,
    deadline: p.deadline ?? INFINITE,
    lifespan: p.lifespan ?? INFINITE,
    liveliness: p.liveliness === "manual_by_topic" ? Liveliness.ManualByTopic : Liveliness.Automatic,
    livelinessLeaseDuration: p.livelinessLeaseDuration ?? INFINITE,
  };
}

/** The profile of an rmw QoS in the form applications give. */
export function fromRmwQos(q: RmwQos): QosProfile {
  return {
    reliability: q.reliability === Reliability.BestEffort ? "best_effort" : "reliable",
    durability: q.durability === Durability.TransientLocal ? "transient_local" : "volatile",
    history: q.history === History.KeepAll ? "keep_all" : "keep_last",
    depth: q.depth,
    deadline: q.deadline,
    lifespan: q.lifespan,
    liveliness: q.liveliness === Liveliness.ManualByTopic ? "manual_by_topic" : "automatic",
    livelinessLeaseDuration: q.livelinessLeaseDuration,
  } as QosProfile;
}

/** The QoS component of a token: `rel:dur:hist,depth:dsec,dnsec:lsec,lnsec:live,leasesec,leasensec`, defaults left empty. */
export function qosToToken(q: RmwQos): string {
  const d = RMW_ZENOH_DEFAULT_QOS;
  const diff = <T>(v: T, def: T): string => (v !== def ? String(v) : "");
  return (
    `${diff(q.reliability, d.reliability)}:${diff(q.durability, d.durability)}:${diff(q.history, d.history)},${diff(q.depth, d.depth)}:` +
    `${diff(q.deadline.sec, d.deadline.sec)},${diff(q.deadline.nsec, d.deadline.nsec)}:` +
    `${diff(q.lifespan.sec, d.lifespan.sec)},${diff(q.lifespan.nsec, d.lifespan.nsec)}:` +
    `${diff(q.liveliness, d.liveliness)},${diff(q.livelinessLeaseDuration.sec, d.livelinessLeaseDuration.sec)},${diff(q.livelinessLeaseDuration.nsec, d.livelinessLeaseDuration.nsec)}`
  );
}

const ENUM_MAX = { reliability: 4, durability: 4, history: 3, liveliness: 5 } as const;

/** Parses the QoS component of a token; undefined when it is malformed. */
export function qosFromToken(text: string): RmwQos | undefined {
  const parts = text.split(":");
  if (parts.length < 6) return undefined;
  const history = (parts[2] as string).split(",");
  const deadline = (parts[3] as string).split(",");
  const lifespan = (parts[4] as string).split(",");
  const liveliness = (parts[5] as string).split(",");
  if (history.length < 2 || deadline.length < 2 || lifespan.length < 2 || liveliness.length < 3) return undefined;
  const d = RMW_ZENOH_DEFAULT_QOS;
  const num = (s: string | undefined, def: number): number | undefined => {
    if (s === undefined || s === "") return def;
    return /^\d+$/.test(s) ? Number(s) : undefined;
  };
  const en = (s: string | undefined, def: number, max: number): number | undefined => {
    const v = num(s, def);
    return v !== undefined && v <= max ? v : undefined;
  };
  const reliability = en(parts[0], d.reliability, ENUM_MAX.reliability);
  const durability = en(parts[1], d.durability, ENUM_MAX.durability);
  const hist = en(history[0], d.history, ENUM_MAX.history);
  const live = en(liveliness[0], d.liveliness, ENUM_MAX.liveliness);
  const depth = num(history[1], d.depth);
  const dSec = num(deadline[0], d.deadline.sec);
  const dNsec = num(deadline[1], d.deadline.nsec);
  const lSec = num(lifespan[0], d.lifespan.sec);
  const lNsec = num(lifespan[1], d.lifespan.nsec);
  const leaseSec = num(liveliness[1], d.livelinessLeaseDuration.sec);
  const leaseNsec = num(liveliness[2], d.livelinessLeaseDuration.nsec);
  const all = [reliability, durability, hist, live, depth, dSec, dNsec, lSec, lNsec, leaseSec, leaseNsec];
  if (all.some((v) => v === undefined)) return undefined;
  return {
    reliability: reliability as number,
    durability: durability as number,
    history: hist as number,
    depth: depth as number,
    deadline: { sec: dSec as number, nsec: dNsec as number },
    lifespan: { sec: lSec as number, nsec: lNsec as number },
    liveliness: live as number,
    livelinessLeaseDuration: { sec: leaseSec as number, nsec: leaseNsec as number },
  };
}
