// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { keyExprIntersects } from "../../src/zenoh/keyexpr.js";

test.each([
  ["a/b", "a/b", true],
  ["a/b", "a/c", false],
  ["a/*", "a/b", true],
  ["a/*", "a/b/c", false],
  ["a/**", "a/b/c", true],
  ["a/**", "a", true],
  ["a/**", "b/c", false],
  ["**", "a/b", true],
  ["a/**/c", "a/b/b/c", true],
  ["a/**/c", "a/b/d", false],
  ["a/b$*", "a/bcd", true],
  ["a/b$*", "a/cd", false],
  ["a/b$*", "a/$*d", true],
  ["a/b$*", "a/c$*", false],
  ["a/*/c", "a/**", true],
  ["a/**", "**/c", true],
  ["a/*/c", "a/b/**/d", false],
  // Wildcards never match a verbatim chunk.
  ["a/**", "a/@adv/x", false],
  ["a/*", "a/@adv", false],
  ["a/@adv/**", "a/@adv/pub/z/1/_", true],
  ["a/@adv/pub/z/1/_", "a/@adv/**", true],
  ["a/@adv/pub/z/1/_", "a/@adv/sub/**", false],
  ["a/@adv/**", "a/@adv/**", true],
  ["@ros2_lv/0/**", "@ros2_lv/0/z/0/0/NN/%/%/n", true],
])("keyExprIntersects(%s, %s) is %s in both orders", (a, b, expected) => {
  expect(keyExprIntersects(a, b)).toBe(expected);
  expect(keyExprIntersects(b, a)).toBe(expected);
});
