// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}

const importsOf = (file: string): string[] => [...readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] as string);

describe("layering", () => {
  test("three is imported only from src/viz", () => {
    for (const layer of ["cdr", "zenoh", "ros", "nav2"]) {
      for (const f of files(path.join(SRC, layer))) expect(importsOf(f).filter((i) => i === "three" || i.startsWith("three/")), f).toEqual([]);
    }
    const users = files(SRC).filter((f) => importsOf(f).some((i) => i === "three" || i.startsWith("three/")));
    expect(users.length).toBeGreaterThan(0);
    for (const f of users) expect(path.relative(SRC, f).startsWith("viz" + path.sep), f).toBe(true);
  });

  test("the layers below viz do not import viz", () => {
    for (const layer of ["cdr", "zenoh", "ros"]) {
      for (const f of files(path.join(SRC, layer))) expect(importsOf(f).filter((i) => /(^|\/)viz(\/|$)/.test(i)), f).toEqual([]);
    }
  });

  test("the nav2 module imports only the ros layer and its own files: no viz, no three.js", () => {
    for (const f of files(path.join(SRC, "nav2"))) {
      const bad = importsOf(f).filter((i) => !i.startsWith("./") && i !== "../ros/index.js");
      expect(bad, f).toEqual([]);
    }
  });

  test("the TF buffer imports nothing outside src/viz/tf except the ros layer (the listener alone)", () => {
    for (const f of files(path.join(SRC, "viz", "tf"))) {
      const bad = importsOf(f).filter((i) => i.startsWith("..") && !(f.endsWith("listener.ts") && i === "../../ros/index.js"));
      expect(bad, f).toEqual([]);
      expect(importsOf(f).filter((i) => i === "three"), f).toEqual([]);
    }
  });
});
