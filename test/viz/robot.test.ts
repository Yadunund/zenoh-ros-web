// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The URDF parser, forward kinematics, the XML parser behind both, mesh loading and the RobotModel
// display, from the description and joint states captured off the wire from rclcpp (test/fixtures/cdr).

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Group, Mesh, Quaternion, Vector3, type Object3D, type ShaderMaterial } from "three";
import { describe, expect, test } from "vitest";
import {
  DisplayHost,
  parseUrdf,
  parseXml,
  POSE_STRIDE,
  quaternionFromRpy,
  RobotKinematics,
  RobotModelDisplay,
} from "../../src/viz/index.js";
import { MeshLoader, resolveMeshUrl } from "../../src/viz/builtin/marker/mesh-loader.js";
import { MiniDomParser } from "../../src/viz/builtin/robot/xml.js";
import { createNode, QoS } from "../../src/ros/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";
import { decode } from "./fixture-decode.js";

const urdfText = (): string => decode<{ data: string }>("robot_description").message.data;
const errors: unknown[] = [];
const rootOf = (d: RobotModelDisplay): Object3D => (d as unknown as { object: Object3D }).object;
const host = (): DisplayHost => new DisplayHost({ fixedFrame: "map", onError: (e) => errors.push(e) });

describe("joint states without a node", () => {
  test("a caller that feeds the joints gets no error; a named topic nobody can serve is reported", () => {
    const reported: string[] = [];
    const h = new DisplayHost({ fixedFrame: "map", onError: (e) => reported.push((e as Error).message) });
    h.add(new RobotModelDisplay({ mode: "joint-states", topic: null }));
    expect(reported).toEqual([]);
    h.add(new RobotModelDisplay({ mode: "joint-states", topic: null, jointStatesTopic: "/arm/joint_states" }));
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain("/arm/joint_states");
    h.dispose();
  });
});

describe("XML", () => {
  test("elements, attributes, text, entities, CDATA, comments and self-closing tags", () => {
    const doc = parseXml(`<?xml version="1.0"?><!-- c --><a x="1" y='two &amp; three'><b/>text &lt;<![CDATA[<raw>]]><c><d/></c></a>`);
    const a = doc.documentElement!;
    expect(a.nodeName).toBe("a");
    expect(a.getAttribute("y")).toBe("two & three");
    expect(a.hasAttribute("z")).toBe(false);
    expect(a.children.map((c) => c.nodeName)).toEqual(["b", "c"]);
    expect(a.textContent).toBe("text <<raw>");
    expect(a.getElementsByTagName("d")).toHaveLength(1);
  });

  test("an attribute can be set, as the COLLADA loader does for nodes without an id", () => {
    const a = parseXml(`<a><node/></a>`).documentElement!;
    const node = a.getElementsByTagName("node")[0]!;
    expect(node.hasAttribute("id")).toBe(false);
    node.setAttribute("id", "n1");
    expect(node.getAttribute("id")).toBe("n1");
  });

  test("malformed input throws", () => {
    expect(() => parseXml("<a><b></a>")).toThrow(/does not match/);
    expect(() => parseXml("<a>")).toThrow(/not closed/);
    expect(() => parseXml("")).toThrow(/no root/);
  });

  test("MiniDomParser offers what three's COLLADA loader reads", () => {
    const doc = new MiniDomParser().parseFromString("<COLLADA version='1.4.1'><asset/></COLLADA>");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(doc.childNodes[0]!.nodeName).toBe("COLLADA");
  });
});

