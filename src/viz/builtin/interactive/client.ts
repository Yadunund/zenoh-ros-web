// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The client side of the interactive marker protocol, without transport or rendering: the state machine of
// interactive_markers' InteractiveMarkerClient (src/interactive_marker_client.cpp, BSD-3-Clause). A server
// publishes `<ns>/update` (InteractiveMarkerUpdate, numbered by `seq_num`) and answers `<ns>/get_interactive_markers`
// (GetInteractiveMarkers) with every marker and the sequence number they correspond to. The client waits until the
// service exists, requests the markers (again after `requestTimeoutMs` without an answer), queues the updates that
// arrive meanwhile, drops those the answer already contains, and from then on applies each update in order once
// its transforms are available. A gap in the sequence numbers, a new server id, a transform that can no longer be
// found or a server that disappears resets it to the start.

import type { StandardMessages, StandardServices } from "../../../ros/index.js";

/** `visualization_msgs/msg/InteractiveMarkerUpdate`. */
export type InteractiveMarkerUpdateMsg = StandardMessages["visualization_msgs/msg/InteractiveMarkerUpdate"];
/** The response of `visualization_msgs/srv/GetInteractiveMarkers`. */
export type GetInteractiveMarkersResponse = StandardServices["visualization_msgs/srv/GetInteractiveMarkers"]["response"];

/** The values of `InteractiveMarkerUpdate.type`. */
export const UpdateType = {
  /** Carries nothing (servers of ROS 1); ignored. */
  KEEP_ALIVE: 0,
  /** Markers, poses and erases. */
  UPDATE: 1,
} as const;

/** Where the client is: waiting for the server (`idle`), waiting for the initial markers (`initializing`), applying updates (`running`). */
export type InteractiveMarkerClientState = "idle" | "initializing" | "running";

/** How serious a status message is. */
export type StatusLevel = "debug" | "info" | "warn" | "error";

/** Whether the transforms a message needs exist: `ready`, not yet (`wait`), or never (`error`: the message is older than the transforms kept). */
export type Readiness = "ready" | "wait" | "error";

/** What the client needs from its owner. */
export interface InteractiveMarkerClientParts {
  /** Whether a server of `<ns>/get_interactive_markers` is in the graph. */
  serviceReady(): boolean;
  /** Sends a GetInteractiveMarkers request; the promise resolves with the response (a rejection is ignored: the request is repeated). */
  request(): Promise<GetInteractiveMarkersResponse>;
  /** Whether the transforms of the markers (or poses) of a response or an update exist. */
  readiness(message: GetInteractiveMarkersResponse | InteractiveMarkerUpdateMsg): Readiness;
  /** Every marker of the server, which replace whatever was shown. */
  onInit(response: GetInteractiveMarkersResponse): void;
  /** One update, in sequence. */
  onUpdate(update: InteractiveMarkerUpdateMsg): void;
  /** The client started over: whatever was shown must go. */
  onReset(): void;
  /** A status message; default none. */
  onStatus?(level: StatusLevel, text: string): void;
  /** The clock in milliseconds; default `performance.now`. */
  now?(): number;
}

/** Options of `InteractiveMarkerClient`. */
export interface InteractiveMarkerClientOptions {
  /** Milliseconds without an answer after which the request is sent again. Default 1000, as the client library's. */
  requestTimeoutMs?: number;
  /** The most updates queued while they wait for transforms or the initial markers; beyond it the oldest is dropped. Default 100. */
  maxQueue?: number;
}

/** Counters of a client. */
export interface InteractiveMarkerClientCounters {
  /** Times the client started over. */
  resets: number;
  /** GetInteractiveMarkers requests sent. */
  requests: number;
  /** Updates received (KEEP_ALIVE included). */
  updates: number;
  /** KEEP_ALIVE messages received, which carry nothing. */
  keepAlives: number;
  /** Updates applied. */
  applied: number;
  /** Updates the initial markers already contained, dropped. */
  pruned: number;
}

/**
 * The interactive marker client state machine. Call `handleUpdate` with each message of `<ns>/update` and `tick` regularly
 * (once per frame; it is cheap when nothing is pending); it calls the parts back. `reset` starts over (a new fixed frame).
 */
export class InteractiveMarkerClient {
  private stateValue: InteractiveMarkerClientState = "idle";
  private readonly parts: InteractiveMarkerClientParts;
  private readonly requestTimeoutMs: number;
  private readonly maxQueue: number;
  private readonly now: () => number;
  /** Updates waiting, oldest first. */
  private readonly queue: InteractiveMarkerUpdateMsg[] = [];
  private firstUpdate = true;
  private lastSeq = 0n;
  private serverId: string | null = null;
  private initial: GetInteractiveMarkersResponse | null = null;
  private requestTime = 0;
  /** Incremented on every reset, so that an answer to a request made before it is ignored. */
  private generation = 0;
  private closed = false;
  private readonly counters: InteractiveMarkerClientCounters = { resets: 0, requests: 0, updates: 0, keepAlives: 0, applied: 0, pruned: 0 };

