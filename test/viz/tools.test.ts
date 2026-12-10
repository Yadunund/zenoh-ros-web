// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The messages of the interaction tools (against what rclcpp encodes for the same values), the tool
// controller's handling of pointer events, and the projection of a pixel onto the ground plane.

import { Group, Scene } from "three";
import { describe, expect, test } from "vitest";
import {
  defaultPoseCovariance,
  goalPoseMessage,
  pointMessage,
  poseEstimateMessage,
  TOOL_TOPICS,
  ToolController,
  timeOf,
  Viewer,
  yawQuaternion,
  type ToolEvent,
  type ViewInput,
} from "../../src/viz/index.js";
import { decode, encode } from "./fixture-decode.js";

const STAMP = { sec: 1700000000, nanosec: 123456789 };

describe("tool messages", () => {
  test("2D Pose Estimate is the PoseWithCovarianceStamped rclcpp encodes for the same values", () => {
    const message = poseEstimateMessage("map", 1.5, -2.25, 0, 0.75, STAMP);
    const wire = decode<never>("tool_initialpose").message;
    expect(decode<never>("tool_initialpose").message).toEqual(wire);
    const ours = encode("geometry_msgs/msg/PoseWithCovarianceStamped", message);
    // Same message once decoded: the bytes only differ in alignment padding the C++ serializer leaves uninitialised.
    const back = decode<{ pose: { covariance: Float64Array } }>("tool_initialpose").message;
    expect(back.pose.covariance[0]).toBe(0.25);
    expect(back.pose.covariance[35]).toBeCloseTo((Math.PI / 12) ** 2, 15);
    expect(ours.length).toBe(364);
    expect(JSON.stringify(roundTrip("geometry_msgs/msg/PoseWithCovarianceStamped", message))).toBe(JSON.stringify(wire));
  });

  test("2D Goal Pose and Publish Point likewise", () => {
    expect(JSON.stringify(roundTrip("geometry_msgs/msg/PoseStamped", goalPoseMessage("map", 1.5, -2.25, 0, 0.75, STAMP)))).toBe(JSON.stringify(decode<never>("tool_goal_pose").message));
    expect(JSON.stringify(roundTrip("geometry_msgs/msg/PointStamped", pointMessage("map", 1.5, -2.25, 0, STAMP)))).toBe(JSON.stringify(decode<never>("tool_clicked_point").message));
  });

  test("the yaw is a rotation about z; the covariance is RViz's; a wall clock reading becomes ROS time", () => {
    const q = yawQuaternion(Math.PI);
    expect(q.x).toBe(0);
    expect(q.z).toBeCloseTo(1, 12);
    expect(q.w).toBeCloseTo(0, 12);
    const c = defaultPoseCovariance();
    expect(c).toHaveLength(36);
    expect(c.filter((v) => v !== 0)).toHaveLength(3);
    expect(timeOf(1700000000123)).toEqual({ sec: 1700000000, nanosec: 123000000 });
  });
});

function roundTrip(type: string, message: unknown): unknown {
  const bytes = encode(type, message);
  const backing = new ArrayBuffer(bytes.length + 16);
  new Uint8Array(backing, 4, bytes.length).set(bytes);
  return decodeBytes(type, new Uint8Array(backing, 4, bytes.length));
}

import { createCodecs, standardRegistry } from "../../src/cdr/index.js";
const codecs = createCodecs(standardRegistry(), "compiled");
function decodeBytes(type: string, bytes: Uint8Array): unknown {
  return codecs.decode(type, bytes);
}

interface Published {
  topic: string;
  type: string;
  qos: unknown;
  messages: unknown[];
  closed: boolean;
}

function fakeNode(): { node: never; publishers: Published[] } {
  const publishers: Published[] = [];
  const node = {
    createPublisher(topic: string, type: string, opts: { qos?: unknown }) {
      const p: Published = { topic, type, qos: opts?.qos, messages: [], closed: false };
      publishers.push(p);
      return { publish: (m: unknown) => p.messages.push(m), close: () => (p.closed = true) };
    },
  };
  return { node: node as never, publishers };
}