describe("URDF", () => {
  test("the description captured off the wire: links, visuals, materials, joints", () => {
    const robot = parseUrdf(urdfText());
    expect(robot.name).toBe("fixture_bot");
    expect(robot.rootLink).toBe("base");
    expect([...robot.links.keys()]).toEqual(["base", "arm", "slider", "finger"]);
    const base = robot.links.get("base")!.visuals[0]!;
    expect(base.geometry).toEqual({ type: "box", size: [0.4, 0.3, 0.1] });
    expect(base.origin.xyz).toEqual([0, 0, 0.05]);
    // A material named at the top of the robot supplies the colour of a visual that only names it.
    expect(base.material?.rgba).toEqual([0.1, 0.2, 0.9, 1]);
    expect(robot.links.get("arm")!.visuals[0]!.material?.rgba).toEqual([0.9, 0.1, 0.1, 0.5]);
    expect(robot.links.get("arm")!.visuals[0]!.geometry).toEqual({ type: "cylinder", radius: 0.04, length: 0.5 });
    expect(robot.links.get("finger")!.visuals[0]!.geometry).toEqual({ type: "sphere", radius: 0.03 });
    expect(robot.links.get("slider")!.visuals[0]!.geometry).toEqual({ type: "mesh", filename: "package://fixture_bot/meshes/slider.dae", scale: [1, 2, 3] });
    const shoulder = robot.joints.find((j) => j.name === "shoulder")!;
    expect(shoulder.type).toBe("revolute");
    expect(shoulder.axis).toEqual([0, 0, 1]);
    expect([shoulder.lower, shoulder.upper, shoulder.effortLimit]).toEqual([-3.1, 3.1, 40]);
    expect(robot.joints.find((j) => j.name === "finger_joint")!.mimic).toEqual({ joint: "slide", multiplier: 0.5, offset: 0.01 });
  });

  test("errors name what is wrong", () => {
    expect(() => parseUrdf("<notrobot/>")).toThrow(/not <robot>/);
    expect(() => parseUrdf(`<robot name="r"><link name="a"/><joint name="j" type="wobbly"><parent link="a"/><child link="a"/></joint></robot>`)).toThrow(/unknown type/);
    expect(() => parseUrdf(`<robot name="r"><link name="a"/><joint name="j" type="fixed"><parent link="a"/><child link="b"/></joint></robot>`)).toThrow(/not defined/);
    expect(() => parseUrdf(`<robot name="r"><link name="a"/><link name="b"/><joint name="x" type="fixed"><parent link="a"/><child link="b"/></joint><joint name="y" type="fixed"><parent link="b"/><child link="a"/></joint></robot>`)).toThrow(/child of a joint/);
  });
});

describe("forward kinematics", () => {
  const robot = parseUrdf(urdfText());
  const pose = (k: RobotKinematics, link: string): number[] => {
    const i = k.linkIndex(link);
    return [...k.poses.subarray(i * POSE_STRIDE, (i + 1) * POSE_STRIDE)];
  };

  test("rpy is fixed-axis roll, pitch, yaw", () => {
    const q = quaternionFromRpy([0.3, -0.4, 1.1]);
    // Rz(yaw) Ry(pitch) Rx(roll) applied to x: compare with the matrix product.
    const [x, y, z, w] = q;
    const rotated = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)];
    const [cp, sp, cy, sy] = [Math.cos(-0.4), Math.sin(-0.4), Math.cos(1.1), Math.sin(1.1)] as const;
    expect(rotated[0]).toBeCloseTo(cy * cp, 12);
    expect(rotated[1]).toBeCloseTo(sy * cp, 12);
    expect(rotated[2]).toBeCloseTo(-sp, 12);
  });

  test("at zero the links sit at their origins, in solving order from the root", () => {
    const k = new RobotKinematics(robot);
    expect(k.linkNames).toEqual(["base", "arm", "slider", "finger"]);
    expect(pose(k, "base")).toEqual([0, 0, 0, 0, 0, 0, 1]);
    const arm = pose(k, "arm");
    expect(arm.slice(0, 3)).toEqual([0.1, 0, 0.1]);
    // The shoulder's origin turns the arm a quarter turn about z.
    expect(arm[5]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(arm[6]).toBeCloseTo(Math.SQRT1_2, 12);
  });

  test("a revolute joint turns about its axis and carries what is attached to it", () => {
    const k = new RobotKinematics(robot);
    k.set("shoulder", Math.PI / 2);
    k.set("slide", 0.2);
    k.solve();
    const arm = pose(k, "arm");
    // Origin yaw pi/2 plus joint pi/2: a half turn about z.
    expect(Math.abs(arm[5]!)).toBeCloseTo(1, 12);
    expect(arm[6]).toBeCloseTo(0, 12);
    // The slider is 0.5 m up the arm and slides 0.2 m along the arm's x axis, which now points to -x.
    const slider = pose(k, "slider");
    expect(slider[0]).toBeCloseTo(0.1 - 0.2, 12);
    expect(slider[1]).toBeCloseTo(0, 12);
    expect(slider[2]).toBeCloseTo(0.6, 12);
  });

  test("a prismatic joint slides along its axis", () => {
    const k = new RobotKinematics(robot);
    k.set("slide", 0.1);
    k.solve();
    // The arm is turned a quarter turn about z, so its x axis is the base's y axis.
    expect(pose(k, "slider").slice(0, 3)).toEqual([expect.closeTo(0.1, 12), expect.closeTo(0.1, 12), expect.closeTo(0.6, 12)]);
  });

  test("a mimic joint follows the joint it mimics: multiplier * value + offset", () => {
    const k = new RobotKinematics(robot);
    k.set("slide", 0.1);
    k.solve();
    const slider = pose(k, "slider");
    const finger = pose(k, "finger");
    // finger_joint = 0.5 * 0.1 + 0.01 = 0.06 along the slider's y axis, 0.1 up its z axis.
    const dx = finger[0]! - slider[0]!;
    const dy = finger[1]! - slider[1]!;
    expect(Math.hypot(dx, dy)).toBeCloseTo(0.06, 12);
    expect(finger[2]! - slider[2]!).toBeCloseTo(0.1, 12);
  });

  test("setting a joint that does not exist reports it, and solving allocates no new arrays", () => {
    const k = new RobotKinematics(robot);
    expect(k.set("nope", 1)).toBe(false);
    const poses = k.poses;
    k.solve();
    expect(k.poses).toBe(poses);
  });
});

