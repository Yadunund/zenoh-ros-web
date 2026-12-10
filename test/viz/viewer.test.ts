// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BufferAttribute, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Scene, type Camera, type Object3D } from "three";
import { describe, expect, test } from "vitest";
import { createNode, QoS } from "../../src/ros/index.js";
import {
  AxesDisplay,
  createDefaultRegistry,
  DisplayHost,
  DisplayRegistry,
  GridDisplay,
  ObjectDisplay,
  setAttribute,
  TfBuffer,
  TfListener,
  TopicDisplay,
  Viewer,
  type Converter,
  type DisplayContext,
  type FrameScheduler,
  type RendererLike,
} from "../../src/viz/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";

class FakeScheduler implements FrameScheduler {
  private next = 1;
  readonly pending = new Map<number, (t: number) => void>();
  request(cb: (t: number) => void): number {
    const h = this.next++;
    this.pending.set(h, cb);
    return h;
  }
  cancel(h: number): void {
    this.pending.delete(h);
  }
  /** Runs the callbacks scheduled so far, as one animation frame. */
  frame(t = 16): void {
    const run = [...this.pending.values()];
    this.pending.clear();
    for (const cb of run) cb(t);
  }
}

class FakeRenderer implements RendererLike {
  renders = 0;
  disposed = false;
  size: [number, number] = [0, 0];
  ratio = 1;
  lastCamera: Camera | null = null;
  render(_scene: Scene, camera: Camera): void {
    this.renders++;
    this.lastCamera = camera;
  }
  setSize(w: number, h: number): void {
    this.size = [w, h];
  }
  setPixelRatio(r: number): void {
    this.ratio = r;
  }
  dispose(): void {
    this.disposed = true;
  }
}

function setup(opts: { scene?: Scene } = {}) {
  const scheduler = new FakeScheduler();
  const renderer = new FakeRenderer();
  const errors: unknown[] = [];
  const viewer = new Viewer({ renderer, scheduler, width: 800, height: 600, fixedFrame: "map", onError: (e) => errors.push(e), ...opts });
  return { scheduler, renderer, viewer, errors };
}

const ID = { x: 0, y: 0, z: 0, w: 1 };

describe("GPU statistics", () => {
  test("stats report the renderer's resource counts when it keeps them, and null when it does not", async () => {
    const { viewer } = setup();
    expect((await viewer.getStats()).gpu).toBeNull();
    const scheduler = new FakeScheduler();
    const renderer = Object.assign(new FakeRenderer(), { info: { memory: { geometries: 3, textures: 2 }, programs: [{}, {}] } });
    const counted = new Viewer({ renderer, scheduler, width: 8, height: 8 });
    expect((await counted.getStats()).gpu).toEqual({ geometries: 3, textures: 2, programs: 2 });
    expect((await counted.getStats()).contextLosses).toBe(0);
  });
});