  /** Creates a client in the `idle` state. */
  constructor(parts: InteractiveMarkerClientParts, options: InteractiveMarkerClientOptions = {}) {
    this.parts = parts;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 1000;
    this.maxQueue = options.maxQueue ?? 100;
    this.now = parts.now ?? (() => performance.now());
  }

  /** The current state. */
  get state(): InteractiveMarkerClientState {
    return this.stateValue;
  }

  /** A copy of the counters. */
  stats(): InteractiveMarkerClientCounters {
    return { ...this.counters };
  }

  /** The number of updates waiting. */
  get queued(): number {
    return this.queue.length;
  }

  /** Takes one message of `<ns>/update`. */
  handleUpdate(msg: InteractiveMarkerUpdateMsg): void {
    if (this.closed) return;
    this.counters.updates++;
    if (msg.type === UpdateType.KEEP_ALIVE) {
      this.counters.keepAlives++;
      return;
    }
    const seq = BigInt(msg.seq_num);
    if (!this.firstUpdate && this.serverId !== null && msg.server_id !== this.serverId) {
      this.status("warn", `server id changed from "${this.serverId}" to "${msg.server_id}", resetting`);
      this.changeState("idle", true);
      return;
    }
    if (!this.firstUpdate && seq !== this.lastSeq + 1n) {
      this.status("warn", `update sequence number is out of order: ${this.lastSeq + 1n} (expected) vs. ${seq} (received), resetting`);
      this.changeState("idle", true);
      return;
    }
    this.firstUpdate = false;
    this.lastSeq = seq;
    this.serverId = msg.server_id;
    if (this.queue.length >= this.maxQueue) {
      const dropped = this.queue.shift();
      this.status("warn", `update queue too large, dropping the update with sequence number ${dropped?.seq_num}`);
    }
    this.queue.push(msg);
  }

  /** Advances the state machine: requests the markers, applies the initial ones and the updates whose transforms exist. */
  tick(): void {
    if (this.closed) return;
    const ready = this.parts.serviceReady();
    switch (this.stateValue) {
      case "idle":
        if (ready) this.changeState("initializing");
        break;
      case "initializing":
        if (!ready) {
          this.status("warn", "server not available during initialization, resetting");
          this.changeState("idle");
          break;
        }
        if (this.initial && this.parts.readiness(this.initial) === "error") {
          this.status("debug", "resetting: a transform of the initial markers cannot be found");
          this.changeState("idle", true);
          break;
        }
        if (this.initializeFinished()) this.changeState("running");
        break;
      case "running":
        if (!ready) {
          this.status("warn", "server not available while running, resetting");
          this.changeState("idle");
          break;
        }
        this.pushUpdates();
        break;
    }
  }

  /** Starts over: forgets the queue and the markers and requests them again once the server is there. */
  reset(): void {
    this.changeState("idle", true);
  }

  /** Stops the client; it calls nothing back afterwards. */
  close(): void {
    this.closed = true;
    this.generation++;
    this.queue.length = 0;
    this.initial = null;
  }

  private initializeFinished(): boolean {
    const initial = this.initial;
    if (!initial) {
      if (this.now() - this.requestTime > this.requestTimeoutMs) {
        this.status("warn", "did not receive the interactive markers, sending the request again");
        this.request();
      }
      return false;
    }
    if (this.parts.readiness(initial) !== "ready") return false;
    const seq = BigInt(initial.sequence_number);
    while (this.queue.length > 0 && BigInt((this.queue[0] as InteractiveMarkerUpdateMsg).seq_num) <= seq) {
      this.queue.shift();
      this.counters.pruned++;
    }
    this.parts.onInit(initial);
    this.initial = null;
    return true;
  }

  private pushUpdates(): void {
    for (const update of this.queue) {
      if (this.parts.readiness(update) === "error") {
        this.status("error", `resetting: a transform of update ${update.seq_num} cannot be found`);
        this.changeState("idle", true);
        return;
      }
    }
    while (this.queue.length > 0 && this.parts.readiness(this.queue[0] as InteractiveMarkerUpdateMsg) === "ready") {
      const update = this.queue.shift() as InteractiveMarkerUpdateMsg;
      this.counters.applied++;
      this.parts.onUpdate(update);
    }
  }

  private request(): void {
    const generation = this.generation;
    this.requestTime = this.now();
    this.counters.requests++;
    this.parts.request().then(
      (response) => {
        if (this.closed || generation !== this.generation || this.stateValue !== "initializing") return;
        this.initial = response;
      },
      () => undefined,
    );
  }

  /** Moves to `next`; entering `idle` resets everything (also when already idle with `force`), entering `initializing` sends a request. */
  private changeState(next: InteractiveMarkerClientState, force = false): void {
    if (this.stateValue === next && !force) return;
    if (next === "idle") {
      this.generation++;
      this.counters.resets++;
      this.firstUpdate = true;
      this.serverId = null;
      this.initial = null;
      this.queue.length = 0;
      this.stateValue = "idle";
      this.parts.onReset();
      return;
    }
    this.stateValue = next;
    if (next === "initializing") this.request();
  }

  private status(level: StatusLevel, text: string): void {
    this.parts.onStatus?.(level, text);
  }
}