describe("mesh URLs", () => {
  test("package:// through a per-package map, a base URL, or the document's own URL", () => {
    expect(resolveMeshUrl("package://pkg/meshes/a.dae", { packageUrls: { pkg: "http://h/share/pkg/" } })).toBe("http://h/share/pkg/meshes/a.dae");
    expect(resolveMeshUrl("package://pkg/meshes/a.dae", { meshBaseUrl: "http://h/share" })).toBe("http://h/share/pkg/meshes/a.dae");
    expect(resolveMeshUrl("package://other/a.dae", { packageUrls: { pkg: "http://h/p" }, meshBaseUrl: "http://h/share" })).toBe("http://h/share/other/a.dae");
    expect(resolveMeshUrl("package://pkg/a.dae")).toBeNull();
    expect(resolveMeshUrl("meshes/a.dae", { documentUrl: "http://h/urdf/robot.urdf" })).toBe("http://h/urdf/meshes/a.dae");
    expect(resolveMeshUrl("http://x/y.stl")).toBe("http://x/y.stl");
  });
});

const BOX_DAE = `<?xml version="1.0"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><unit name="meter" meter="1"/><up_axis>Z_UP</up_axis></asset>
  <library_effects><effect id="e"><profile_COMMON><technique sid="common"><phong><diffuse><color>0.8 0.2 0.1 1</color></diffuse></phong></technique></profile_COMMON></effect></library_effects>
  <library_materials><material id="m"><instance_effect url="#e"/></material></library_materials>
  <library_geometries>
    <geometry id="g"><mesh>
      <source id="p"><float_array id="pa" count="9">0 0 0 1 0 0 0 0 2</float_array><technique_common><accessor source="#pa" count="3" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
      <vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
      <triangles material="mat" count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles>
    </mesh></geometry>
  </library_geometries>
  <library_visual_scenes><visual_scene id="s"><node id="n"><instance_geometry url="#g"><bind_material><technique_common><instance_material symbol="mat" target="#m"/></technique_common></bind_material></instance_geometry></node></visual_scene></library_visual_scenes>
  <scene><instance_visual_scene url="#s"/></scene>
</COLLADA>`;

function bounds(root: Object3D): { min: number[]; max: number[] } {
  root.updateMatrixWorld(true);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const point = new Vector3();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const p = mesh.geometry.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      point.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld);
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a]!, point.getComponent(a));
        max[a] = Math.max(max[a]!, point.getComponent(a));
      }
    }
  });
  return { min, max };
}