describe("on-demand rendering", () => {
  test("draws one frame for any number of requests, and none while nothing is dirty", () => {
    const { scheduler, renderer, viewer } = setup();
    expect(scheduler.pending.size).toBe(1);
    scheduler.frame();
    expect(renderer.renders).toBe(1);
    expect(scheduler.pending.size).toBe(0);
    scheduler.frame();
    scheduler.frame();
    expect(renderer.renders).toBe(1);
    for (let i = 0; i < 100; i++) viewer.requestRender();
    expect(scheduler.pending.size).toBe(1);
    scheduler.frame();
    expect(renderer.renders).toBe(2);
    expect(scheduler.pending.size).toBe(0);
  });

  test("camera input marks the scene dirty; a click without movement does not", () => {
    const { scheduler, renderer, viewer } = setup();
    scheduler.frame();
    viewer.input({ type: "pointerdown", x: 10, y: 10, button: 0, buttons: 1, shift: false, ctrl: false });
    viewer.input({ type: "pointermove", x: 10, y: 10, button: 0, buttons: 1, shift: false, ctrl: false });
    expect(scheduler.pending.size).toBe(0);
    viewer.input({ type: "pointermove", x: 30, y: 12, button: 0, buttons: 1, shift: false, ctrl: false });
    expect(scheduler.pending.size).toBe(1);
    scheduler.frame();
    expect(renderer.renders).toBe(2);
    viewer.input({ type: "wheel", x: 0, y: 0, deltaY: 100, shift: false, ctrl: false });
    expect(scheduler.pending.size).toBe(1);
  });

  test("a display's change draws, and a display that adds nothing leaves the viewer idle", () => {
    const { scheduler, renderer, viewer } = setup();
    scheduler.frame();
    const handle = viewer.addDisplay("grid", { cells: 4 });
    expect(scheduler.pending.size).toBe(1);
    scheduler.frame();
    expect(renderer.renders).toBe(2);
    handle.setOptions({ cells: 6 });
    expect(scheduler.pending.size).toBe(1);
    scheduler.frame();
    scheduler.frame();
    expect(renderer.renders).toBe(3);
  });

  test("TF updates draw only while a display has content in another frame", () => {
    const { scheduler, renderer, viewer } = setup();
    scheduler.frame();
    viewer.tf.setTransform("map", "base", 1, { x: 1, y: 0, z: 0 }, ID);
    expect(scheduler.pending.size).toBe(0);
    const handle = viewer.addDisplay("axes", { frame: "base" });
    scheduler.frame();
    const before = renderer.renders;
    viewer.tf.setTransform("map", "base", 2, { x: 2, y: 0, z: 0 }, ID);
    expect(scheduler.pending.size).toBe(1);
    scheduler.frame();
    expect(renderer.renders).toBe(before + 1);
    handle.remove();
    scheduler.frame();
    viewer.tf.setTransform("map", "base", 3, { x: 3, y: 0, z: 0 }, ID);
    expect(scheduler.pending.size).toBe(0);
  });

  test("resize sets the renderer's size and ratio and keeps the aspect of the camera", () => {
    const { renderer, viewer } = setup();
    viewer.resize(1000, 500, 2);
    expect(renderer.size).toEqual([1000, 500]);
    expect(renderer.ratio).toBe(2);
    expect((viewer.camera as PerspectiveCamera).aspect).toBeCloseTo(2, 9);
  });

  test("renderNow draws at once and clears the pending request", async () => {
    const { scheduler, renderer, viewer } = setup();
    await viewer.renderNow();
    expect(renderer.renders).toBe(1);
    scheduler.frame();
    expect(renderer.renders).toBe(1);
  });

  test("onRender reports each drawn frame", () => {
    const scheduler = new FakeScheduler();
    let drawn = 0;
    new Viewer({ renderer: new FakeRenderer(), scheduler, onRender: () => drawn++ });
    scheduler.frame();
    scheduler.frame();
    expect(drawn).toBe(1);
  });
});

describe("ownership and disposal", () => {
  test("the viewer adds one group to a scene it is given and removes it, with the displays' objects, on dispose", () => {
    const scene = new Scene();
    const mine = new Group();
    scene.add(mine);
    const { viewer, scheduler, renderer } = setup({ scene });
    expect(scene.children).toHaveLength(2);
    viewer.addDisplay("grid");
    viewer.addDisplay("axes");
    const group = viewer.host.parent;
    expect(group.children).toHaveLength(2);
    viewer.dispose();
    expect(scene.children).toEqual([mine]);
    expect(group.children).toHaveLength(0);
    expect(scheduler.pending.size).toBe(0);
    expect(renderer.disposed).toBe(false);
    viewer.requestRender();
    expect(scheduler.pending.size).toBe(0);
  });

  test("a renderer the caller gives is left to the caller", () => {
    const { viewer, renderer } = setup();
    viewer.dispose();
    expect(renderer.disposed).toBe(false);
  });

  test("disposing frees the geometry and material of each display, and twice is harmless", () => {
    const { viewer } = setup();
    const grid = new GridDisplay();
    const events: string[] = [];
    const obj = (grid as unknown as { object: Mesh }).object;
    obj.geometry.addEventListener("dispose", () => events.push("geometry"));
    (obj.material as MeshBasicMaterial).addEventListener("dispose", () => events.push("material"));
    viewer.add(grid);
    viewer.dispose();
    viewer.dispose();
    expect(events.sort()).toEqual(["geometry", "material"]);
  });

  test("a camera the caller passes is the one that draws, and controls false leaves it alone", () => {
    const camera = new PerspectiveCamera(30, 1, 0.1, 10);
    camera.position.set(1, 2, 3);
    const { viewer, renderer, scheduler } = setup();
    void viewer;
    const own = new Viewer({ renderer, scheduler, camera, controls: false });
    expect(own.camera).toBe(camera);
    expect(camera.position.toArray()).toEqual([1, 2, 3]);
    own.input({ type: "wheel", x: 0, y: 0, deltaY: 100, shift: false, ctrl: false });
    expect(camera.position.toArray()).toEqual([1, 2, 3]);
    expect(() => own.getView()).toThrow();
    const driven = new Viewer({ renderer, scheduler, camera });
    expect(driven.camera).toBe(camera);
    expect(camera.position.length()).toBeCloseTo(10, 6);
  });
});