/** A canvas where one pixel is a decimetre: x to the right, y up the screen. */
function controller(extra: { project?: (x: number, y: number, z: number) => { x: number; y: number; z: number } | null } = {}): { c: ToolController; publishers: Published[]; events: ToolEvent[]; parent: Group; errors: unknown[]; renders: number[] } {
  const { node, publishers } = fakeNode();
  const events: ToolEvent[] = [];
  const errors: unknown[] = [];
  const renders: number[] = [];
  const parent = new Group();
  const c = new ToolController({
    node,
    fixedFrame: () => "map",
    project: extra.project ?? ((x, y, z) => ({ x: x / 10, y: -y / 10, z })),
    parent,
    requestRender: () => renders.push(1),
    onEvent: (e) => events.push(e),
    onError: (e) => errors.push(e),
    now: () => 1700000000123.456,
  });
  return { c, publishers, events, parent, errors, renders };
}

const down = (x: number, y: number, extra: Partial<ViewInput> = {}): ViewInput => ({ type: "pointerdown", x, y, button: 0, buttons: 1, shift: false, ctrl: false, ...extra }) as ViewInput;
const move = (x: number, y: number): ViewInput => ({ type: "pointermove", x, y, button: 0, buttons: 1, shift: false, ctrl: false });
const up = (x: number, y: number): ViewInput => ({ type: "pointerup", x, y, button: 0, buttons: 0, shift: false, ctrl: false });

describe("ToolController", () => {
  test("2D Goal Pose: press places the pose, the drag turns it, the release publishes a PoseStamped on /goal_pose", () => {
    const { c, publishers, events, parent } = controller();
    c.setTool({ type: "goal-pose" });
    // The publisher exists before the first click.
    expect(publishers).toHaveLength(1);
    expect([publishers[0]!.topic, publishers[0]!.type]).toEqual(["/goal_pose", "geometry_msgs/msg/PoseStamped"]);
    expect(c.input(down(30, -20))).toBe(true);
    expect(c.active).toBe(true);
    expect(parent.children[0]!.visible).toBe(true);
    expect(c.input(move(30, -60))).toBe(true);
    expect(c.input(up(30, -60))).toBe(true);
    // Pressed at (3, 2); released at (3, 6): facing +y, a quarter turn.
    expect(publishers[0]!.messages).toEqual([goalPoseMessage("map", 3, 2, 0, Math.PI / 2, timeOf(1700000000123.456))]);
    expect(events).toEqual([{ tool: "goal-pose", topic: "/goal_pose", frameId: "map", x: 3, y: 2, z: 0, yaw: Math.PI / 2, published: true }]);
    expect(c.active).toBe(false);
    expect(parent.children[0]!.visible).toBe(false);
    expect(c.published).toBe(1);
  });

  test("publish false: the pose and point tools report the click and publish nothing", () => {
    const { c, publishers, events } = controller();
    c.setTool({ type: "goal-pose", publish: false });
    expect(publishers).toHaveLength(0);
    c.input(down(30, -20));
    c.input(move(30, -60));
    c.input(up(30, -60));
    c.setTool({ type: "publish-point", publish: false });
    c.input(down(10, -10));
    c.input(up(20, -10));
    expect(publishers).toHaveLength(0);
    expect(c.published).toBe(0);
    expect(events).toEqual([
      { tool: "goal-pose", topic: "/goal_pose", frameId: "map", x: 3, y: 2, z: 0, yaw: Math.PI / 2, published: false },
      { tool: "publish-point", topic: "/clicked_point", frameId: "map", x: 2, y: 1, z: 0, yaw: 0, published: false },
    ]);
  });

  test("2D Pose Estimate publishes a PoseWithCovarianceStamped on /initialpose with the covariance; the topic and covariance can be set", () => {
    const { c, publishers } = controller();
    c.setTool({ type: "pose-estimate" });
    c.input(down(10, 0));
    c.input(up(20, 0));
    const m = publishers[0]!.messages[0] as ReturnType<typeof poseEstimateMessage>;
    expect(publishers[0]!.topic).toBe(TOOL_TOPICS["pose-estimate"]);
    expect(m.pose.pose.position).toEqual({ x: 1, y: -0, z: 0 });
    expect(m.pose.pose.orientation.z).toBeCloseTo(0, 12);
    expect(m.pose.covariance[0]).toBe(0.25);
    c.setTool({ type: "pose-estimate", topic: "/robot2/initialpose", covariance: new Array(36).fill(0.5) });
    expect(publishers).toHaveLength(2);
    expect(publishers[0]!.closed).toBe(true);
    c.input(down(0, 0));
    c.input(up(0, 10));
    expect(publishers[1]!.topic).toBe("/robot2/initialpose");
    expect((publishers[1]!.messages[0] as ReturnType<typeof poseEstimateMessage>).pose.covariance[5]).toBe(0.5);
  });

  test("Publish Point publishes a PointStamped on /clicked_point where the button is released", () => {
    const { c, publishers, events } = controller();
    c.setTool({ type: "publish-point", groundZ: 0.5 });
    c.input(down(10, -10));
    c.input(move(40, -30));
    c.input(up(40, -30));
    expect(publishers[0]!.topic).toBe("/clicked_point");
    expect(publishers[0]!.messages).toEqual([pointMessage("map", 4, 3, 0.5, timeOf(1700000000123.456))]);
    expect(events[0]!.tool).toBe("publish-point");
  });

  test("only the left button without shift starts a tool; wheel and other buttons pass to the camera", () => {
    const { c, publishers } = controller();
    c.setTool({ type: "goal-pose" });
    expect(c.input(down(0, 0, { button: 1 }))).toBe(false);
    expect(c.input(down(0, 0, { button: 2 }))).toBe(false);
    expect(c.input(down(0, 0, { shift: true }))).toBe(false);
    expect(c.input({ type: "wheel", x: 0, y: 0, deltaY: 5, shift: false, ctrl: false })).toBe(false);
    expect(c.input(move(0, 0))).toBe(false);
    expect(c.input(up(0, 0))).toBe(false);
    expect(publishers[0]!.messages).toHaveLength(0);
  });

  test("no tool consumes nothing; a ray that misses the plane starts nothing; changing the tool drops a press", () => {
    const { c, publishers } = controller({ project: () => null });
    expect(c.input(down(0, 0))).toBe(false);
    c.setTool({ type: "goal-pose" });
    expect(c.input(down(0, 0))).toBe(false);
    const other = controller();
    other.c.setTool({ type: "goal-pose" });
    other.c.input(down(10, 10));
    other.c.setTool(null);
    expect(other.c.active).toBe(false);
    expect(other.publishers[0]!.closed).toBe(true);
    expect(other.c.input(up(10, 10))).toBe(false);
    expect(publishers[0]!.messages).toHaveLength(0);
  });

  test("a click without a drag publishes yaw 0, as RViz does", () => {
    const { c, publishers } = controller();
    c.setTool({ type: "goal-pose" });
    c.input(down(10, 10));
    c.input(up(10, 10));
    expect((publishers[0]!.messages[0] as ReturnType<typeof goalPoseMessage>).pose.orientation).toEqual({ x: 0, y: 0, z: 0, w: 1 });
  });

  test("a tool without a node reports it", () => {
    const errors: unknown[] = [];
    const c = new ToolController({ node: null, fixedFrame: () => "map", project: () => null, parent: new Group(), requestRender: () => undefined, onError: (e) => errors.push(e) });
    c.setTool({ type: "goal-pose" });
    expect(String(errors[0])).toMatch(/needs a ROS node/);
  });
});

