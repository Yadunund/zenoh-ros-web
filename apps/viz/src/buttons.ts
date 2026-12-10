// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The buttons of a configuration: a service call or an action goal each. A `ButtonRunner` owns the
// client, runs one call at a time, and reports its progress as a state and a line of text.

import { ActionGoalRejectedError, ActionServerUnavailableError, ServiceTimeoutError, ServiceUnavailableError, goalStatusName, GoalStatus, type GoalHandle, type Node } from "zenoh-ros-web/ros";
import type { ButtonConfig } from "./config.js";

export type ButtonState = "idle" | "working" | "ok" | "failed";

export interface ButtonReport {
  state: ButtonState;
  text: string;
  /** True while an action goal runs and can be cancelled. */
  cancellable: boolean;
}

/** A short text of a decoded reply, feedback or result: scalars of the first level, long arrays and buffers left out. */
export function summarize(value: unknown, maxLength = 90): string {
  if (value === null || typeof value !== "object") return String(value);
  const parts: string[] = [];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "number") parts.push(`${k} ${Number.isInteger(v) ? v : v.toFixed(2)}`);
    else if (typeof v === "bigint" || typeof v === "boolean") parts.push(`${k} ${v}`);
    else if (typeof v === "string" && v !== "") parts.push(`${k} ${v}`);
    else if (v && typeof v === "object" && !ArrayBuffer.isView(v) && !Array.isArray(v)) {
      const inner = summarize(v, maxLength);
      if (inner !== "") parts.push(`${k} {${inner}}`);
    }
  }
  const text = parts.join(", ");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}

function describeError(e: unknown): string {
  if (e instanceof ServiceUnavailableError || e instanceof ActionServerUnavailableError) return "no server";
  if (e instanceof ServiceTimeoutError) return "timed out";
  if (e instanceof ActionGoalRejectedError) return "goal rejected";
  return e instanceof Error ? e.message : String(e);
}

export class ButtonRunner {
  report: ButtonReport = { state: "idle", text: "", cancellable: false };
  private readonly listeners = new Set<(r: ButtonReport) => void>();
  private goal: GoalHandle<unknown> | null = null;
  private client: ReturnType<Node["createClient"]> | ReturnType<Node["createActionClient"]> | null = null;

  constructor(
    readonly config: ButtonConfig,
    private readonly node: () => Node | null,
  ) {}

  onReport(listener: (r: ButtonReport) => void): void {
    this.listeners.add(listener);
  }

  private set(state: ButtonState, text: string, cancellable = false): void {
    this.report = { state, text, cancellable };
    for (const l of this.listeners) l(this.report);
  }

  /** Runs the call; resolves when it has finished (a goal: when it has a result). Ignored while one is running. */
  async run(): Promise<void> {
    if (this.report.state === "working") return;
    const node = this.node();
    if (!node) {
      this.set("failed", "not connected");
      return;
    }
    this.set("working", "calling");
    const cfg = this.config;
    try {
      if (cfg.kind === "service") {
        const client = (this.client ??= node.createClient(cfg.service, cfg.type)) as ReturnType<Node["createClient"]>;
        const reply = await client.call((cfg.request ?? {}) as never, { timeoutMs: cfg.timeoutMs ?? 5000 });
        const text = summarize(reply);
        this.set("ok", text === "" ? "done" : text);
      } else {
        const client = (this.client ??= node.createActionClient(cfg.action, cfg.type)) as ReturnType<Node["createActionClient"]>;
        const goal = await client.sendGoal((cfg.goal ?? {}) as never, {
          timeoutMs: cfg.timeoutMs ?? 10000,
          onFeedback: (f) => this.set("working", `executing ${summarize(f)}`.trim(), true),
        });
        this.goal = goal as GoalHandle<unknown>;
        this.set("working", "accepted", true);
        const { status, result } = await goal.result;
        const detail = summarize(result);
        this.goal = null;
        const name = goalStatusName(status).toLowerCase();
        this.set(status === GoalStatus.SUCCEEDED ? "ok" : "failed", detail === "" ? name : `${name}, ${detail}`);
      }
    } catch (e) {
      this.goal = null;
      this.set("failed", describeError(e));
    }
  }

  /** Cancels the running goal; the goal's result then reports it as cancelled. */
  async cancel(): Promise<void> {
    await this.goal?.cancel();
  }

  dispose(): void {
    (this.client as { close?: () => void } | null)?.close?.();
    this.client = null;
  }
}