describe("placement through TF", () => {
  test("a display with a frame follows the transform to the fixed frame, and hides until one exists", () => {
    const { viewer, scheduler } = setup();
    const handle = viewer.addDisplay("axes", { frame: "base" });
    scheduler.frame();
    const object = viewer.host.parent.children[0] as Object3D;
    expect(object.visible).toBe(false);
    viewer.tf.setTransform("map", "base", 5, { x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 });
    scheduler.frame();
    expect(object.visible).toBe(true);
    expect(object.position.toArray()).toEqual([1, 2, 3]);
    expect(object.quaternion.z).toBeCloseTo(Math.SQRT1_2, 9);
    viewer.tf.setTransform("map", "base", 6, { x: 4, y: 2, z: 3 }, ID);
    scheduler.frame();
    expect(object.position.x).toBeCloseTo(4, 9);
    handle.setFrame("map");
    scheduler.frame();
    expect(object.position.toArray()).toEqual([0, 0, 0]);
  });

  test("changing the fixed frame re-places displays", () => {
    const { viewer, scheduler } = setup();
    viewer.tf.setTransform("map", "odom", 0, { x: 10, y: 0, z: 0 }, ID, true);
    viewer.addDisplay("axes", { frame: "odom" });
    scheduler.frame();
    const object = viewer.host.parent.children[0] as Object3D;
    expect(object.position.x).toBe(10);
    viewer.setFixedFrame("odom");
    scheduler.frame();
    expect(object.position.x).toBe(0);
    expect(viewer.fixedFrame).toBe("odom");
  });

  test("a lookup answers through the viewer", async () => {
    const { viewer } = setup();
    viewer.tf.setTransform("map", "odom", 0, { x: 1, y: 0, z: 0 }, ID, true);
    expect((await viewer.lookupTransform("map", "odom")).translation.x).toBe(1);
    await expect(viewer.lookupTransform("map", "nope")).rejects.toThrow();
  });
});

