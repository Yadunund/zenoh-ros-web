// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A scripted Fibonacci action server on the in-memory router: the tokens, queryables and publications
// an rclcpp action server has, with the behaviour driven by the test.

import { createCodecs, standardRegistry, typeHash } from "../../src/cdr/index.js";
import { encodeAttachment, formatUuid } from "../../src/ros/index.js";
import type { MemoryRouter, MemoryTransport } from "./memory-transport.js";

const registry = standardRegistry();
const codecs = createCodecs(registry);
const hash = (t: string): string => typeHash(registry, t);
const QOS = "::,10:,:,:,,";
const ZID = "ab".padEnd(32, "0");
const FIB = "example_interfaces::action::dds_::Fibonacci";
const GOAL_INFO = (uuid: Uint8Array) => ({ goal_id: { uuid }, stamp: { sec: 0, nanosec: 0 } });

type Uuid = { uuid: Uint8Array };

export interface FakeActionServerOptions {
  /** Answer goal requests with `accepted = false`. */
  reject?: boolean;
  /** Declare the queryables and publications without the tokens: a server the graph does not show. */
  noTokens?: boolean;
  /** Receive goal requests and never answer them. */
  silent?: boolean;
}

export class FakeActionServer {
  readonly transport: MemoryTransport;
  readonly goals: { id: string; uuid: Uint8Array; order: number }[] = [];
  readonly cancelRequests: { id: string; zeroStamp: boolean }[] = [];
  private readonly pendingResults = new Map<string, ((status: number, sequence: number[]) => void)[]>();
  private readonly finished = new Map<string, { status: number; sequence: number[] }>();
  private readonly statuses = new Map<string, number>();
  private seq = 1n;
  private readonly gid = new Uint8Array(16).fill(7);

