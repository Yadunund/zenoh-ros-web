// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Facts about the machine and the installed packages that go into every record.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export interface MachineInfo {
  cpuModel: string;
  cores: number;
  ramGb: number;
  gpu: string;
  gpuDriver: string;
  kernel: string;
}

export function machineInfo(): MachineInfo {
  const cpuinfo = readFileSync("/proc/cpuinfo", "utf8");
  const model = /^model name\s*:\s*(.+)$/m.exec(cpuinfo)?.[1] ?? "unknown";
  const cores = (cpuinfo.match(/^processor\s*:/gm) ?? []).length;
  const mem = /^MemTotal:\s+(\d+) kB/m.exec(readFileSync("/proc/meminfo", "utf8"));
  let gpu = "unknown";
  let gpuDriver = "unknown";
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=name,driver_version", "--format=csv,noheader"], {
      encoding: "utf8",
    });
    const [name, driver] = out.trim().split(", ");
    gpu = name ?? gpu;
    gpuDriver = driver ?? gpuDriver;
  } catch {
    // no NVIDIA driver
  }
  return {
    cpuModel: model,
    cores,
    ramGb: mem ? Math.round((Number(mem[1]) / 1024 / 1024) * 10) / 10 : 0,
    gpu,
    gpuDriver,
    kernel: readFileSync("/proc/sys/kernel/osrelease", "utf8").trim(),
  };
}

export function loadAverage(): number[] {
  return readFileSync("/proc/loadavg", "utf8").split(" ").slice(0, 3).map(Number);
}

/** Version of an installed conda package in the active environment, or null. */
export function condaVersion(name: string): string | null {
  const prefix = process.env["CONDA_PREFIX"];
  if (!prefix) return null;
  const dir = path.join(prefix, "conda-meta");
  if (!existsSync(dir)) return null;
  const re = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d[^-]*)-[^-]+\\.json$`);
  for (const f of readdirSync(dir)) {
    const m = re.exec(f);
    if (m) return `${m[1]}`;
  }
  return null;
}

export interface Versions {
  zenohd: string | null;
  zenohPluginRest: string | null;
  libzenohc: string | null;
  rmwZenoh: string | null;
  foxgloveBridge: string | null;
  rerunSdk: string | null;
  rerunCli: string | null;
  rerunRosBridgeCommit: string | null;
  lichtblick: string | null;
}

export function packageVersions(rerunRosBridgeCommit: string | null, lichtblick: string | null): Versions {
  return {
    zenohd: condaVersion("zenohd"),
    zenohPluginRest: condaVersion("zenoh-plugin-rest"),
    libzenohc: condaVersion("libzenohc"),
    rmwZenoh: condaVersion("ros2-rmw-zenoh-cpp"),
    foxgloveBridge: condaVersion("ros2-foxglove-bridge"),
    rerunSdk: condaVersion("librerun-sdk"),
    rerunCli: condaVersion("rerun-sdk"),
    rerunRosBridgeCommit,
    lichtblick,
  };
}

export function gitCommit(repoRoot: string): { commit: string; dirty: boolean } {
  const run = (args: string[]): string => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  return { commit: run(["rev-parse", "HEAD"]), dirty: run(["status", "--porcelain"]).length > 0 };
}