describe("display registry and the Display lifecycle", () => {
  test("built-in displays are registered; unknown types fail with the known ones", () => {
    const registry = createDefaultRegistry();
    expect(registry.types().sort()).toEqual([
      "accel",
      "axes",
      "camera",
      "compressed-image",
      "effort",
      "fluid-pressure",
      "grid",
      "grid-cells",
      "illuminance",
      "image",
      "imu",
      "interactive-markers",
      "laser-scan",
      "map",
      "marker",
      "marker-array",
      "odometry",
      "particle-cloud",
      "path",
      "point-cloud",
      "point-stamped",
      "polygon",
      "pose",
      "pose-array",
      "pose-covariance",
      "range",
      "relative-humidity",
      "robot-model",
      "temperature",
      "text-log",
      "tf",
      "twist",
      "wrench",
    ]);
    expect(() => registry.create("nope")).toThrow(/grid/);
  });

  test("a user's display is registered without forking and runs through attach, update, setFrame, setTopic and dispose", () => {
    const calls: string[] = [];
    class Mine extends ObjectDisplay {
      constructor(readonly options: Record<string, unknown>) {
        super("mine");
        this.setObject(new Group());
      }
      protected override onAttach(context: DisplayContext): void {
        calls.push(`attach ${context.fixedFrame}`);
      }
      override update(f: Parameters<ObjectDisplay["update"]>[0]): void {
        calls.push("update");
        super.update(f);
      }
      override setTopic(topic: string | null): void {
        calls.push(`topic ${topic}`);
        super.setTopic(topic);
      }
      override setFrame(frame: string | null): void {
        calls.push(`frame ${frame}`);
        super.setFrame(frame);
      }
      protected override onDispose(): void {
        calls.push("dispose");
      }
    }
    const registry = createDefaultRegistry().registerDisplay("mine", (o) => new Mine(o));
    const scheduler = new FakeScheduler();
    const viewer = new Viewer({ renderer: new FakeRenderer(), scheduler, registry, fixedFrame: "world" });
    const handle = viewer.addDisplay("mine", { a: 1 });
    scheduler.frame();
    handle.setTopic("/x");
    handle.setFrame("base");
    handle.remove();
    handle.remove();
    expect(calls).toEqual(["attach world", "update", "topic /x", "frame base", "dispose"]);
    expect(viewer.host.parent.children).toHaveLength(0);
  });

  test("an error in a display is reported, not thrown through the render loop", () => {
    const registry = new DisplayRegistry().registerDisplay("bad", () => ({
      type: "bad",
      topic: null,
      frame: null,
      attach: () => undefined,
      update: () => {
        throw new Error("boom");
      },
      dispose: () => undefined,
    }));
    const scheduler = new FakeScheduler();
    const errors: unknown[] = [];
    const viewer = new Viewer({ renderer: new FakeRenderer(), scheduler, registry, onError: (e) => errors.push(e) });
    viewer.addDisplay("bad");
    scheduler.frame();
    expect((errors[0] as Error).message).toBe("boom");
  });

  test("a display can be hosted on a scene without a viewer", () => {
    const scene = new Scene();
    let requests = 0;
    const host = new DisplayHost({ parent: scene, fixedFrame: "map", requestRender: () => requests++ });
    host.add(new AxesDisplay({ frame: "base" }));
    host.tf.setTransform("map", "base", 1, { x: 0, y: 7, z: 0 }, ID);
    expect(requests).toBeGreaterThan(1);
    host.update(0);
    expect(scene.children[0]?.position.y).toBe(7);
    host.dispose();
    expect(scene.children).toHaveLength(0);
  });
});

interface PoseStamped {
  header: { stamp: { sec: number; nanosec: number }; frame_id: string };
  pose: { position: { x: number; y: number; z: number } };
}

