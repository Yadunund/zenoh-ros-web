// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Starts the simulation of a configuration (`sim/run.sh`: the project router and the ROS processes
// behind it) on free ports, and stops it by PID.

import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SIM_SCRIPT = path.join(HERE, "..", "sim", "run.sh");

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** Whether something accepts connections on the port; the probe connection is closed at once, so the listener is not held up by it. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** The pids of every process below `pid`, read from /proc. */
export function descendants(pid: number): number[] {
  const parents = new Map<number, number>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      parents.set(Number(name), Number(fields[1]));
    } catch {
      // gone
    }
  }
  const out: number[] = [];
  const walk = (p: number): void => {
    for (const [child, parent] of parents) {
      if (parent !== p) continue;
      out.push(child);
      walk(child);
    }
  };
  walk(pid);
  return out;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export interface Sim {
  routerWs: string;
  child: ChildProcess;
  stop(): Promise<string[]>;
}

export async function startSim(config: string, logPath: string): Promise<Sim> {
  const tcp = await freePort();
  const ws = await freePort();
  const { openSync } = await import("node:fs");
  const log = openSync(logPath, "w");
  const child = spawn("bash", [SIM_SCRIPT, config], {
    env: { ...process.env, VIZ_ROUTER_PORT: String(tcp), VIZ_ROUTER_WS_PORT: String(ws) },
    stdio: ["ignore", log, log],
  });
  const pid = child.pid;
  if (!pid) throw new Error("the simulation did not start");
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await listening(ws)) break;
    if (child.exitCode !== null) throw new Error(`the simulation exited (${child.exitCode}); see ${logPath}`);
    await sleep(200);
  }
  return {
    routerWs: `ws://127.0.0.1:${ws}`,
    child,
    async stop() {
      const below = descendants(pid);
      if (child.exitCode === null) {
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        process.kill(pid, "SIGINT");
        await Promise.race([exited, sleep(40000)]);
      }
      const left = [pid, ...below].filter(alive);
      for (const p of left) {
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone
        }
      }
      return left.map((p) => `pid ${p}`);
    },
  };
}
