// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// An action client as rclcpp_action makes it over rmw_zenoh. An action `/a` of type `pkg/action/T`
// is three services and two topics (rcl_action, action_client.c):
//
//   /a/_action/send_goal    pkg/action/T_SendGoal              {goal_id, goal} -> {accepted, stamp}
//   /a/_action/get_result   pkg/action/T_GetResult             {goal_id} -> {status, result}
//   /a/_action/cancel_goal  action_msgs/srv/CancelGoal         {goal_info} -> {return_code, goals_canceling}
//   /a/_action/feedback     pkg/action/T_FeedbackMessage       {goal_id, feedback}
//   /a/_action/status       action_msgs/msg/GoalStatusArray    the statuses of the server's goals
//
// The services use the services QoS (reliable, volatile, keep last 10), the feedback topic the
// default topic QoS (reliable, volatile, keep last 10), and the status topic rcl_action's status QoS
// (reliable, transient local, keep last 1), so a client that starts late still gets the last status
// array. Each is created through the node, so every one has its own token and the action shows a
// client in the graph.
//
// The result is requested as soon as a goal is accepted, as rclcpp does; the server answers when the
// goal finishes. A query ends after its timeout, so the request is repeated until the answer arrives.

import { ServiceTimeoutError, ServiceUnavailableError, type ServiceClient } from "./client.js";
import type { Node } from "./node.js";
import type { Publishable } from "./publisher.js";
import { QoS, type QosProfile } from "./qos.js";
import type { RosSubscription } from "./subscription.js";
import { MessageConstants } from "./standard-types.js";

const STATUS_QOS: QosProfile = { reliability: "reliable", durability: "transient_local", history: "keep_last", depth: 1 };
const ACTION_SUFFIX = "/_action";
const ZERO_STAMP = { sec: 0, nanosec: 0 };
const RESULT_ATTEMPT_MS = 30_000;
const RESULT_RETRY_DELAY_MS = 200;

/** `action_msgs/msg/GoalStatus` values. */
export const GoalStatus = {
  /** The server does not know the goal. */
  UNKNOWN: MessageConstants["action_msgs/msg/GoalStatus"].STATUS_UNKNOWN,
  /** The goal was accepted and has not started. */
  ACCEPTED: MessageConstants["action_msgs/msg/GoalStatus"].STATUS_ACCEPTED,
  /** The goal is running. */
  EXECUTING: MessageConstants["action_msgs/msg/GoalStatus"].STATUS_EXECUTING,
  /** A cancel request was accepted and the goal is stopping. */
  CANCELING: MessageConstants["action_msgs/msg/GoalStatus"].STATUS_CANCELING,
  /** The goal finished successfully. */
  SUCCEEDED: MessageConstants["action_msgs/msg/GoalStatus"].STATUS_SUCCEEDED,
  /** The goal was canceled. */
  CANCELED: MessageConstants["action_msgs/msg/GoalStatus"].STATUS_CANCELED,
  /** The server aborted the goal. */
  ABORTED: MessageConstants["action_msgs/msg/GoalStatus"].STATUS_ABORTED,
} as const;

/** `action_msgs/srv/CancelGoal` return codes. */
export const CancelCode = {
  /** The request was accepted. */
  NONE: 0,
  /** The server rejected the request. */
  REJECTED: 1,
  /** The server knows no goal with the id. */
  UNKNOWN_GOAL_ID: 2,
  /** The goal had already finished. */
  GOAL_TERMINATED: 3,
} as const;

const STATUS_NAMES: Record<number, string> = {
  0: "unknown",
  1: "accepted",
  2: "executing",
  3: "canceling",
  4: "succeeded",
  5: "canceled",
  6: "aborted",
};

/** `succeeded`, `canceled`, ...; `status <n>` for a value the interface does not define. */
export function goalStatusName(status: number): string {
  return STATUS_NAMES[status] ?? `status ${status}`;
}