describe("mesh loader", () => {
  test("a Z-up COLLADA mesh stays z-up, keeps its colour, and the template is cached per URL", async () => {
    let fetches = 0;
    const loader = new MeshLoader(async () => {
      fetches++;
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(BOX_DAE).buffer as ArrayBuffer };
    });
    const [a, b] = await Promise.all([loader.load("http://h/a.dae"), loader.load("http://h/a.dae")]);
    expect(a).toBe(b);
    expect(fetches).toBe(1);
    const { min, max } = bounds(a);
    expect(min.map((v) => Math.round(v * 1000) / 1000)).toEqual([0, 0, 0]);
    expect(max.map((v) => Math.round(v * 1000) / 1000)).toEqual([1, 0, 2]);
    const mesh = a.getObjectByProperty("isMesh", true) as Mesh;
    const color = (mesh.material as ShaderMaterial).uniforms["uColor"]!.value as { getHex(): number };
    expect(color.getHex()).toBe(0xcc331a);
    loader.dispose();
  });

  test("an OBJ mesh loads", async () => {
    const loader = new MeshLoader(async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n").buffer as ArrayBuffer }));
    const t = await loader.load("http://h/a.obj");
    expect(t.getObjectByProperty("isMesh", true)).toBeDefined();
    loader.dispose();
  });
});

