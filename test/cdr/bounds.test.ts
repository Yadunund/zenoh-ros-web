// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { CdrError, Registry, createCodecs, type CodecMode } from "../../src/cdr/index.js";

const registry = new Registry();
registry.addMessage("t/msg/Bounded", "string<=4 name\nint32[<=3] xs\nstring<=2[<=2] tags\nwstring<=3 wide");
registry.addMessage("t/msg/Free", "string name\nint32[] xs\nstring[] tags\nwstring wide");

describe.each<CodecMode>(["compiled", "interpreted"])("bounded lengths (%s)", (mode) => {
  const codecs = createCodecs(registry, mode);
  const ok = { name: "abcd", xs: [1, 2, 3], tags: ["ab", "c"], wide: "xyz" };

  test("values within their bounds round trip", () => {
    const decoded = codecs.decode<typeof ok>("t/msg/Bounded", codecs.encode("t/msg/Bounded", ok));
    expect(decoded.name).toBe("abcd");
    expect(Array.from(decoded.xs)).toEqual([1, 2, 3]);
    expect(decoded.tags).toEqual(["ab", "c"]);
    expect(decoded.wide).toBe("xyz");
  });

  test("the bound counts UTF-8 bytes for strings", () => {
    expect(() => codecs.encode("t/msg/Bounded", { ...ok, name: "ééé" })).toThrow(/field name: string of 6 exceeds its bound of 4/);
    expect(() => codecs.encode("t/msg/Bounded", { ...ok, name: "éé" })).not.toThrow();
  });

  test.each([
    ["a string", { ...ok, name: "abcde" }, /field name: string of 5 exceeds its bound of 4/],
    ["a sequence", { ...ok, xs: [1, 2, 3, 4] }, /field xs: sequence of 4 exceeds its bound of 3/],
    ["a sequence of strings", { ...ok, tags: ["a", "b", "c"] }, /field tags: sequence of 3 exceeds its bound of 2/],
    ["a string element", { ...ok, tags: ["abc"] }, /field tags: string of 3 exceeds its bound of 2/],
    ["a wide string", { ...ok, wide: "wxyz" }, /field wide: string of 4 exceeds its bound of 3/],
  ])("encoding rejects %s over its bound", (_what, value, message) => {
    expect(() => codecs.encode("t/msg/Bounded", value)).toThrow(CdrError);
    expect(() => codecs.encode("t/msg/Bounded", value)).toThrow(message);
  });

  test.each([
    ["a string", { name: "abcde", xs: [], tags: [], wide: "" }, /t\/msg\/Bounded: field name: string of 5 exceeds its bound of 4/],
    ["a sequence", { name: "", xs: [1, 2, 3, 4], tags: [], wide: "" }, /field xs: sequence of 4 exceeds its bound of 3/],
    ["a string element", { name: "", xs: [], tags: ["abc"], wide: "" }, /field tags: string of 3 exceeds its bound of 2/],
    ["a wide string", { name: "", xs: [], tags: [], wide: "wxyz" }, /field wide: string of 4 exceeds its bound of 3/],
  ])("decoding rejects %s over its bound", (_what, value, message) => {
    // The same fields without bounds produce the wire bytes of a malformed bounded message.
    const wire = codecs.encode("t/msg/Free", value);
    expect(() => codecs.decode("t/msg/Bounded", wire)).toThrow(CdrError);
    expect(() => codecs.decode("t/msg/Bounded", wire)).toThrow(message);
  });
});
