// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Process and port management. Every process is started by the harness and stopped by PID.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, readFileSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import net from "node:net";

/** Ports used by other services on the machine; a run never binds or connects to them. */
export const RESERVED_PORTS: ReadonlySet<number> = new Set([7491, 7492, 7473, 7447]);

function canBind(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

/** Asks the OS for a free port and checks it is free on every interface and not reserved. */
export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const p = (srv.address() as net.AddressInfo).port;
        srv.close(() => resolve(p));
      });
    });
    if (RESERVED_PORTS.has(port)) continue;
    if ((await canBind(port, "127.0.0.1")) && (await canBind(port, "0.0.0.0"))) return port;
  }
  throw new Error("no free port found");
}

/** Set by the signal handlers; runs poll it so an interrupt unwinds through their cleanup. */
export const interrupt = { requested: false };

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, "127.0.0.1");
      s.once("connect", () => {
        s.destroy();
        resolve(true);
      });
      s.once("error", () => resolve(false));
    });
    if (ok) return;
    await sleep(100);
  }
  throw new Error(`port ${port} did not open within ${timeoutMs} ms`);
}

export interface Managed {
  name: string;
  pid: number;
  logPath: string;
  child: ChildProcess;
  exited: boolean;
  exitCode: number | null;
}

export interface SpawnOptions {
  env?: Record<string, string>;
  cwd?: string;
  logPath: string;
}

export class ProcessSet {
  private readonly all: Managed[] = [];
  private readonly containers: string[] = [];
  private readonly stopped: { name: string; pids: Set<number> }[] = [];

  spawn(name: string, cmd: string, args: string[], opts: SpawnOptions): Managed {
    const fd = openSync(opts.logPath, "a");
    const child = spawn(cmd, args, {
      env: { ...process.env, ...opts.env },
      cwd: opts.cwd,
      stdio: ["ignore", fd, fd],
      // Its own process group, so the whole tree (wrappers and the binaries they start) can be
      // stopped together.
      detached: true,
    });
    closeSync(fd);
    if (child.pid === undefined) throw new Error(`failed to start ${name}`);
    const m: Managed = { name, pid: child.pid, logPath: opts.logPath, child, exited: false, exitCode: null };
    child.once("exit", (code) => {
      m.exited = true;
      m.exitCode = code;
    });
    this.all.push(m);
    return m;
  }

  list(): readonly Managed[] {
    return this.all;
  }

  /** Throws if any process exited before it was asked to stop. */
  assertAlive(): void {
    for (const m of this.all) {
      if (m.exited) throw new Error(`${m.name} (pid ${m.pid}) exited early with code ${m.exitCode}; see ${m.logPath}`);
    }
  }

  /** Registers a Docker container to be removed at teardown and checked by the leak guard. */
  addContainer(name: string): void {
    this.containers.push(name);
  }

  /**
   * Stops a process and everything in its process group or below it: SIGTERM to the group and to
   * each member found below it, then SIGKILL to the group and to each remaining member after the timeout. Returns the PIDs that
   * were still alive after SIGKILL.
   */
  async stop(m: Managed, timeoutMs = 8000): Promise<number[]> {
    const members = new Set<number>([...groupMembers(m.pid), ...(isAlive(m.pid) ? [m.pid, ...descendants(m.pid)] : [])]);
    this.stopped.push({ name: m.name, pids: members });
    signalGroup(m.pid, "SIGTERM");
    for (const pid of members) killPid(pid, "SIGTERM");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && [...members].some(isAlive)) await sleep(50);
    if ([...members].some(isAlive)) {
      signalGroup(m.pid, "SIGKILL");
      for (const pid of members) killPid(pid, "SIGKILL");
      const end = Date.now() + 3000;
      while (Date.now() < end && [...members].some(isAlive)) await sleep(50);
    }
    return [...members].filter(isAlive);
  }

  /** Stops every process in reverse start order, then removes containers. */
  async stopAll(): Promise<void> {
    for (const m of [...this.all].reverse()) await this.stop(m);
    for (const name of this.containers) {
      try {
        execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
      } catch {
        // already removed
      }
    }
  }

  /**
   * The leak guard: names every process this set started, or a container it started, that is still
   * alive. Call after stopAll.
   */
  survivors(): string[] {
    const out: string[] = [];
    for (const { name, pids } of this.stopped) {
      for (const pid of pids) {
        if (isAlive(pid)) out.push(`${name} pid ${pid} (${readProc(pid)?.cmdline.slice(0, 100) ?? "?"})`);
      }
    }
    for (const m of this.all) {
      if (isAlive(m.pid) || groupMembers(m.pid).length > 0) out.push(`${m.name} group ${m.pid}`);
    }
    for (const name of this.containers) {
      const running = execFileSync("docker", ["ps", "-q", "--filter", `name=^${name}$`], { encoding: "utf8" }).trim();
      if (running) out.push(`container ${name}`);
    }
    return out;
  }

  /** Number of processes that were stopped, for the leak guard's summary. */
  stoppedCount(): number {
    return new Set(this.stopped.flatMap((s) => [...s.pids])).size;
  }
}

/** Alive means present and not a zombie. */
export function isAlive(pid: number): boolean {
  const info = readProc(pid);
  return info !== null && info.state !== "Z";
}

function killPid(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    // already gone
  }
}

function signalGroup(pgid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(-pgid, sig);
  } catch {
    // no such group
  }
}

/** Live processes whose process group is pgid. */
export function groupMembers(pgid: number): number[] {
  const out: number[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const info = readProc(Number(name));
    if (info && info.pgid === pgid && info.state !== "Z") out.push(info.pid);
  }
  return out;
}

export async function waitForLog(m: Managed, pattern: RegExp, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pattern.test(await readFile(m.logPath, "utf8").catch(() => ""))) return;
    if (m.exited) throw new Error(`${m.name} exited (code ${m.exitCode}) before logging ${pattern}; see ${m.logPath}`);
    await sleep(100);
  }
  throw new Error(`${m.name} did not log ${pattern} within ${timeoutMs} ms; see ${m.logPath}`);
}

export interface ProcInfo {
  pid: number;
  ppid: number;
  pgid: number;
  state: string;
  rssKb: number;
  cpuTicks: number;
  cmdline: string;
}

/** Reads /proc/<pid>; null when the process is gone. */
export function readProc(pid: number): ProcInfo | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const state = rest[0] ?? "?";
    const ppid = Number(rest[1]);
    const pgid = Number(rest[2]);
    const cpuTicks = Number(rest[11]) + Number(rest[12]);
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const m = /^VmRSS:\s+(\d+) kB/m.exec(status);
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
    return { pid, ppid, pgid, state, rssKb: m ? Number(m[1]) : 0, cpuTicks, cmdline };
  } catch {
    return null;
  }
}

/** The PIDs of every descendant of root, found by walking parent links in /proc. */
export function descendants(root: number): number[] {
  const parent = new Map<number, number>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      parent.set(Number(name), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
    } catch {
      // exited while scanning
    }
  }
  const out: number[] = [];
  const frontier = [root];
  while (frontier.length) {
    const p = frontier.pop() as number;
    for (const [pid, ppid] of parent) {
      if (ppid === p) {
        out.push(pid);
        frontier.push(pid);
      }
    }
  }
  return out;
}

export const CLOCK_TICKS_PER_SECOND = 100;