describe("RobotModel", () => {
  function robot(options: Record<string, unknown> = {}): { h: DisplayHost; d: RobotModelDisplay; urls: string[] } {
    const urls: string[] = [];
    const h = host();
    const d = new RobotModelDisplay({
      description: urdfText(),
      packageUrls: { fixture_bot: "http://h/share/fixture_bot" },
      fetch: async (url: string) => {
        urls.push(url);
        return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(BOX_DAE).buffer as ArrayBuffer };
      },
      ...options,
    });
    h.add(d);
    return { h, d, urls };
  }

  const positionOf = (d: RobotModelDisplay, link: string): number[] => {
    const o = d.linkObject(link)!;
    return [o.position.x, o.position.y, o.position.z];
  };

  test("builds a group per link from a description, with primitives and a mesh fetched through package://", async () => {
    const { d, urls } = robot();
    await d.whenLoaded();
    expect(d.linkNames).toEqual(["base", "arm", "slider", "finger"]);
    expect(urls).toEqual(["http://h/share/fixture_bot/meshes/slider.dae"]);
    const slider = d.linkObject("slider")!;
    const meshes: Mesh[] = [];
    slider.traverse((o) => (o as Mesh).isMesh && meshes.push(o as Mesh));
    expect(meshes).toHaveLength(1);
    // The URDF scale applies to the mesh.
    expect(slider.children[0]!.children[0]!.scale.toArray()).toEqual([1, 2, 3]);
    // The cylinder uses the URDF colour and its alpha.
    const arm: Mesh[] = [];
    d.linkObject("arm")!.traverse((o) => (o as Mesh).isMesh && arm.push(o as Mesh));
    const material = arm[0]!.material as ShaderMaterial;
    expect(material.uniforms["uAlpha"]!.value).toBeCloseTo(0.5);
    expect(material.transparent).toBe(true);
    d.dispose();
  });

  test("a mesh that cannot be fetched shows a placeholder and reports why", async () => {
    const errs: unknown[] = [];
    const h = new DisplayHost({ fixedFrame: "map", onError: (e) => errs.push(e) });
    const d = new RobotModelDisplay({ description: urdfText(), packageUrls: { fixture_bot: "http://h/p" }, fetch: async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }) });
    h.add(d);
    await d.whenLoaded();
    expect(d.failures).toHaveLength(1);
    expect(d.failures[0]).toMatch(/404/);
    expect(errs).toHaveLength(1);
    // Without a mapping for package:// the mesh cannot even be requested.
    const h2 = new DisplayHost({ fixedFrame: "map", onError: (e) => errs.push(e) });
    const d2 = new RobotModelDisplay({ description: urdfText() });
    h2.add(d2);
    expect(d2.failures[0]).toMatch(/meshBaseUrl or packageUrls/);
    h.dispose();
    h2.dispose();
  });

  test("tf mode: each link follows the transform of its frame, and a link with none is hidden", () => {
    const { h, d } = robot({ showModel: false });
    const q = { x: 0, y: 0, z: 0, w: 1 };
    h.tf.setTransform("map", "base", 0, { x: 1, y: 2, z: 0 }, q);
    h.tf.setTransform("base", "arm", 0, { x: 0, y: 0, z: 1 }, q);
    h.update(0);
    expect(positionOf(d, "base")).toEqual([1, 2, 0]);
    expect(positionOf(d, "arm")).toEqual([1, 2, 1]);
    expect(d.linkObject("arm")!.visible).toBe(true);
    expect(d.linkObject("slider")!.visible).toBe(false);
    h.tf.setTransform("map", "base", 1, { x: 1, y: 2, z: 0 }, q);
    h.tf.setTransform("base", "arm", 1, { x: 0, y: 0, z: 3 }, q);
    h.update(16);
    expect(positionOf(d, "arm")).toEqual([1, 2, 3]);
    h.dispose();
  });

  test("joint-states mode: forward kinematics from a joint state message, by name, ignoring unknown joints", () => {
    const { h, d } = robot({ mode: "joint-states", showModel: false });
    h.update(0);
    d.feedJointState(decode<never>("joint_state_robot").message);
    h.update(16);
    const k = new RobotKinematics(d.description!);
    k.set("shoulder", 0.5);
    k.set("slide", 0.1);
    k.set("finger_joint", 0.05);
    k.solve();
    for (const link of ["arm", "slider", "finger"]) {
      const i = k.linkIndex(link);
      expect(positionOf(d, link)).toEqual([...k.poses.subarray(i * POSE_STRIDE, i * POSE_STRIDE + 3)]);
    }
    // finger_joint mimics slide, so its own value in the message does not matter.
    const finger = positionOf(d, "finger");
    // A partial message changes only the joints it names.
    d.feedJointState(decode<never>("joint_state_partial").message);
    h.update(32);
    expect(positionOf(d, "finger")).not.toEqual(finger);
    expect(d.linkObject("arm")!.quaternion.z).toBeCloseTo(Math.sin((Math.PI / 2 - 0.75) / 2), 9);
    h.dispose();
  });

  test("joint-states mode places the root link through TF and at the origin without it", () => {
    const { h, d } = robot({ mode: "joint-states", showModel: false });
    h.update(0);
    expect(rootOf(d).position.toArray()).toEqual([0, 0, 0]);
    h.tf.setTransform("map", "base", 0, { x: 3, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    h.update(16);
    expect(rootOf(d).position.toArray()).toEqual([3, 0, 0]);
    h.dispose();
  });

  test("a changed pose of the joints is applied without allocating new link groups", () => {
    const { h, d } = robot({ mode: "joint-states", showModel: false });
    const before = d.linkObject("arm");
    d.feedJointState(decode<never>("joint_state_robot").message);
    h.update(0);
    d.feedJointState(decode<never>("joint_state_partial").message);
    h.update(16);
    expect(d.linkObject("arm")).toBe(before);
    h.dispose();
  });

  test("effort rings: one per movable joint, sized by the effort and coloured by its sign", () => {
    const { h, d } = robot({ mode: "joint-states", showModel: false, effort: true, effortScale: 0.01 });
    d.feedJointState(decode<never>("joint_state_robot").message);
    const rings: Mesh[] = [];
    rootOf(d).traverse((o) => (o as Mesh).isMesh && rings.push(o as Mesh));
    expect(rings).toHaveLength(3);
    const byParent = new Map(rings.map((r) => [r.parent as Group, r]));
    const shoulder = byParent.get(d.linkObject("arm") as Group)!;
    expect(shoulder.scale.x).toBeCloseTo(0.125, 9);
    const slider = byParent.get(d.linkObject("slider") as Group)!;
    expect(slider.scale.x).toBeCloseTo(0.03, 9);
    expect((slider.material as ShaderMaterial).uniforms["uColor"]!.value).not.toEqual((shoulder.material as ShaderMaterial).uniforms["uColor"]!.value);
    h.dispose();
  });

  test("the description and the joint states arrive through the node, the description latched", async () => {
    const router = new MemoryRouter();
    const publisher = createNode(router.connect(), { name: "rsp" });
    publisher.createPublisher("/robot_description", "std_msgs/msg/String", { qos: QoS.transientLocal }).publish({ data: urdfText() });
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }), onError: (e) => errors.push(e) });
    const d = new RobotModelDisplay({ mode: "joint-states", showModel: false });
    h.add(d);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.description?.name).toBe("fixture_bot");
    const joints = publisher.createPublisher("/joint_states", "sensor_msgs/msg/JointState", { qos: QoS.sensorData });
    joints.publish(decode<never>("joint_state_robot").message);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.stats().messages).toBe(1);
    expect(d.updateStats().messages).toBe(1);
    h.update(0);
    expect(d.linkObject("arm")!.quaternion.z).not.toBe(0);
    h.dispose();
  });

  test("the display is registered as robot-model and effort, and dispose releases what it owns", async () => {
    const h = host();
    expect(h.registry.has("robot-model")).toBe(true);
    expect(h.registry.has("effort")).toBe(true);
    const { h: h2, d } = robot();
    await d.whenLoaded();
    d.dispose();
    expect(rootOf(d)).toBeNull();
    h2.dispose();
  });

  test("two displays share one mesh loader: the mesh is fetched once", async () => {
    let fetches = 0;
    const loader = new MeshLoader(async () => {
      fetches++;
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(BOX_DAE).buffer as ArrayBuffer };
    });
    const h = host();
    const a = new RobotModelDisplay({ description: urdfText(), packageUrls: { fixture_bot: "http://h/p" }, meshLoader: loader });
    const b = new RobotModelDisplay({ description: urdfText(), packageUrls: { fixture_bot: "http://h/p" }, meshLoader: loader });
    h.add(a);
    h.add(b);
    await Promise.all([a.whenLoaded(), b.whenLoaded()]);
    expect(fetches).toBe(1);
    a.dispose();
    expect(loader.isDisposed).toBe(false);
    h.dispose();
    loader.dispose();
  });
});