  constructor(
    router: MemoryRouter,
    readonly name = "/fibonacci",
    private readonly opts: FakeActionServerOptions = {},
  ) {
    const t = (this.transport = router.connect());
    const base = name.slice(1);
    const key = (part: string, dds: string, h: string): string => `0/${base}/_action/${part}/${dds}/${h}`;
    const mangled = name.replaceAll("/", "%");
    const entity = (id: number, rest: string): string => `@ros2_lv/0/${ZID}/1/${id}/${rest}`;
    const tokens = [
      entity(1, "NN/%/%/fib_server"),
      entity(2, `SS/%/%/fib_server/${mangled}%_action%send_goal/${FIB}_SendGoal_/${hash("example_interfaces/action/Fibonacci_SendGoal")}/${QOS}`),
      entity(3, `SS/%/%/fib_server/${mangled}%_action%get_result/${FIB}_GetResult_/${hash("example_interfaces/action/Fibonacci_GetResult")}/${QOS}`),
      entity(4, `SS/%/%/fib_server/${mangled}%_action%cancel_goal/action_msgs::srv::dds_::CancelGoal_/${hash("action_msgs/srv/CancelGoal")}/${QOS}`),
      entity(5, `MP/%/%/fib_server/${mangled}%_action%feedback/${FIB}_FeedbackMessage_/${hash("example_interfaces/action/Fibonacci_FeedbackMessage")}/${QOS}`),
      entity(6, `MP/%/%/fib_server/${mangled}%_action%status/action_msgs::msg::dds_::GoalStatusArray_/${hash("action_msgs/msg/GoalStatusArray")}/${QOS}`),
    ];
    if (!opts.noTokens) for (const k of tokens) t.declareToken(k);
    t.declareQueryable(key("send_goal", `${FIB}_SendGoal_`, hash("example_interfaces/action/Fibonacci_SendGoal")), (q) => {
      const req = codecs.decode<{ goal_id: Uuid; goal: { order: number } }>("example_interfaces/action/Fibonacci_SendGoal_Request", q.payload as Uint8Array);
      if (this.opts.silent) return;
      const id = formatUuid(req.goal_id.uuid);
      const accepted = !this.opts.reject;
      if (accepted) {
        this.goals.push({ id, uuid: Uint8Array.from(req.goal_id.uuid), order: req.goal.order });
        this.setStatus(id, 2);
      }
      q.reply(codecs.encode("example_interfaces/action/Fibonacci_SendGoal_Response", { accepted, stamp: { sec: 5, nanosec: 6 } }), { attachment: q.attachment });
      q.finish();
    });
    t.declareQueryable(key("get_result", `${FIB}_GetResult_`, hash("example_interfaces/action/Fibonacci_GetResult")), (q) => {
      const req = codecs.decode<{ goal_id: Uuid }>("example_interfaces/action/Fibonacci_GetResult_Request", q.payload as Uint8Array);
      const id = formatUuid(req.goal_id.uuid);
      const answer = (status: number, sequence: number[]): void => {
        q.reply(codecs.encode("example_interfaces/action/Fibonacci_GetResult_Response", { status, result: { sequence } }), { attachment: q.attachment });
        q.finish();
      };
      const done = this.finished.get(id);
      if (done) answer(done.status, done.sequence);
      else this.pendingResults.set(id, [...(this.pendingResults.get(id) ?? []), answer]);
    });
    t.declareQueryable(key("cancel_goal", "action_msgs::srv::dds_::CancelGoal_", hash("action_msgs/srv/CancelGoal")), (q) => {
      const req = codecs.decode<{ goal_info: { goal_id: Uuid; stamp: { sec: number } } }>("action_msgs/srv/CancelGoal_Request", q.payload as Uint8Array);
      const uuid = req.goal_info.goal_id.uuid;
      const all = uuid.every((b) => b === 0);
      const id = formatUuid(uuid);
      this.cancelRequests.push({ id, zeroStamp: req.goal_info.stamp.sec === 0 });
      const active = this.goals.filter((g) => !this.finished.has(g.id) && (all || g.id === id));
      const returnCode = active.length > 0 ? 0 : this.finished.has(id) ? 3 : 2;
      for (const g of active) this.setStatus(g.id, 3);
      q.reply(codecs.encode("action_msgs/srv/CancelGoal_Response", { return_code: returnCode, goals_canceling: active.map((g) => GOAL_INFO(g.uuid)) }), { attachment: q.attachment });
      q.finish();
    });
  }

  private publish(part: "feedback" | "status", type: string, message: unknown): void {
    const base = this.name.slice(1);
    const dds = part === "feedback" ? `${FIB}_FeedbackMessage_` : "action_msgs::msg::dds_::GoalStatusArray_";
    this.transport.put(`0/${base}/_action/${part}/${dds}/${hash(type)}`, codecs.encode(type, message), { attachment: encodeAttachment(this.seq++, 1n, this.gid) });
  }

  private setStatus(id: string, status: number): void {
    this.statuses.set(id, status);
    this.publishStatuses();
  }

  publishStatuses(): void {
    const list = this.goals.filter((g) => this.statuses.has(g.id)).map((g) => ({ goal_info: GOAL_INFO(g.uuid), status: this.statuses.get(g.id) as number }));
    this.publish("status", "action_msgs/msg/GoalStatusArray", { status_list: list });
  }

  /** Publishes feedback for a goal; `uuid` may be any goal id. */
  feedback(uuid: Uint8Array, sequence: number[]): void {
    this.publish("feedback", "example_interfaces/action/Fibonacci_FeedbackMessage", { goal_id: { uuid }, feedback: { sequence } });
  }

  /** Finishes a goal: publishes the status and answers the waiting result requests. */
  finish(id: string, status: number, sequence: number[]): void {
    this.finished.set(id, { status, sequence });
    this.setStatus(id, status);
    for (const answer of this.pendingResults.get(id) ?? []) answer(status, sequence);
    this.pendingResults.delete(id);
  }
}
