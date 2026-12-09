// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { afterEach, expect, test, vi } from "vitest";
import { MsgParseError, Registry, createCodecs, parseAction, parseMsg, parseSrv, standardRegistry } from "../../src/cdr/index.js";

afterEach(() => vi.unstubAllGlobals());

test("fields, constants, defaults, comments and array shapes", () => {
  const def = parseMsg(
    [
      "# comment",
      "uint8 ARROW = 3  # trailing",
      'string GREETING="a # b"',
      "float64 w 1.0",
      "string<=5 name",
      "int32[3] fixed",
      "Header[<=4] items",
      "std_msgs/Header header",
      "bool flag true",
      "int64 big 9007199254740993",
    ].join("\n"),
    "pkg/msg/Thing",
  );
  expect(def.constants.map((c) => [c.name, c.value])).toEqual([["ARROW", 3], ["GREETING", "a # b"]]);
  const f = Object.fromEntries(def.fields.map((x) => [x.name, x]));
  expect(f["w"]?.default).toBe(1);
  expect(f["name"]?.stringBound).toBe(5);
  expect(f["fixed"]?.array).toEqual({ kind: "fixed", size: 3 });
  expect(f["items"]).toMatchObject({ type: "pkg/msg/Header", array: { kind: "bounded", size: 4 } });
  expect(f["header"]?.type).toBe("std_msgs/msg/Header");
  expect(f["flag"]?.default).toBe(true);
  expect(f["big"]?.default).toBe(9007199254740993n);
});

test("services and actions split on ---", () => {
  const srv = parseSrv("int64 a\n---\nint64 sum", "p/srv/S");
  expect(srv.request.name).toBe("p/srv/S_Request");
  expect(srv.response.fields[0]?.name).toBe("sum");
  const act = parseAction("int32 order\n---\nint32[] seq\n---\nint32[] partial", "p/action/A");
  expect([act.goal.name, act.result.name, act.feedback.name]).toEqual(["p/action/A_Goal", "p/action/A_Result", "p/action/A_Feedback"]);
  expect(() => parseSrv("int64 a", "p/srv/S")).toThrow(MsgParseError);
  expect(() => parseMsg("int32", "p/msg/M")).toThrow(MsgParseError);
  expect(() => parseMsg("int32 9bad", "p/msg/M")).toThrow(MsgParseError);
});

test("registry composes the rmw wrapper types of services and actions", () => {
  const r = standardRegistry();
  expect(r.service("example_interfaces/srv/AddTwoInts")).toEqual({
    request: "example_interfaces/srv/AddTwoInts_Request",
    response: "example_interfaces/srv/AddTwoInts_Response",
    event: "example_interfaces/srv/AddTwoInts_Event",
  });
  const a = r.action("example_interfaces/action/Fibonacci");
  expect(r.message(a.feedbackMessage).fields.map((f) => f.name)).toEqual(["goal_id", "feedback"]);
  expect(r.message(`${a.sendGoal}_Request`).fields.map((f) => f.name)).toEqual(["goal_id", "goal"]);
  expect(r.message(`${a.sendGoal}_Response`).fields.map((f) => f.name)).toEqual(["accepted", "stamp"]);
  expect(r.message(`${a.getResult}_Response`).fields.map((f) => f.name)).toEqual(["status", "result"]);
  expect(r.kind(a.sendGoal)).toBe("srv");
  const custom = new Registry();
  custom.addService("x/srv/Empty", "---\n");
  expect(custom.message("x/srv/Empty_Request").fields[0]?.name).toBe("structure_needs_at_least_one_member");
});

test("without string evaluation, auto mode interprets and gives the same bytes", () => {
  const r = standardRegistry();
  const compiled = createCodecs(r, "auto");
  expect(compiled.mode).toBe("compiled");
  const value = { header: { stamp: { sec: 1, nanosec: 2 }, frame_id: "f" }, name: ["a"], position: [1.5], velocity: [], effort: [] };
  const want = compiled.encode("sensor_msgs/msg/JointState", value);
  vi.stubGlobal("Function", function blocked() {
    throw new EvalError("Refused to evaluate a string as JavaScript");
  });
  const fallback = createCodecs(r, "auto");
  expect(fallback.mode).toBe("interpreted");
  expect(Array.from(fallback.encode("sensor_msgs/msg/JointState", value))).toEqual(Array.from(want));
  expect(() => createCodecs(r, "compiled").encode("sensor_msgs/msg/JointState", value)).toThrow(EvalError);
});