// The Panda description of moveit_resources, when the pixi bench environment has it: the flange of a
// Franka arm at the zero configuration is at (0.088, 0, 0.926) with its z axis pointing down (Franka's
// documentation of the arm's kinematics).
const PANDA = process.env["CONDA_PREFIX"] ? path.join(process.env["CONDA_PREFIX"], "share/moveit_resources_panda_description/urdf/panda.urdf") : "";
describe.skipIf(!PANDA || !existsSync(PANDA))("the Panda description", () => {
  test("parses, and its forward kinematics at zero put the flange where Franka documents it", () => {
    const robot = parseUrdf(readFileSync(PANDA, "utf8"));
    expect(robot.rootLink).toBe("panda_link0");
    expect(robot.joints.filter((j) => j.type === "revolute")).toHaveLength(7);
    const k = new RobotKinematics(robot);
    const i = k.linkIndex("panda_link8");
    const p = k.poses.subarray(i * POSE_STRIDE, (i + 1) * POSE_STRIDE);
    expect(p[0]).toBeCloseTo(0.088, 9);
    expect(p[1]).toBeCloseTo(0, 9);
    expect(p[2]).toBeCloseTo(0.926, 9);
    // The flange z axis points down: a half turn about x (or y) maps z to -z.
    const z = new Vector3(0, 0, 1).applyQuaternion(new Quaternion(p[3], p[4], p[5], p[6]));
    expect(z.z).toBeCloseTo(-1, 9);
    // The second finger joint mimics the first: the fingers move apart by twice the opening.
    const gap = (): number => {
      const l = k.linkIndex("panda_leftfinger") * POSE_STRIDE;
      const r = k.linkIndex("panda_rightfinger") * POSE_STRIDE;
      return Math.hypot(k.poses[l]! - k.poses[r]!, k.poses[l + 1]! - k.poses[r + 1]!, k.poses[l + 2]! - k.poses[r + 2]!);
    };
    const closed = gap();
    k.set("panda_finger_joint1", 0.03);
    k.solve();
    expect(gap() - closed).toBeCloseTo(0.06, 9);
  });
});