describe("projection onto the ground plane", () => {
  function viewer(view: Record<string, unknown>): Viewer {
    const renderer = { render() {}, setSize() {}, setPixelRatio() {}, dispose() {} };
    return new Viewer({ renderer, scene: new Scene(), width: 200, height: 100, view: view as never, scheduler: { request: () => 1, cancel() {} } });
  }

  test("top-down: the screen's up direction is at the yaw from x, the scale is pixels per metre", () => {
    const v = viewer({ mode: "topdown", scale: 50, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } });
    expect(v.project(100, 50)).toMatchObject({ x: expect.closeTo(0, 9), y: expect.closeTo(0, 9), z: 0 });
    // At a yaw of a quarter turn up the screen is +y: fifty pixels up is one metre along y, fifty to the right one along x.
    expect(v.project(100, 0)).toMatchObject({ x: expect.closeTo(0, 9), y: expect.closeTo(1, 9) });
    expect(v.project(150, 50)).toMatchObject({ x: expect.closeTo(1, 9), y: expect.closeTo(0, 9) });
    expect(v.project(100, 50, 0.7)!.z).toBeCloseTo(0.7, 12);
    v.dispose();
  });

  test("the view's target moves the projection", () => {
    const v = viewer({ mode: "topdown", scale: 50, yaw: Math.PI / 2, target: { x: 3, y: -2, z: 0 } });
    expect(v.project(100, 50)).toMatchObject({ x: expect.closeTo(3, 9), y: expect.closeTo(-2, 9) });
    v.dispose();
  });

  test("orbit: the centre of the canvas looks at the target, and a ray above the horizon misses the ground", () => {
    const v = viewer({ mode: "orbit", distance: 10, pitch: Math.PI / 4, yaw: 0, target: { x: 0, y: 0, z: 0 } });
    expect(v.project(100, 50)).toMatchObject({ x: expect.closeTo(0, 6), y: expect.closeTo(0, 6) });
    expect(v.project(100, -400)).toBeNull();
    v.dispose();
  });

  test("the viewer routes the left button to the tool and everything else to the camera", () => {
    const v = viewer({ mode: "topdown", scale: 50, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } });
    const before = JSON.stringify(v.getView());
    v.setTool({ type: "goal-pose" });
    v.input(down(100, 50));
    v.input(move(150, 90));
    v.input(up(150, 90));
    // The drag did not pan or rotate the view.
    expect(JSON.stringify(v.getView())).toBe(before);
    v.setTool(null);
    v.input(down(100, 50));
    v.input(move(150, 90));
    expect(JSON.stringify(v.getView())).not.toBe(before);
    v.dispose();
  });
});

