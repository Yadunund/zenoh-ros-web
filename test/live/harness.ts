// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Live tier harness: a private rmw_zenohd (rmw_zenoh's default router config, only the listen
// locators overridden) and ROS demo nodes that connect to it. Every process is started in its own
// process group and stopped by PID; `stop` fails if anything survives.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { freePort, ProcessSet, sleep, waitForPort, type Managed } from "../../bench/src/proc.js";

/** The ROS installation tests run against, or null when there is none (the Live tier is skipped). */
export function rosPrefix(): string | null {
  const p = process.env["CONDA_PREFIX"];
  if (!p) return null;
  const needed = ["lib/rmw_zenoh_cpp/rmw_zenohd", "lib/demo_nodes_cpp/talker", "lib/demo_nodes_cpp/listener"];
  return needed.every((f) => existsSync(path.join(p, f))) ? p : null;
}

export const LIVE_AVAILABLE = rosPrefix() !== null;

// CI sets ZENOH_ROS_WEB_REQUIRE_LIVE=1 so that a missing ROS installation or rclcpp helper fails the run
// instead of skipping the tests that need it.
if (process.env["ZENOH_ROS_WEB_REQUIRE_LIVE"] === "1") {
  if (!LIVE_AVAILABLE) throw new Error("ZENOH_ROS_WEB_REQUIRE_LIVE=1, but CONDA_PREFIX lacks rmw_zenoh_cpp or demo_nodes_cpp");
  const missing = ["web_interop", "fixture_rpc", "scene_publisher"].filter((b) => !existsSync(benchBinary(b)));
  if (missing.length > 0) throw new Error(`ZENOH_ROS_WEB_REQUIRE_LIVE=1, but bench/build/publisher lacks ${missing.join(", ")} (pixi run -e live build-helpers)`);
}

/** Path of an executable built by `pixi run bench-setup` into bench/build/publisher. */
export function benchBinary(binary: string): string {
  return path.join(import.meta.dirname, "../../bench/build/publisher", binary);
}

export class LiveEnv {
  readonly processes = new ProcessSet();
  readonly logDir: string;
  router!: Managed;
  private readonly prefix: string;
  private routerSeq = 0;

  private constructor(
    prefix: string,
    readonly port: number,
    readonly wsPort: number,
  ) {
    this.prefix = prefix;
    this.logDir = mkdtempSync(path.join(tmpdir(), "zenoh-ros-web-live-"));
    mkdirSync(this.logDir, { recursive: true });
  }

  static async start(): Promise<LiveEnv> {
    const prefix = rosPrefix();
    if (!prefix) throw new Error("no ROS installation (CONDA_PREFIX lacks rmw_zenoh_cpp or demo_nodes_cpp)");
    const env = new LiveEnv(prefix, await freePort(), await freePort());
    try {
      await env.startRouter();
    } catch (e) {
      await env.stop().catch(() => undefined);
      throw e;
    }
    return env;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.wsPort}`;
  }

  /** Environment of ROS processes: rmw_zenoh, connecting to this router. */
  get rosEnv(): Record<string, string> {
    return {
      RMW_IMPLEMENTATION: "rmw_zenoh_cpp",
      ZENOH_CONFIG_OVERRIDE: `connect/endpoints=["tcp/127.0.0.1:${this.port}"]`,
    };
  }

  /** Starts the router on this environment's ports. */
  async startRouter(): Promise<Managed> {
    const endpoints = [`tcp/127.0.0.1:${this.port}`, `ws/127.0.0.1:${this.wsPort}`];
    this.router = this.processes.spawn("router", path.join(this.prefix, "lib/rmw_zenoh_cpp/rmw_zenohd"), [], {
      env: { ZENOH_CONFIG_OVERRIDE: `listen/endpoints=${JSON.stringify(endpoints)}` },
      logPath: path.join(this.logDir, `router-${this.routerSeq++}.log`),
    });
    await waitForPort(this.port, 15_000);
    await waitForPort(this.wsPort, 15_000);
    return this.router;
  }

  /** Stops the router by PID and waits until its ports are closed. */
  async stopRouter(): Promise<void> {
    const left = await this.processes.stop(this.router);
    if (left.length > 0) throw new Error(`router processes survived: ${left.join(", ")}`);
    const end = Date.now() + 10_000;
    while (Date.now() < end && (await portOpen(this.port))) await sleep(50);
  }

  /** Starts a binary of a ROS package's libexec directory, for example `demo_nodes_cpp/talker`. */
  spawnRos(name: string, binary: string, args: string[] = [], env: Record<string, string> = {}): Managed {
    return this.processes.spawn(name, path.join(this.prefix, "lib", binary), args, {
      env: { ...this.rosEnv, ...env },
      logPath: path.join(this.logDir, `${name}.log`),
    });
  }

  /** Starts a Python script with the ROS environment's interpreter. */
  spawnPython(name: string, script: string, args: string[] = []): Managed {
    return this.processes.spawn(name, path.join(this.prefix, "bin/python"), [script, ...args], {
      env: this.rosEnv,
      logPath: path.join(this.logDir, `${name}.log`),
    });
  }

  /** Starts an executable of the bench's rclcpp build (bench/build/publisher) with the ROS environment. */
  spawnBench(name: string, binary: string, args: string[] = []): Managed {
    return this.processes.spawn(name, benchBinary(binary), args, {
      env: this.rosEnv,
      logPath: path.join(this.logDir, `${name}.log`),
    });
  }

  log(m: Managed): string {
    try {
      return readFileSync(m.logPath, "utf8");
    } catch {
      return "";
    }
  }

  /** Stops everything this environment started and throws if a process survives. */
  async stop(): Promise<void> {
    await this.processes.stopAll();
    const left = this.processes.survivors();
    if (left.length > 0) throw new Error(`processes left running: ${left.join(", ")}`);
    if (process.env["ZENOH_ROS_WEB_KEEP_LOGS"] !== "1") rmSync(this.logDir, { recursive: true, force: true });
  }
}

async function portOpen(port: number): Promise<boolean> {
  try {
    await waitForPort(port, 200);
    return true;
  } catch {
    return false;
  }
}

/** Polls until the condition holds; fails with the description after the timeout. */
export async function until(description: string, condition: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${description}`);
    await sleep(50);
  }
}
