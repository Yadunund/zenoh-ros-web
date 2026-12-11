// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import type { ArmStartContext } from "../arm.js";
import { envPrefix } from "../paths.js";
import { freePort, waitForPort, type Managed } from "../proc.js";

/** The one override outside the locators: the shared-memory transport, used only by the `-shm` variants of the zenoh arm. */
export const SHM_OVERRIDE = "transport/shared_memory/enabled=true";

/** Environment that points ROS processes at a private router; only the locator is overridden (plus shared memory when `shm`). */
export function rosEnv(routerPort: number, opts: { shm?: boolean } = {}): Record<string, string> {
  const overrides = [`connect/endpoints=["tcp/127.0.0.1:${routerPort}"]`, ...(opts.shm ? [SHM_OVERRIDE] : [])];
  return {
    RMW_IMPLEMENTATION: "rmw_zenoh_cpp",
    ZENOH_CONFIG_OVERRIDE: overrides.join(";"),
  };
}

export function routerConfigPath(): string {
  return path.join(envPrefix(), "share/rmw_zenoh_cpp/config/DEFAULT_RMW_ZENOH_ROUTER_CONFIG.json5");
}

/**
 * rmw_zenoh's stock router with its default config; only the listen locators are overridden: tcp
 * for ROS processes and, with `ws`, a WebSocket locator for browsers.
 */
export async function startRmwZenohd(
  ctx: ArmStartContext,
  opts: { ws?: boolean; shm?: boolean; extraEnv?: Record<string, string> } = {},
): Promise<{ port: number; wsPort: number; router: Managed }> {
  const port = await freePort();
  const wsPort = opts.ws ? await freePort() : 0;
  const endpoints = [`tcp/127.0.0.1:${port}`, ...(opts.ws ? [`ws/127.0.0.1:${wsPort}`] : [])];
  const router = ctx.processes.spawn("router", path.join(envPrefix(), "lib/rmw_zenoh_cpp/rmw_zenohd"), [], {
    env: { ZENOH_CONFIG_OVERRIDE: [`listen/endpoints=${JSON.stringify(endpoints)}`, ...(opts.shm ? [SHM_OVERRIDE] : [])].join(";"), ...(opts.extraEnv ?? {}) },
    logPath: path.join(ctx.runDir, "router.log"),
  });
  await waitForPort(port, 15000);
  if (opts.ws) await waitForPort(wsPort, 15000);
  return { port, wsPort, router };
}
