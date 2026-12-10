// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A stand-in for a `Node` that the Nav2 models take: action clients whose servers the test drives,
// service handlers, recorded publications and subscriptions the test feeds.

import type { Node } from "../../src/ros/index.js";

export class FakeGoal {
  status = 1;
  canceled = false;
  private settle!: (r: { status: number; result: unknown }) => void;
  readonly result = new Promise<{ status: number; result: unknown }>((r) => (this.settle = r));
  constructor(
    readonly goal: Record<string, unknown>,
    readonly onFeedback: ((f: unknown) => void) | undefined,
  ) {}
  async cancel(): Promise<{ ok: boolean }> {
    this.canceled = true;
    this.finish(5, {});
    return { ok: true };
  }
  finish(status: number, result: unknown): void {
    this.status = status;
    this.settle({ status, result });
  }
}

export class FakeActionClient {
  ready = true;
  reject = false;
  readonly goals: FakeGoal[] = [];
  private readonly statusListeners = new Set<(s: { goalId: string; status: number }[]) => void>();
  constructor(
    readonly name: string,
    readonly type: string,
  ) {}
  serverIsReady(): boolean {
    return this.ready;
  }
  async waitForServer(): Promise<boolean> {
    return this.ready;
  }
  async sendGoal(goal: Record<string, unknown>, opts: { onFeedback?: (f: unknown) => void } = {}): Promise<FakeGoal> {
    if (this.reject) throw new Error("goal rejected");
    const g = new FakeGoal(goal, opts.onFeedback);
    this.goals.push(g);
    return g;
  }
  onGoalStatuses(listener: (s: { goalId: string; status: number }[]) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }
  statuses(...status: number[]): void {
    for (const l of this.statusListeners) l(status.map((s, i) => ({ goalId: String(i), status: s })));
  }
  get last(): FakeGoal {
    const g = this.goals[this.goals.length - 1];
    if (!g) throw new Error(`no goal was sent to ${this.name}`);
    return g;
  }
  close(): void {}
}

export class FakeNode {
  readonly actions = new Map<string, FakeActionClient>();
  readonly subscriptions = new Map<string, (m: unknown) => void>();
  readonly published = new Map<string, unknown[]>();
  readonly qos = new Map<string, unknown>();
  readonly services = new Map<string, (req: Record<string, unknown>) => unknown>();
  readonly calls: { service: string; request: unknown }[] = [];
  readonly context = { registerDefinitions: (): void => undefined, registry: { hasMessage: (): boolean => true } };

  createActionClient(name: string, type: string): FakeActionClient {
    const c = new FakeActionClient(name, type);
    this.actions.set(name, c);
    return c;
  }
  createSubscription(topic: string, _type: string, handler: (m: unknown) => void): { close(): void } {
    this.subscriptions.set(topic, handler);
    return { close: () => this.subscriptions.delete(topic) };
  }
  createPublisher(topic: string, _type: string, opts: { qos?: unknown } = {}): { publish(m: unknown): void; close(): void } {
    this.published.set(topic, []);
    this.qos.set(topic, opts.qos);
    return { publish: (m) => this.published.get(topic)?.push(m), close: () => undefined };
  }
  createClient(service: string): { call(req: Record<string, unknown>): Promise<unknown>; close(): void } {
    return {
      call: async (req) => {
        this.calls.push({ service, request: req });
        const h = this.services.get(service);
        if (!h) throw new Error(`no server of ${service}`);
        return h(req);
      },
      close: () => undefined,
    };
  }
  feed(topic: string, message: unknown): void {
    const h = this.subscriptions.get(topic);
    if (!h) throw new Error(`no subscription of ${topic}`);
    h(message);
  }
  action(name: string): FakeActionClient {
    const a = this.actions.get(name);
    if (!a) throw new Error(`no action client of ${name}`);
    return a;
  }
  asNode(): Node {
    return this as unknown as Node;
  }
}

export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