const poseConverter: Converter<PoseStamped, Mesh, { size?: number }> = {
  messageType: "geometry_msgs/msg/PoseStamped",
  create: (options) => new Mesh(new PlaneGeometry(options.size ?? 1, 1), new MeshBasicMaterial()),
  update(mesh, msg) {
    mesh.userData["x"] = msg.pose.position.x;
  },
  setOptions(mesh, options) {
    mesh.scale.setScalar(options.size ?? 1);
  },
};

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("converters and topic displays", () => {
  test("a registered converter becomes a display that subscribes, converts in place at the next frame, places by the message's frame, and unsubscribes on dispose", async () => {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "pub" });
    const poses = pub.createPublisher("/pose", "geometry_msgs/msg/PoseStamped");
    const other = pub.createPublisher("/pose2", "geometry_msgs/msg/PoseStamped");
    const registry = createDefaultRegistry().registerConverter("pose", poseConverter);
    const scheduler = new FakeScheduler();
    const viewer = new Viewer({ renderer: new FakeRenderer(), scheduler, registry, node: createNode(router.connect(), { name: "viewer" }), listenTf: false, fixedFrame: "map" });
    viewer.tf.setTransform("map", "laser", 0, { x: 0, y: 3, z: 0 }, ID, true);
    const handle = viewer.addDisplay("pose", { topic: "/pose", size: 2 });
    scheduler.frame();
    const mesh = viewer.host.parent.children[0] as Mesh;
    expect(mesh.visible).toBe(true);
    poses.publish({ header: { frame_id: "laser" }, pose: { position: { x: 5 } } });
    await tick();
    // The message waits for the frame it asked for.
    expect(scheduler.pending.size).toBe(1);
    scheduler.frame();
    expect(mesh.userData["x"]).toBe(5);
    expect(mesh.position.y).toBe(3);
    // Converting it at the frame asks for no further frame.
    expect(scheduler.pending.size).toBe(0);
    handle.setOptions({ size: 4 });
    expect(mesh.scale.x).toBe(4);
    handle.setTopic("/pose2");
    poses.publish({ header: { frame_id: "laser" }, pose: { position: { x: 6 } } });
    other.publish({ header: { frame_id: "map" }, pose: { position: { x: 7 } } });
    await tick();
    scheduler.frame();
    expect(mesh.userData["x"]).toBe(7);
    expect(mesh.position.y).toBe(0);
    handle.remove();
    other.publish({ header: { frame_id: "map" }, pose: { position: { x: 8 } } });
    await tick();
    expect(mesh.userData["x"]).toBe(7);
    expect(viewer.host.parent.children).toHaveLength(0);
  });

  test("a topic display without a node reports it, and feed applies a message by hand", () => {
    const errors: unknown[] = [];
    const host = new DisplayHost({ onError: (e) => errors.push(e) });
    const display = new TopicDisplay("pose", poseConverter as unknown as Converter, { topic: "/pose" });
    host.add(display);
    expect(String((errors[0] as Error).message)).toContain("no ROS node");
    display.feed({ header: { frame_id: "map", stamp: { sec: 1, nanosec: 0 } }, pose: { position: { x: 9 } } });
    expect((host.parent.children[0] as Mesh).userData["x"]).toBe(9);
    expect(display.messages).toBe(1);
    expect(display.frame).toBe("map");
  });
});

describe("TfListener", () => {
  const msg = (parent: string, child: string, sec: number, x: number) => ({
    transforms: [{ header: { stamp: { sec, nanosec: 0 }, frame_id: parent }, child_frame_id: child, transform: { translation: { x, y: 0, z: 0 }, rotation: ID } }],
  });

  test("/tf feeds dynamic edges and /tf_static reaches a listener that starts late", async () => {
    const router = new MemoryRouter();
    const robot = createNode(router.connect(), { name: "robot" });
    const tfPub = robot.createPublisher("/tf", "tf2_msgs/msg/TFMessage");
    const staticPub = robot.createPublisher("/tf_static", "tf2_msgs/msg/TFMessage", { qos: QoS.staticTransforms });
    staticPub.publish(msg("base", "laser", 0, 0.5));
    const buffer = new TfBuffer();
    const listener = new TfListener(createNode(router.connect(), { name: "viewer" }), buffer);
    await tick();
    expect(buffer.isStatic("laser")).toBe(true);
    tfPub.publish(msg("map", "base", 10, 1));
    tfPub.publish(msg("map", "base", 11, 2));
    await tick();
    expect(buffer.lookup("map", "laser").translation.x).toBeCloseTo(2.5, 9);
    listener.close();
    tfPub.publish(msg("map", "base", 12, 3));
    await tick();
    expect(buffer.history("base")?.newest).toBe(11);
  });
});

describe("GPU buffer reuse", () => {
  test("an attribute of unchanged size keeps its buffer and takes the new array; a new size makes a new one", () => {
    const geometry = new PlaneGeometry();
    const a = new Float32Array(12);
    expect(setAttribute(geometry, "p", a, 3)).toBe(false);
    const attr = geometry.getAttribute("p") as BufferAttribute;
    const version = attr.version;
    const b = new Float32Array(12).fill(1);
    expect(setAttribute(geometry, "p", b, 3)).toBe(true);
    expect(geometry.getAttribute("p")).toBe(attr);
    expect(attr.array).toBe(b);
    expect(attr.version).toBe(version + 1);
    expect(setAttribute(geometry, "p", new Float32Array(15), 3)).toBe(false);
    expect(geometry.getAttribute("p")).not.toBe(attr);
  });
});