/** True for the statuses a goal never leaves: succeeded, canceled and aborted. */
export function isTerminalStatus(status: number): boolean {
  return status === GoalStatus.SUCCEEDED || status === GoalStatus.CANCELED || status === GoalStatus.ABORTED;
}

/** A random (version 4) goal id: the 16 bytes of a `unique_identifier_msgs/UUID`. */
export function newGoalId(): Uint8Array {
  const id = new Uint8Array(16);
  globalThis.crypto.getRandomValues(id);
  id[6] = ((id[6] as number) & 0x0f) | 0x40;
  id[8] = ((id[8] as number) & 0x3f) | 0x80;
  return id;
}

/** `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` of 16 bytes. */
export function formatUuid(id: ArrayLike<number>): string {
  if (id.length !== 16) throw new Error(`a UUID has 16 bytes, got ${id.length}`);
  let hex = "";
  for (let i = 0; i < 16; i++) hex += (id[i] as number).toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The 16 bytes of a UUID written as `formatUuid` does (the dashes are optional). */
export function parseUuid(text: string): Uint8Array {
  const hex = text.replaceAll("-", "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error(`invalid UUID "${text}"`);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** No server of the action exists. */
export class ActionServerUnavailableError extends Error {
  /** Records the action and what was found. */
  constructor(
    /** The fully qualified action name. */
    readonly action: string,
    detail: string,
  ) {
    super(`action ${action}: ${detail}`);
    this.name = "ActionServerUnavailableError";
  }
}

/** The server answered the goal request with `accepted = false`. */
export class ActionGoalRejectedError extends Error {
  /** Records the action and the goal id. */
  constructor(
    /** The fully qualified action name. */
    readonly action: string,
    /** The text form of the rejected goal's id. */
    readonly goalId: string,
  ) {
    super(`action ${action}: goal ${goalId} was rejected`);
    this.name = "ActionGoalRejectedError";
  }
}

/** Options of `Node.createActionClient`. */
export interface ActionClientOptions {
  /** QoS of the feedback subscription; default `QoS.default`. */
  feedbackQos?: QosProfile;
  /** QoS of the status subscription; default rcl_action's: reliable, transient local, keep last 1. */
  statusQos?: QosProfile;
  /** QoS of the three services; default `QoS.services`. */
  serviceQos?: QosProfile;
}

/** Options of `ActionClient.sendGoal`. */
export interface SendGoalOptions<Feedback> {
  /** Called with each feedback message of this goal, in the order received. */
  onFeedback?: (feedback: Feedback) => void;
  /** How long to wait for the server to accept or reject the goal, in milliseconds. Default 10 000. */
  timeoutMs?: number;
  /** Gives up on the result after this many milliseconds (the result promise rejects). Default: wait until the client closes. */
  resultTimeoutMs?: number;
  /** The goal id; default a new random one. */
  goalId?: Uint8Array;
}

/** The status and result of a finished goal. */
export interface GoalResult<Result> {
  /** A `GoalStatus` value: `SUCCEEDED`, `CANCELED` or `ABORTED`. */
  status: number;
  /** The result message. */
  result: Result;
}

/** The server's answer to a cancel request. */
export interface CancelResponse {
  /** A `CancelCode` value. */
  returnCode: number;
  /** True when the server accepted the request (`CancelCode.NONE`). */
  ok: boolean;
  /** Ids (`formatUuid`) of the goals now canceling. */
  goalsCanceling: string[];
}

/** One goal in the server's status array. */
export interface GoalStatusEntry {
  /** `formatUuid` of the goal id. */
  goalId: string;
  /** A `GoalStatus` value. */
  status: number;
}

type Loose = Record<string, unknown>;
type Uuid = { uuid: Uint8Array };
interface FeedbackMessage {
  goal_id: Uuid;
  feedback: unknown;
}
interface StatusArray {
  status_list: { goal_info: { goal_id: Uuid }; status: number }[];
}
interface CancelResponseMessage {
  return_code: number;
  goals_canceling: { goal_id: Uuid }[];
}

/** A goal the server accepted. */
export class GoalHandle<Result, Feedback = unknown> {
  /** The goal id (16 bytes). */
  readonly goalId: Uint8Array;
  /** `formatUuid` of the goal id. */
  readonly uuid: string;
  /** The acceptance time the server reported. */
  stamp: {
    /** Whole seconds. */
    sec: number;
    /** Nanoseconds beyond `sec`. */
    nanosec: number;
  } = { sec: 0, nanosec: 0 };
  /** Resolves when the goal finishes; rejects when the result can not be had (client closed, `resultTimeoutMs`). */
  readonly result: Promise<GoalResult<Result>>;
  private _status: number = GoalStatus.ACCEPTED;
  private done = false;
  private readonly statusListeners = new Set<(status: number) => void>();
  private readonly feedbackHandler: ((feedback: Feedback) => void) | undefined;
  private readonly cancelRequest: () => Promise<CancelResponse>;
  /** Settles `result`; used by the client. */
  readonly settle: {
    /** Resolves `result` with the finished goal's status and result. */
    resolve: (r: GoalResult<Result>) => void;
    /** Rejects `result`. */
    reject: (e: Error) => void;
  };

  /** Creates the handle of an accepted goal; `onFeedback` receives its feedback and `cancel` sends the cancel request. */
  constructor(
    goalId: Uint8Array,
    onFeedback: ((feedback: Feedback) => void) | undefined,
    cancel: () => Promise<CancelResponse>,
  ) {
    this.goalId = goalId;
    this.uuid = formatUuid(goalId);
    this.feedbackHandler = onFeedback;
    this.cancelRequest = cancel;
    let settle!: GoalHandle<Result, Feedback>["settle"];
    this.result = new Promise<GoalResult<Result>>((resolve, reject) => {
      /** The functions that settle `result`. */
      settle = { resolve, reject };
    });
    // A rejection nobody awaits is not an unhandled one.
    this.result.catch(() => undefined);
    this.settle = settle;
  }

  /** The last status the server reported: a `GoalStatus` value. */
  get status(): number {
    return this._status;
  }

  /** True once the goal has a result. */
  get isDone(): boolean {
    return this.done;
  }

  /** Reports status changes; returns a function that stops the reports. */
  onStatus(listener: (status: number) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Asks the server to cancel the goal; resolves with its answer (`ok` when it accepted). */
  cancel(): Promise<CancelResponse> {
    return this.cancelRequest();
  }

  /** Used by the client: the status the server reports for the goal. */
  setStatus(status: number): void {
    if (this.done || status === this._status) return;
    this._status = status;
    for (const l of [...this.statusListeners]) l(status);
  }

  /** Used by the client: the goal finished. */
  finish(r: GoalResult<Result>): void {
    this.setStatus(r.status);
    this.done = true;
    this.settle.resolve(r);
  }

  /** Used by the client: a feedback message of the goal. */
  feedback(feedback: Feedback): void {
    if (!this.done) this.feedbackHandler?.(feedback);
  }
}

/** A client of one ROS 2 action: sends goals, routes feedback and status to the goal that they belong to, requests results and cancels. Create it with `Node.createActionClient`. */
export class ActionClient<Goal, Result, Feedback> {
  /** The fully qualified action name. */
  readonly action: string;
  /** ROS action type name (`pkg/action/Name`). */
  readonly type: string;
  private readonly sendGoalClient: ServiceClient<Loose, { accepted: boolean; stamp: { sec: number; nanosec: number } }>;
  private readonly getResultClient: ServiceClient<Loose, { status: number; result: Result }>;
  private readonly cancelClient: ServiceClient<Loose, CancelResponseMessage>;
  private readonly feedbackSub: RosSubscription;
  private readonly statusSub: RosSubscription;
  private readonly goals = new Map<string, GoalHandle<Result, Feedback>>();
  private statuses: GoalStatusEntry[] = [];
  private readonly statusListeners = new Set<(statuses: GoalStatusEntry[]) => void>();
  private closed = false;
  private readonly closeSignal = new Set<() => void>();
  private readonly unregister: () => void;

  /** `name` is fully qualified; `Node.createActionClient` expands it. */
  constructor(
    private readonly node: Node,
    name: string,
    type: string,
    opts: ActionClientOptions = {},
  ) {
    this.action = name;
    this.type = type;
    const base = `${name === "/" ? "" : name}${ACTION_SUFFIX}`;
    const serviceQos = opts.serviceQos ?? QoS.services;
    const children: { close(): void }[] = [];
    try {
      this.sendGoalClient = node.createClient(`${base}/send_goal`, `${type}_SendGoal`, { qos: serviceQos });
      children.push(this.sendGoalClient);
      this.getResultClient = node.createClient(`${base}/get_result`, `${type}_GetResult`, { qos: serviceQos });
      children.push(this.getResultClient);
      this.cancelClient = node.createClient(`${base}/cancel_goal`, "action_msgs/srv/CancelGoal", { qos: serviceQos });
      children.push(this.cancelClient);
      this.feedbackSub = node.createSubscription<FeedbackMessage>(`${base}/feedback`, `${type}_FeedbackMessage`, (m) => this.onFeedbackMessage(m), {
        qos: opts.feedbackQos ?? QoS.default,
      });
      children.push(this.feedbackSub);
      this.statusSub = node.createSubscription<StatusArray>(`${base}/status`, "action_msgs/msg/GoalStatusArray", (m) => this.onStatusArray(m), {
        qos: opts.statusQos ?? STATUS_QOS,
      });
    } catch (e) {
      for (const c of children) c.close();
      throw e;
    }
    this.unregister = node.context.onClose(() => this.close());
  }

  private get graph(): Node["graph"] {
    return this.node.graph;
  }

  /** True when the graph shows a server of every part of the action. */
  serverIsReady(): boolean {
    const g = this.graph;
    const base = `${this.action === "/" ? "" : this.action}${ACTION_SUFFIX}`;
    return (
      g.servers(`${base}/send_goal`).length > 0 &&
      g.servers(`${base}/get_result`).length > 0 &&
      g.servers(`${base}/cancel_goal`).length > 0 &&
      g.publishers(`${base}/feedback`).some((p) => !p.local) &&
      g.publishers(`${base}/status`).some((p) => !p.local)
    );
  }

  /** Resolves true as soon as a server of the action is alive, false after the timeout. */
  async waitForServer(timeoutMs = 5000): Promise<boolean> {
    await this.graph.ready;
    return this.graph.waitFor(() => this.serverIsReady(), timeoutMs);
  }

  /**
   * Sends a goal and resolves with its handle once the server accepts it. Rejects with
   * `ActionServerUnavailableError` when no server exists, `ActionGoalRejectedError` when the server
   * rejects the goal, and `ServiceTimeoutError` when it does not answer in time.
   */
  async sendGoal(goal: Publishable<Goal>, opts: SendGoalOptions<Feedback> = {}): Promise<GoalHandle<Result, Feedback>> {
    if (this.closed) throw new Error(`action client of ${this.action} is closed`);
    const goalId = opts.goalId ? Uint8Array.from(opts.goalId) : newGoalId();
    const uuid = formatUuid(goalId);
    if (this.goals.has(uuid)) throw new Error(`goal ${uuid} is already in progress`);
    // The goal is known before the request goes out: a server may publish feedback and status before
    // its answer reaches us.
    const handle = new GoalHandle<Result, Feedback>(goalId, opts.onFeedback, () => this.cancelGoals(goalId, ZERO_STAMP));
    this.goals.set(uuid, handle);
    let response;
    try {
      response = await this.sendGoalClient.call({ goal_id: { uuid: goalId }, goal } as Loose, opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs });
    } catch (e) {
      this.goals.delete(uuid);
      if (e instanceof ServiceUnavailableError) throw new ActionServerUnavailableError(this.action, e.message);
      throw e;
    }
    if (!response.accepted) {
      this.goals.delete(uuid);
      throw new ActionGoalRejectedError(this.action, uuid);
    }
    handle.stamp = response.stamp;
    void this.fetchResult(handle, opts.resultTimeoutMs);
    return handle;
  }

  /** Asks the server to cancel every goal it has (a cancel request with a zero goal id and a zero stamp). */
  cancelAll(): Promise<CancelResponse> {
    return this.cancelGoals(new Uint8Array(16), ZERO_STAMP);
  }

  /** The goals in the last status array of the server, as a client that started late sees them. */
  goalStatuses(): GoalStatusEntry[] {
    return this.statuses.map((s) => ({ ...s }));
  }

  /** Reports each status array the server publishes; returns a function that stops the reports. */
  onGoalStatuses(listener: (statuses: GoalStatusEntry[]) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private async cancelGoals(goalId: Uint8Array, stamp: { sec: number; nanosec: number }): Promise<CancelResponse> {
    let res: CancelResponseMessage;
    try {
      res = await this.cancelClient.call({ goal_info: { goal_id: { uuid: goalId }, stamp } });
    } catch (e) {
      if (e instanceof ServiceUnavailableError) throw new ActionServerUnavailableError(this.action, e.message);
      throw e;
    }
    return {
      returnCode: res.return_code,
      ok: res.return_code === CancelCode.NONE,
      goalsCanceling: res.goals_canceling.map((g) => formatUuid(g.goal_id.uuid)),
    };
  }

  private onFeedbackMessage(m: FeedbackMessage): void {
    this.goals.get(formatUuid(m.goal_id.uuid))?.feedback(m.feedback as Feedback);
  }

  private onStatusArray(m: StatusArray): void {
    this.statuses = m.status_list.map((s) => ({ goalId: formatUuid(s.goal_info.goal_id.uuid), status: s.status }));
    for (const s of this.statuses) this.goals.get(s.goalId)?.setStatus(s.status);
    for (const l of [...this.statusListeners]) l(this.goalStatuses());
  }

  /** Requests the result until the server answers; settles the handle's result promise. */
  private async fetchResult(handle: GoalHandle<Result, Feedback>, resultTimeoutMs: number | undefined): Promise<void> {
    const deadline = resultTimeoutMs === undefined ? Infinity : Date.now() + resultTimeoutMs;
    try {
      for (;;) {
        if (this.closed) throw new Error(`action client of ${this.action} closed before goal ${handle.uuid} finished`);
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new ServiceTimeoutError(this.getResultClient.service, resultTimeoutMs as number, `no result for goal ${handle.uuid}`);
        try {
          const res = await this.getResultClient.call({ goal_id: { uuid: handle.goalId } }, { timeoutMs: Math.min(RESULT_ATTEMPT_MS, remaining) });
          handle.finish({ status: res.status, result: res.result });
          return;
        } catch (e) {
          if (e instanceof ServiceUnavailableError) await this.pause(RESULT_RETRY_DELAY_MS);
          else if (!(e instanceof ServiceTimeoutError)) throw e;
        }
      }
    } catch (e) {
      handle.settle.reject(e instanceof Error ? e : new Error(String(e)));
    } finally {
      this.goals.delete(handle.uuid);
    }
  }

  /** Waits, or returns early when the client closes. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.closeSignal.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.closeSignal.add(done);
    });
  }

  /** Withdraws the client's services and subscriptions; goals still waiting for a result reject. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unregister();
    this.sendGoalClient.close();
    this.getResultClient.close();
    this.cancelClient.close();
    this.feedbackSub.close();
    this.statusSub.close();
    this.statusListeners.clear();
    for (const wake of [...this.closeSignal]) wake();
    for (const h of [...this.goals.values()]) h.settle.reject(new Error(`action client of ${this.action} closed before goal ${h.uuid} finished`));
    this.goals.clear();
  }
}
