// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { VERSION } from "../src/index.js";

test("the package root exports its version", () => {
  expect(VERSION).toBe("0.1.0");
});