describe("tool stamps", () => {
  interface Subscribed {
    topic: string;
    type: string;
    qos: unknown;
    deliver(sec: number, nanosec: number): void;
    closed: boolean;
  }

  function rig(): { c: ToolController; pub: { messages: { header: { stamp: unknown } }[] }; subs: Subscribed[] } {
    const pub = { messages: [] as { header: { stamp: unknown } }[] };
    const subs: Subscribed[] = [];
    const node = {
      createPublisher: () => ({ publish: (m: { header: { stamp: unknown } }) => pub.messages.push(m), close: () => undefined }),
      createSubscription(topic: string, type: string, handler: (m: { clock: { sec: number; nanosec: number } }) => void, opts: { qos?: unknown }) {
        const s: Subscribed = { topic, type, qos: opts?.qos, closed: false, deliver: (sec, nanosec) => handler({ clock: { sec, nanosec } }) };
        subs.push(s);
        return { close: () => (s.closed = true) };
      },
    };
    const c = new ToolController({ node: node as never, fixedFrame: () => "map", project: (x, y, z) => ({ x, y, z }), parent: new Group(), requestRender: () => undefined, now: () => 1700000000123.456 });
    return { c, pub, subs };
  }

  const click = (c: ToolController): void => {
    c.input(down(1, 1));
    c.input(up(1, 1));
  };

  test("wall is the default and stamps the browser's clock", () => {
    const { c, pub, subs } = rig();
    c.setTool({ type: "goal-pose" });
    click(c);
    expect(pub.messages[0]!.header.stamp).toEqual(timeOf(1700000000123.456));
    expect(subs).toHaveLength(0);
  });

  test("zero stamps the zero time", () => {
    const { c, pub } = rig();
    c.setTool({ type: "pose-estimate", stamp: "zero" });
    click(c);
    expect(pub.messages[0]!.header.stamp).toEqual({ sec: 0, nanosec: 0 });
  });

  test("clock stamps the latest message of /clock, and zero before the first one", () => {
    const { c, pub, subs } = rig();
    c.setTool({ type: "publish-point", stamp: "clock" });
    expect(subs).toHaveLength(1);
    expect([subs[0]!.topic, subs[0]!.type]).toEqual(["/clock", "rosgraph_msgs/msg/Clock"]);
    click(c);
    expect(pub.messages[0]!.header.stamp).toEqual({ sec: 0, nanosec: 0 });
    subs[0]!.deliver(12, 500);
    subs[0]!.deliver(13, 250);
    click(c);
    expect(pub.messages[1]!.header.stamp).toEqual({ sec: 13, nanosec: 250 });
  });

  test("clockTopic chooses the topic; changing the tool closes the clock subscription and forgets the time", () => {
    const { c, pub, subs } = rig();
    c.setTool({ type: "goal-pose", stamp: "clock", clockTopic: "/sim/clock" });
    expect(subs[0]!.topic).toBe("/sim/clock");
    subs[0]!.deliver(5, 0);
    c.setTool({ type: "goal-pose", stamp: "clock" });
    expect(subs[0]!.closed).toBe(true);
    expect(subs).toHaveLength(2);
    click(c);
    expect(pub.messages[0]!.header.stamp).toEqual({ sec: 0, nanosec: 0 });
    c.dispose();
    expect(subs[1]!.closed).toBe(true);
  });
});
