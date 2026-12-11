// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Live tier: the action client against a real rmw_zenohd and the rclcpp Fibonacci action server of
// bench/publisher (`fixture_rpc serve`, which rejects goals of an order above 100).

import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Session } from "../../src/zenoh/index.js";
import {
  ActionGoalRejectedError,
  ActionServerUnavailableError,
  createContext,
  createNode,
  GoalStatus,
  ServiceUnavailableError,
  type ActionClient,
  type Node,
  type RosContext,
  type StandardActions,
} from "../../src/ros/index.js";
import { benchBinary, LIVE_AVAILABLE, LiveEnv, until } from "./harness.js";

const HELPERS = existsSync(benchBinary("fixture_rpc"));
const ACTION = "/fixture/rpc/fibonacci";
const FIB = "example_interfaces/action/Fibonacci";
type Fib = ActionClient<StandardActions[typeof FIB]["goal"], StandardActions[typeof FIB]["result"], StandardActions[typeof FIB]["feedback"]>;

const FIBONACCI = (n: number): number[] => {
  const out = [0, 1];
  for (let i = 1; i < n; i++) out.push((out[i] as number) + (out[i - 1] as number));
  return out;
};

describe.skipIf(!LIVE_AVAILABLE || !HELPERS)("live: action client against rmw_zenohd and an rclcpp action server", () => {
  let env: LiveEnv;
  const sessions: Session[] = [];
  const contexts: RosContext[] = [];

  async function node(name: string): Promise<Node> {
    const session = await Session.open(env.wsUrl, { onWarning: (m) => console.warn("zenoh warning:", m), reconnect: { initialDelayMs: 100, maxDelayMs: 500 } });
    sessions.push(session);
    const ctx = createContext(session, { onError: (e) => console.warn("ros error:", e.message) });
    contexts.push(ctx);
    return createNode(ctx, { name });
  }

  async function ready(n: Node): Promise<Fib> {
    const client = n.createActionClient(ACTION, FIB);
    expect(await client.waitForServer(20_000)).toBe(true);
    return client;
  }

  /** The server's queryables can lag its tokens; retries until the goal is accepted. */
  async function sendWhenServing(client: Fib, order: number, onFeedback?: (f: { sequence: Int32Array }) => void) {
    let handle: Awaited<ReturnType<Fib["sendGoal"]>> | undefined;
    await until("the goal to be accepted", async () => {
      try {
        handle = await client.sendGoal({ order }, onFeedback ? { onFeedback, timeoutMs: 3000 } : { timeoutMs: 3000 });
        return true;
      } catch (e) {
        if (e instanceof ActionServerUnavailableError) return false;
        throw e;
      }
    });
    return handle as NonNullable<typeof handle>;
  }

  beforeAll(async () => {
    env = await LiveEnv.start();
  });

  afterEach(() => {
    for (const c of contexts.splice(0)) c.close();
    for (const s of sessions.splice(0)) s.close();
  });

  afterAll(async () => {
    await env.stop();
  });

  test("a goal is accepted, feedback arrives in order with the right sequences, and the result is correct", async () => {
    const server = env.spawnBench("fib-basic", "fixture_rpc", ["serve"]);
    const client = await ready(await node("web_action"));
    const feedback: number[][] = [];
    const handle = await sendWhenServing(client, 6, (f) => feedback.push(Array.from(f.sequence)));
    const result = await handle.result;
    expect(result.status).toBe(GoalStatus.SUCCEEDED);
    expect(Array.from(result.result.sequence)).toEqual([0, 1, 1, 2, 3, 5, 8]);
    // Feedback k carries the first k + 3 numbers of the sequence.
    expect(feedback).toEqual([3, 4, 5, 6, 7].map((n) => FIBONACCI(6).slice(0, n)));
    expect(handle.status).toBe(GoalStatus.SUCCEEDED);
    expect(handle.stamp).toEqual({ sec: expect.any(Number), nanosec: expect.any(Number) });
    await env.processes.stop(server);
  });

  test("cancel mid-goal: the response is ok, the final status is CANCELED, and the result resolves canceled", async () => {
    const server = env.spawnBench("fib-cancel", "fixture_rpc", ["serve"]);
    const client = await ready(await node("web_action_cancel"));
    const feedback: number[][] = [];
    const handle = await sendWhenServing(client, 60, (f) => feedback.push(Array.from(f.sequence)));
    const statuses: number[] = [];
    handle.onStatus((s) => statuses.push(s));
    await until("two feedback messages", () => feedback.length >= 2);
    const cancel = await handle.cancel();
    expect(cancel.ok).toBe(true);
    expect(cancel.goalsCanceling).toEqual([handle.uuid]);
    const result = await handle.result;
    expect(result.status).toBe(GoalStatus.CANCELED);
    expect(handle.status).toBe(GoalStatus.CANCELED);
    expect(statuses[statuses.length - 1]).toBe(GoalStatus.CANCELED);
    expect(feedback.length).toBeLessThan(59);
    // The finished goal can not be canceled again.
    expect((await handle.cancel()).ok).toBe(false);
    await env.processes.stop(server);
  });

  test("cancelAll cancels the goals the server is running", async () => {
    const server = env.spawnBench("fib-cancel-all", "fixture_rpc", ["serve"]);
    const client = await ready(await node("web_action_cancel_all"));
    const a = await sendWhenServing(client, 60);
    const b = await sendWhenServing(client, 60);
    const res = await client.cancelAll();
    expect(res.ok).toBe(true);
    expect(res.goalsCanceling.sort()).toEqual([a.uuid, b.uuid].sort());
    expect((await a.result).status).toBe(GoalStatus.CANCELED);
    expect((await b.result).status).toBe(GoalStatus.CANCELED);
    await env.processes.stop(server);
  });

  test("a goal the server rejects rejects sendGoal", async () => {
    const server = env.spawnBench("fib-reject", "fixture_rpc", ["serve"]);
    const client = await ready(await node("web_action_reject"));
    await sendWhenServing(client, 3).then((h) => h.result);
    await expect(client.sendGoal({ order: 101 })).rejects.toBeInstanceOf(ActionGoalRejectedError);
    await env.processes.stop(server);
  });

  test("sending a goal and calling a service with no server reject at once as unavailable", async () => {
    const n = await node("web_action_none");
    const client = n.createActionClient("/no/such/action", FIB);
    const service = n.createClient("/no/such/service", "example_interfaces/srv/AddTwoInts");
    const started = Date.now();
    await expect(client.sendGoal({ order: 3 }, { timeoutMs: 8000 })).rejects.toBeInstanceOf(ActionServerUnavailableError);
    await expect(service.call({ a: 1, b: 2 }, { timeoutMs: 8000 })).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(client.serverIsReady()).toBe(false);
  });

  test("a client that starts late sees the current goal statuses (status is transient local)", async () => {
    const server = env.spawnBench("fib-late", "fixture_rpc", ["serve"]);
    const first = await ready(await node("web_action_first"));
    const feedback: number[][] = [];
    const handle = await sendWhenServing(first, 60, (f) => feedback.push(Array.from(f.sequence)));
    await until("feedback", () => feedback.length >= 2);
    const late = await ready(await node("web_action_late"));
    await until("the late client to see the executing goal", () => late.goalStatuses().some((s) => s.goalId === handle.uuid && s.status === GoalStatus.EXECUTING));
    await handle.cancel();
    await handle.result;
    await until("the late client to see the canceled goal", () => late.goalStatuses().some((s) => s.goalId === handle.uuid && s.status === GoalStatus.CANCELED));
    await env.processes.stop(server);
  });

  test("the graph lists the action with our client, and the server's endpoints use the QoS the client uses", async () => {
    const server = env.spawnBench("fib-graph", "fixture_rpc", ["serve"]);
    const ours = await node("web_action_graph");
    const client = await ready(ours);
    const watcher = await node("web_action_watcher");
    const g = watcher.graph;
    // The tokens of servers of earlier tests leave the graph a moment after their processes exit.
    await until("our client and only this test's server in the action", () => {
      const a = g.actions().find((x) => x.name === ACTION);
      return a?.clients === 1 && a.servers === 1;
    });
    expect(g.actions().find((a) => a.name === ACTION)).toMatchObject({ types: [FIB], servers: 1, clients: 1 });
    const base = `${ACTION}/_action`;
    expect(g.clients(`${base}/send_goal`).map((c) => c.node)).toEqual(["/web_action_graph"]);
    expect(g.clients(`${base}/get_result`)).toHaveLength(1);
    expect(g.clients(`${base}/cancel_goal`)).toHaveLength(1);
    expect(g.subscriptions(`${base}/feedback`).map((s) => s.node)).toEqual(["/web_action_graph"]);
    expect(g.subscriptions(`${base}/status`).map((s) => s.node)).toEqual(["/web_action_graph"]);
    // Our endpoints carry the same QoS (durability, reliability, history, depth) as the rclcpp server's.
    const comparable = (q: { reliability?: string; durability?: string; history?: string; depth?: number }) => ({ reliability: q.reliability, durability: q.durability, history: q.history, depth: q.depth });
    expect(comparable(g.subscriptions(`${base}/status`)[0]?.qos ?? {})).toEqual(comparable(g.publishers(`${base}/status`)[0]?.qos ?? {}));
    expect(comparable(g.subscriptions(`${base}/feedback`)[0]?.qos ?? {})).toEqual(comparable(g.publishers(`${base}/feedback`)[0]?.qos ?? {}));
    for (const part of ["send_goal", "get_result", "cancel_goal"]) {
      expect(comparable(g.clients(`${base}/${part}`)[0]?.qos ?? {})).toEqual(comparable(g.servers(`${base}/${part}`)[0]?.qos ?? {}));
    }
    expect(g.clients(`${base}/send_goal`)[0]?.typeHash).toBe(g.servers(`${base}/send_goal`)[0]?.typeHash);
    client.close();
    await until("our client to leave the action", () => g.actions().find((a) => a.name === ACTION)?.clients === 0);
    await env.processes.stop(server);
  });

  test("the action client keeps working after a router restart", async () => {
    const server = env.spawnBench("fib-reconnect", "fixture_rpc", ["serve"]);
    const client = await ready(await node("web_action_reconnect"));
    expect((await (await sendWhenServing(client, 3)).result).status).toBe(GoalStatus.SUCCEEDED);

    await env.stopRouter();
    await until("the sessions to notice", () => sessions.every((s) => s.state === "reconnecting"), 15_000);
    await env.startRouter();
    await until("the sessions to reopen", () => sessions.every((s) => s.state === "open"), 30_000);
    await until("the server to be back", () => client.serverIsReady(), 30_000);

    const feedback: number[][] = [];
    let handle: Awaited<ReturnType<Fib["sendGoal"]>> | undefined;
    await until("a goal after the restart to be accepted", async () => {
      try {
        handle = await client.sendGoal({ order: 4 }, { timeoutMs: 3000, onFeedback: (f) => feedback.push(Array.from(f.sequence)) });
        return true;
      } catch {
        return false;
      }
    }, 30_000);
    const result = await (handle as NonNullable<typeof handle>).result;
    expect(result.status).toBe(GoalStatus.SUCCEEDED);
    expect(Array.from(result.result.sequence)).toEqual([0, 1, 1, 2, 3]);
    expect(feedback.length).toBeGreaterThan(0);
    await env.processes.stop(server);
  });
});
