// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { sha256, sha256Hex } from "../../src/cdr/sha256.js";
import { STANDARD_DEFINITIONS, standardRegistry } from "../../src/cdr/index.js";
import { hashTypeDescription, typeDescription, typeHash } from "../../src/cdr/type-hash.js";

describe("sha256", () => {
  test("known vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    expect(sha256Hex("a".repeat(1_000_000))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });

  test("matches node:crypto for every length around the block boundaries", () => {
    for (let n = 0; n < 200; n++) {
      const data = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
      expect(Buffer.from(sha256(data)).toString("hex")).toBe(createHash("sha256").update(data).digest("hex"));
    }
  });
});

const expected = JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/cdr/type-hashes.json", import.meta.url)), "utf8")) as Record<string, string>;
const registry = standardRegistry();

describe("RIHS01 type hashes", () => {
  test("every bundled interface hash equals the hash ROS recorded", () => {
    const bad: string[] = [];
    let checked = 0;
    for (const name of registry.names()) {
      const want = expected[name];
      if (want === undefined) {
        bad.push(`${name}: no recorded hash`);
        continue;
      }
      checked++;
      const got = typeHash(registry, name);
      if (got !== want) bad.push(`${name}: ${got} != ${want}`);
    }
    expect(bad).toEqual([]);
    expect(checked).toBe(registry.names().length);
  });

  test("every hash ROS recorded belongs to a bundled interface", () => {
    for (const name of Object.keys(expected)) expect(registry.has(name), name).toBe(true);
  });

  test("hash of a message with defaults ignores them", () => {
    const d = typeDescription(registry, "geometry_msgs/msg/Quaternion");
    expect(d.type_description.fields[3]?.default_value).toBe("1.0");
    expect(hashTypeDescription(d)).toBe("RIHS01_8a765f66778c8ff7c8ab94afcc590a2ed5325a1d9a076ffff38fbce36f458684");
  });
});

// The type descriptions in the ROS installation, when the environment has one.
const prefix = process.env["CONDA_PREFIX"];
const shareDirs = prefix ? ["msg", "srv", "action"].flatMap((k) => (existsSync(path.join(prefix, "share")) ? readdirSync(path.join(prefix, "share")).map((p) => path.join(prefix, "share", p, k)) : [])) : [];
const jsonFiles = shareDirs.filter((d) => existsSync(d)).flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => path.join(d, f)));

describe.skipIf(jsonFiles.length === 0)("type descriptions against the ROS installation", () => {
  test("bundled descriptions and hashes equal share/<pkg>/{msg,srv,action}/<Type>.json", () => {
    const bad: string[] = [];
    let compared = 0;
    for (const file of jsonFiles) {
      const kind = path.basename(path.dirname(file));
      const pkg = path.basename(path.dirname(path.dirname(file)));
      const name = `${pkg}/${kind}/${path.basename(file, ".json")}`;
      if (!registry.has(name)) continue;
      compared++;
      const json = JSON.parse(readFileSync(file, "utf8")) as {
        type_description_msg: ReturnType<typeof typeDescription>;
        type_hashes: { type_name: string; hash_string: string }[];
      };
      const mine = typeDescription(registry, name);
      if (JSON.stringify(mine) !== JSON.stringify(json.type_description_msg)) bad.push(`${name}: description differs`);
      const rosHash = json.type_hashes[0]?.hash_string;
      if (typeHash(registry, name) !== rosHash) bad.push(`${name}: hash differs`);
    }
    expect(bad).toEqual([]);
    expect(compared).toBe(Object.keys(STANDARD_DEFINITIONS).length);
  });
});
