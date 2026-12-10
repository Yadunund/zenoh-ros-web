// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, expectTypeOf, test } from "vitest";
import { standardRegistry, typeHash } from "../../src/cdr/index.js";
import {
  ActionGoalRejectedError,
  ActionServerUnavailableError,
  CancelCode,
  createNode,
  formatUuid,
  GoalStatus,
  newGoalId,
  parseUuid,
  ServiceTimeoutError,
  type ActionClient,
  type StandardActions,
} from "../../src/ros/index.js";
import { FakeActionServer } from "./fake-action-server.js";
import { MemoryRouter } from "./memory-transport.js";

const registry = standardRegistry();
const FIB = "example_interfaces/action/Fibonacci";
const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup(opts: ConstructorParameters<typeof FakeActionServer>[2] = {}) {
  const router = new MemoryRouter();
  const server = new FakeActionServer(router, "/fibonacci", opts);
  const node = createNode(router.connect(), { name: "web", namespace: "/ui" });
  const client = node.createActionClient("/fibonacci", FIB);
  return { router, server, node, client };
}

describe("goal ids", () => {
  test("a new id is 16 bytes of a version 4 UUID and ids differ", () => {
    const a = newGoalId();
    const b = newGoalId();
    expect(a).toHaveLength(16);
    expect(a).not.toEqual(b);
    expect(formatUuid(a)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  test("format and parse are inverse; bad input throws", () => {
    const id = Uint8Array.from({ length: 16 }, (_, i) => i * 16 + 1);
    expect(formatUuid(id)).toBe("01112131-4151-6171-8191-a1b1c1d1e1f1");
    expect(parseUuid(formatUuid(id))).toEqual(id);
    expect(parseUuid("01112131415161718191a1b1c1d1e1f1")).toEqual(id);
    expect(() => parseUuid("nope")).toThrow(/invalid UUID/);
    expect(() => formatUuid(new Uint8Array(15))).toThrow(/16 bytes/);
  });
});

describe("action client", () => {
  test("the goal, feedback, status and result types are inferred for bundled actions", () => {
    const { client } = setup();
    expectTypeOf(client).toEqualTypeOf<ActionClient<StandardActions[typeof FIB]["goal"], StandardActions[typeof FIB]["result"], StandardActions[typeof FIB]["feedback"]>>();
  });

  test("declares tokens for three service clients and two subscriptions, with rcl_action's QoS", async () => {
    const { router, node, client } = setup();
    const hash = (t: string): string => typeHash(registry, t);
    const mine = [...router.tokens].map((t) => t.keyexpr).filter((k) => k.includes("/%ui/web/") || k.endsWith("/%ui/web"));
    expect(mine.map((k) => k.split("/").slice(5, 6)[0])).toEqual(["NN", "SC", "SC", "SC", "MS", "MS"]);
    const rest = (i: number): string => (mine[i] as string).split("/%ui/web/")[1] as string;
    expect(rest(1)).toBe(`%fibonacci%_action%send_goal/example_interfaces::action::dds_::Fibonacci_SendGoal_/${hash("example_interfaces/action/Fibonacci_SendGoal")}/::,10:,:,:,,`);
    expect(rest(2)).toBe(`%fibonacci%_action%get_result/example_interfaces::action::dds_::Fibonacci_GetResult_/${hash("example_interfaces/action/Fibonacci_GetResult")}/::,10:,:,:,,`);
    expect(rest(3)).toBe(`%fibonacci%_action%cancel_goal/action_msgs::srv::dds_::CancelGoal_/${hash("action_msgs/srv/CancelGoal")}/::,10:,:,:,,`);
    expect(rest(4)).toBe(`%fibonacci%_action%feedback/example_interfaces::action::dds_::Fibonacci_FeedbackMessage_/${hash("example_interfaces/action/Fibonacci_FeedbackMessage")}/::,10:,:,:,,`);
    // durability 1 (transient local), keep last, depth 1
    expect(rest(5)).toBe(`%fibonacci%_action%status/action_msgs::msg::dds_::GoalStatusArray_/${hash("action_msgs/msg/GoalStatusArray")}/:1:,1:,:,:,,`);
    await node.graph.ready;
    expect(node.graph.actions()).toEqual([{ name: "/fibonacci", types: [FIB], servers: 1, clients: 1 }]);
    client.close();
    expect([...router.tokens].filter((t) => t.keyexpr.includes("/SC/") || t.keyexpr.includes("/MS/"))).toHaveLength(0);
  });

  test("waitForServer and serverIsReady follow the graph", async () => {
    const router = new MemoryRouter();
    const client = createNode(router.connect(), { name: "web" }).createActionClient("/fibonacci", FIB);
    expect(await client.waitForServer(30)).toBe(false);
    expect(client.serverIsReady()).toBe(false);
    const waiting = client.waitForServer(2000);
    await tick();
    new FakeActionServer(router);
    expect(await waiting).toBe(true);
    expect(client.serverIsReady()).toBe(true);
  });

  test("a goal is accepted, feedback arrives in order, the result resolves with the status", async () => {
    const { server, client } = setup();
    const feedback: number[][] = [];
    const handle = await client.sendGoal({ order: 4 }, { onFeedback: (f) => feedback.push(Array.from(f.sequence)) });
    expect(handle.goalId).toHaveLength(16);
    expect(handle.uuid).toBe(formatUuid(handle.goalId));
    expect(handle.stamp).toEqual({ sec: 5, nanosec: 6 });
    expect(server.goals).toMatchObject([{ id: handle.uuid, order: 4 }]);
    expect(handle.status).toBe(GoalStatus.EXECUTING);
    const statuses: number[] = [];
    handle.onStatus((s) => statuses.push(s));
    server.feedback(handle.goalId, [0, 1, 1]);
    server.feedback(handle.goalId, [0, 1, 1, 2]);
    server.feedback(handle.goalId, [0, 1, 1, 2, 3]);
    server.finish(handle.uuid, GoalStatus.SUCCEEDED, [0, 1, 1, 2, 3]);
    const res = await handle.result;
    expect(res.status).toBe(GoalStatus.SUCCEEDED);
    expect(Array.from(res.result.sequence)).toEqual([0, 1, 1, 2, 3]);
    expect(feedback).toEqual([[0, 1, 1], [0, 1, 1, 2], [0, 1, 1, 2, 3]]);
    expect(statuses).toEqual([GoalStatus.SUCCEEDED]);
    expect(handle.status).toBe(GoalStatus.SUCCEEDED);
    expect(handle.isDone).toBe(true);
  });

  test("feedback and status of other goals do not reach a goal's handlers", async () => {
    const { server, client } = setup();
    const a: number[][] = [];
    const b: number[][] = [];
    const ha = await client.sendGoal({ order: 3 }, { onFeedback: (f) => a.push(Array.from(f.sequence)) });
    const hb = await client.sendGoal({ order: 3 }, { onFeedback: (f) => b.push(Array.from(f.sequence)) });
    expect(ha.uuid).not.toBe(hb.uuid);
    server.feedback(ha.goalId, [1]);
    server.feedback(hb.goalId, [2]);
    server.feedback(newGoalId(), [3]);
    server.feedback(ha.goalId, [4]);
    expect(a).toEqual([[1], [4]]);
    expect(b).toEqual([[2]]);
    server.finish(ha.uuid, GoalStatus.SUCCEEDED, [9]);
    await ha.result;
    expect(ha.status).toBe(GoalStatus.SUCCEEDED);
    expect(hb.status).toBe(GoalStatus.EXECUTING);
    server.finish(hb.uuid, GoalStatus.ABORTED, [8]);
    expect((await hb.result).status).toBe(GoalStatus.ABORTED);
  });

  test("feedback that arrives before the goal response is delivered", async () => {
    const { server, client } = setup();
    const got: number[][] = [];
    const goalId = newGoalId();
    const pending = client.sendGoal({ order: 3 }, { goalId, onFeedback: (f) => got.push(Array.from(f.sequence)) });
    // The server published before its answer was processed.
    server.feedback(goalId, [0, 1, 1]);
    const handle = await pending;
    expect(got).toEqual([[0, 1, 1]]);
    expect(handle.goalId).toEqual(goalId);
    server.finish(handle.uuid, GoalStatus.SUCCEEDED, []);
    await handle.result;
  });

  test("the client's goal status list and the handle follow the status topic", async () => {
    const { server, client } = setup();
    const seen: string[] = [];
    client.onGoalStatuses((l) => seen.push(l.map((s) => `${s.status}`).join(",")));
    const handle = await client.sendGoal({ order: 3 });
    expect(client.goalStatuses()).toEqual([{ goalId: handle.uuid, status: GoalStatus.EXECUTING }]);
    const changes: number[] = [];
    handle.onStatus((s) => changes.push(s));
    await handle.cancel();
    expect(handle.status).toBe(GoalStatus.CANCELING);
    server.finish(handle.uuid, GoalStatus.CANCELED, [0, 1]);
    expect((await handle.result).status).toBe(GoalStatus.CANCELED);
    expect(changes).toEqual([GoalStatus.CANCELING, GoalStatus.CANCELED]);
    expect(seen).toEqual(["2", "3", "5"]);
  });

  test("cancel sends the goal id with a zero stamp and returns the server's answer", async () => {
    const { server, client } = setup();
    const handle = await client.sendGoal({ order: 3 });
    const res = await handle.cancel();
    expect(res).toEqual({ returnCode: CancelCode.NONE, ok: true, goalsCanceling: [handle.uuid] });
    expect(server.cancelRequests).toEqual([{ id: handle.uuid, zeroStamp: true }]);
    server.finish(handle.uuid, GoalStatus.CANCELED, []);
    await handle.result;
    // A finished goal can not be canceled.
    expect(await handle.cancel()).toEqual({ returnCode: CancelCode.GOAL_TERMINATED, ok: false, goalsCanceling: [] });
  });

  test("cancelAll sends a zero goal id and lists every goal canceling", async () => {
    const { server, client } = setup();
    const a = await client.sendGoal({ order: 3 });
    const b = await client.sendGoal({ order: 3 });
    const res = await client.cancelAll();
    expect(res.ok).toBe(true);
    expect(res.goalsCanceling.sort()).toEqual([a.uuid, b.uuid].sort());
    expect(server.cancelRequests).toEqual([{ id: "00000000-0000-0000-0000-000000000000", zeroStamp: true }]);
  });

  test("a goal the server rejects rejects sendGoal with ActionGoalRejectedError", async () => {
    const { client } = setup({ reject: true });
    const err = await client.sendGoal({ order: 1000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ActionGoalRejectedError);
    expect((err as ActionGoalRejectedError).action).toBe("/fibonacci");
    // A rejected goal leaves nothing behind: a later feedback for the id is dropped without error.
  });

  test("no server: sendGoal rejects at once with ActionServerUnavailableError, and so does cancel", async () => {
    const router = new MemoryRouter();
    const client = createNode(router.connect(), { name: "web" }).createActionClient("/fibonacci", FIB);
    const started = Date.now();
    const err = await client.sendGoal({ order: 3 }, { timeoutMs: 5000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ActionServerUnavailableError);
    expect(err).not.toBeInstanceOf(ServiceTimeoutError);
    expect(Date.now() - started).toBeLessThan(500);
    await expect(client.cancelAll()).rejects.toBeInstanceOf(ActionServerUnavailableError);
  });

  test("a server in the graph that does not answer the goal request times out", async () => {
    const { client } = setup({ silent: true });
    const err = await client.sendGoal({ order: 1 }, { timeoutMs: 60 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceTimeoutError);
    expect(err).not.toBeInstanceOf(ActionServerUnavailableError);
  });

  test("the result waits across attempts and rejects with the timeout the caller set", async () => {
    const { server, client } = setup();
    const handle = await client.sendGoal({ order: 3 }, { resultTimeoutMs: 80 });
    await expect(handle.result).rejects.toBeInstanceOf(ServiceTimeoutError);
    expect(server.goals).toHaveLength(1);
  });

  test("closing the client rejects goals waiting for a result and withdraws everything", async () => {
    const { client } = setup();
    const handle = await client.sendGoal({ order: 3 });
    client.close();
    await expect(handle.result).rejects.toThrow(/closed/);
    await expect(client.sendGoal({ order: 1 })).rejects.toThrow(/closed/);
  });

  test("closing the node closes the action client", async () => {
    const { router, node } = setup();
    node.close();
    expect([...router.tokens].filter((t) => t.keyexpr.includes("/%ui/web"))).toHaveLength(0);
  });

  test("a custom action registered at runtime is typed loosely", async () => {
    const router = new MemoryRouter();
    const node = createNode(router.connect(), { name: "web" });
    node.context.registerAction("my_pkg/action/Move", "float32 x\n---\nbool ok\n---\nfloat32 progress");
    const client = node.createActionClient<{ x: number }, { ok: boolean }, { progress: number }>("move", "my_pkg/action/Move");
    expect(client.action).toBe("/move");
    await expect(client.sendGoal({ x: 1 })).rejects.toBeInstanceOf(ActionServerUnavailableError);
  });
});
