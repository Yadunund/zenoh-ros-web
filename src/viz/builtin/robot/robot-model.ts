// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// RViz's RobotModel (and Effort) display. The URDF comes from a topic (`/robot_description`,
// std_msgs/String, transient local), a URL or a string. Every link is a group of its visuals (boxes,
// cylinders, spheres and meshes), placed in one of two ways:
//   tf            each link at the transform from the fixed frame to its frame (robot_state_publisher
//                 publishes them from /joint_states);
//   joint-states  forward kinematics from /joint_states in the frame of the root link, and the root
//                 link placed through TF (at the origin of the fixed frame when TF has no such frame).
// Meshes are fetched once per URL by a MeshLoader and cloned per link, so geometry is shared.

import { Group, Mesh, Quaternion, TorusGeometry, Vector3, type BufferGeometry, type Material, type Object3D, type ShaderMaterial } from "three";
import { QoS, type RosSubscription, type StandardMessages } from "../../../ros/index.js";
import type { FrameInfo } from "../../display.js";
import { ObjectDisplay } from "../../object-display.js";
import { MessageStats, type DisplayStats } from "../../stats.js";
import { createTransform, LATEST } from "../../tf/index.js";
import { applyTransform } from "../../placement.js";
import { unitGeometry } from "../instances.js";
import { MeshLoader, resolveMeshUrl, type Fetch } from "../marker/mesh-loader.js";
import { createShadedMaterial, setShadedStyle } from "../shaded-material.js";
import { POSE_STRIDE, quaternionFromRpy, RobotKinematics } from "./kinematics.js";
import { parseUrdf, type UrdfLink, type UrdfOrigin, type UrdfRobot, type UrdfVisual } from "./urdf.js";

type JointState = StandardMessages["sensor_msgs/msg/JointState"];
type StringMessage = StandardMessages["std_msgs/msg/String"];

/** Options of the `robot-model` and `effort` displays. */
export interface RobotModelOptions {
  /** The topic of the description (`std_msgs/String`, transient local). Default `/robot_description` when neither `description` nor `descriptionUrl` is given; `null` for none. */
  topic?: string | null;
  /** URDF text. */
  description?: string;
  /** Where to fetch the URDF from. A relative mesh path in it resolves against this URL. */
  descriptionUrl?: string;
  /** Where `package://pkg/path` meshes are served: `<meshBaseUrl>/pkg/path`. */
  meshBaseUrl?: string | null;
  /** Where the files of one package are served, by package name: `<packageUrls[pkg]>/path`. */
  packageUrls?: Record<string, string> | null;
  /** `tf` (default): each link follows the transform of its frame. `joint-states`: forward kinematics from the joint states. */
  mode?: "tf" | "joint-states";
  /** The `sensor_msgs/msg/JointState` topic of `joint-states` mode and of the effort rings. Default `/joint_states`. */
  jointStatesTopic?: string;
  /** Prepended to link names to get their TF frames (`robot1/`). */
  tfPrefix?: string;
  /** Opacity of the whole model. Default 1. */
  alpha?: number;
  /** Draw the visuals. Default true. */
  showModel?: boolean;
  /** Draw a ring at every joint whose radius follows the effort of the joint states. Default false. */
  effort?: boolean;
  /** Ring radius in metres per unit of effort. Default 0.01. */
  effortScale?: number;
  /** Replaces `fetch` (main-thread mode only: a function cannot be sent to a Worker). */
  fetch?: Fetch;
  /** Mesh cache shared with other displays (main-thread mode only); the display does not dispose it. */
  meshLoader?: MeshLoader;
}

const DEFAULT_COLOR = 0xcccccc;
const EFFORT_POSITIVE = 0xff8a1f;
const EFFORT_NEGATIVE = 0x2fb4ff;

interface LinkNode {
  name: string;
  frame: string;
  group: Group;
}

interface Ring {
  mesh: Mesh;
  joint: number;
}

const transform = createTransform();

/** RViz's RobotModel display; `Effort` is the same display with the model hidden and the effort rings shown. */
export class RobotModelDisplay extends ObjectDisplay {
  /** True: links follow the TF buffer. */
  readonly followsTf = true;
  private options: RobotModelOptions;
  private readonly root = new Group();
  private readonly meshes: MeshLoader;
  private readonly ownsMeshes: boolean;
  private descriptionSubscription: RosSubscription | null = null;
  private jointSubscription: RosSubscription | null = null;
  private readonly descriptionCounters = new MessageStats();
  private readonly jointCounters = new MessageStats();
  private robot: UrdfRobot | null = null;
  private kin: RobotKinematics | null = null;
  private links: LinkNode[] = [];
  private rings: Ring[] = [];
  private ringByJoint: (Ring | undefined)[] = [];
  private readonly materials = new Map<string, ShaderMaterial>();
  private readonly cloned = new Map<Material, ShaderMaterial>();
  private readonly shapes = new Map<string, BufferGeometry>();
  private ringGeometry: BufferGeometry | null = null;
  private ringMaterials: [ShaderMaterial, ShaderMaterial] | null = null;
  private generation = 0;
  private pending = 0;
  private waiters: (() => void)[] = [];
  private jointNames: string[] = [];
  private jointMap = new Int32Array(0);
  private seenVersion = -1;
  private seenFixed = "";
  private dirty = true;
  private jointsChanged = false;
  /** Meshes that could not be loaded, with the reason. */
  readonly failures: string[] = [];

  /** Creates the display; `type` is the registered type name (`robot-model` or `effort`). */
  constructor(options: RobotModelOptions = {}, type = "robot-model") {
    super(type);
    this.options = { ...options };
    this.topic = options.topic === undefined ? (options.description === undefined && options.descriptionUrl === undefined ? "/robot_description" : null) : options.topic;
    this.meshes = options.meshLoader ?? new MeshLoader(options.fetch);
    this.ownsMeshes = options.meshLoader === undefined;
    this.setObject(this.root);
  }

  override get frame(): string | null {
    return null;
  }

  /** The parsed description, or null before one has been loaded. */
  get description(): UrdfRobot | null {
    return this.robot;
  }

  /** The names of the links, in the order the display places them. */
  get linkNames(): string[] {
    return this.links.map((l) => l.name);
  }

  /** Resolves when no mesh is loading. */
  whenLoaded(): Promise<void> {
    return this.pending === 0 ? Promise.resolve() : new Promise((resolve) => this.waiters.push(resolve));
  }

  /** The group of a link (a test hook and the way to attach more to a link). */
  linkObject(name: string): Object3D | null {
    return this.links.find((l) => l.name === name)?.group ?? null;
  }

  protected override onAttach(): void {
    if (this.options.description !== undefined) this.load(this.options.description);
    else if (this.options.descriptionUrl !== undefined) void this.fetchDescription(this.options.descriptionUrl);
    else if (this.topic) this.subscribeDescription(this.topic);
    this.subscribeJoints();
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.descriptionSubscription?.close();
    this.descriptionSubscription = null;
    if (topic && this.context) this.subscribeDescription(topic);
  }

  /** Applies new `alpha`, `showModel`, `effort`, `effortScale` or `frame` options. */
  setOptions(options: Record<string, unknown>): void {
    const o = options as RobotModelOptions;
    const before = this.options;
    this.options = { ...before, ...o };
    if (o.alpha !== undefined) this.applyAlpha();
    const rebuild = o.description !== undefined || o.packageUrls !== undefined || o.meshBaseUrl !== undefined || o.showModel !== undefined || o.tfPrefix !== undefined;
    if (o.description !== undefined) this.load(o.description);
    else if (o.descriptionUrl !== undefined && o.descriptionUrl !== before.descriptionUrl) void this.fetchDescription(o.descriptionUrl);
    else if (rebuild && this.robot) this.build(this.robot);
    if (o.mode !== undefined || o.effort !== undefined || o.jointStatesTopic !== undefined) {
      this.subscribeJoints();
      if (this.robot) this.build(this.robot);
    }
    this.dirty = true;
    this.context?.requestRender();
  }

  private get modeIsFk(): boolean {
    return this.options.mode === "joint-states";
  }

  private subscribeDescription(topic: string): void {
    const context = this.context;
    if (!context?.node) {
      context?.reportError(new Error(`display "${this.type}" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    this.descriptionSubscription = context.node.createSubscription<StringMessage>(
      topic,
      "std_msgs/msg/String",
      (m, info) => {
        this.descriptionCounters.begin();
        try {
          this.load(m.data);
        } catch (e) {
          context.reportError(e, this);
        }
        this.descriptionCounters.end(info);
      },
      { qos: QoS.transientLocal },
    );
  }

  private subscribeJoints(): void {
    this.jointSubscription?.close();
    this.jointSubscription = null;
    const context = this.context;
    // Without a node the caller feeds the joints (`feedJointState`); a topic it named cannot be served.
    if (!context || !(this.modeIsFk || this.options.effort)) return;
    if (!context.node) {
      if (this.options.jointStatesTopic) context.reportError(new Error(`display "${this.type}" has topic "${this.options.jointStatesTopic}" but the host has no ROS node`), this);
      return;
    }
    this.jointSubscription = context.node.createSubscription<JointState>(
      this.options.jointStatesTopic ?? "/joint_states",
      "sensor_msgs/msg/JointState",
      (m, info) => {
        this.jointCounters.begin();
        try {
          this.feedJointState(m);
        } catch (e) {
          context.reportError(e, this);
        }
        this.jointCounters.end(info);
      },
      { qos: QoS.sensorData },
    );
  }

  private async fetchDescription(url: string): Promise<void> {
    const fetcher = this.options.fetch ?? ((u: string) => (globalThis as unknown as { fetch: Fetch }).fetch(u));
    try {
      const response = await fetcher(url);
      if (!response.ok) throw new Error(`robot description ${url}: HTTP ${response.status}`);
      this.load(new TextDecoder().decode(await response.arrayBuffer()));
    } catch (e) {
      this.context?.reportError(e, this);
    }
  }

  /** Parses a description and shows the robot, replacing the previous one. */
  load(text: string): void {
    const robot = parseUrdf(text);
    this.build(robot);
  }

  private shape(kind: "cube" | "sphere" | "cylinder"): BufferGeometry {
    let g = this.shapes.get(kind);
    if (!g) {
      g = unitGeometry(kind);
      this.shapes.set(kind, g);
    }
    return g;
  }

  private colorMaterial(rgba: [number, number, number, number] | null): ShaderMaterial {
    const key = rgba ? rgba.join(",") : "default";
    let m = this.materials.get(key);
    if (!m) {
      const hex = rgba ? (Math.round(rgba[0] * 255) << 16) | (Math.round(rgba[1] * 255) << 8) | Math.round(rgba[2] * 255) : DEFAULT_COLOR;
      m = createShadedMaterial({ color: hex, doubleSided: true });
      m.userData["baseAlpha"] = rgba ? rgba[3] : 1;
      setShadedStyle(m, { alpha: (m.userData["baseAlpha"] as number) * (this.options.alpha ?? 1) });
      this.materials.set(key, m);
    }
    return m;
  }

  private templateMaterial(template: Material): ShaderMaterial {
    let m = this.cloned.get(template);
    if (!m) {
      m = (template as ShaderMaterial).clone();
      // clone() copies uniform textures; the template's texture is shared instead, and the mesh cache frees it.
      const uniforms = (template as ShaderMaterial).uniforms as Record<string, { value: unknown }>;
      if (uniforms["uMap"]) {
        (m.uniforms as Record<string, { value: unknown }>)["uMap"]!.value = uniforms["uMap"].value;
      }
      m.userData["baseAlpha"] = 1;
      setShadedStyle(m, { alpha: this.options.alpha ?? 1 });
      this.cloned.set(template, m);
    }
    return m;
  }

  private applyAlpha(): void {
    const a = this.options.alpha ?? 1;
    for (const m of [...this.materials.values(), ...this.cloned.values()]) setShadedStyle(m, { alpha: ((m.userData["baseAlpha"] as number | undefined) ?? 1) * a });
    this.context?.requestRender();
  }

  private clear(): void {
    this.generation++;
    this.root.clear();
    for (const m of [...this.materials.values(), ...this.cloned.values()]) m.dispose();
    this.materials.clear();
    this.cloned.clear();
    this.links = [];
    this.rings = [];
    this.ringByJoint = [];
    this.pending = 0;
    this.releaseWaiters();
  }

  private releaseWaiters(): void {
    if (this.pending !== 0) return;
    for (const w of this.waiters.splice(0)) w();
  }

  private build(robot: UrdfRobot): void {
    this.clear();
    this.robot = robot;
    const kin = new RobotKinematics(robot);
    this.kin = kin;
    this.jointNames = [];
    this.jointMap = new Int32Array(0);
    const prefix = this.options.tfPrefix ?? "";
    this.links = kin.linkNames.map((name) => {
      const group = new Group();
      group.name = name;
      this.root.add(group);
      return { name, frame: prefix + name, group };
    });
    if (this.options.showModel !== false) {
      for (const link of this.links) this.buildVisuals(robot.links.get(link.name) as UrdfLink, link.group, this.generation);
    }
    if (this.options.effort) this.buildRings(kin);
    this.dirty = true;
    this.jointsChanged = true;
    this.seenVersion = -1;
    this.context?.requestRender();
  }

  private buildRings(kin: RobotKinematics): void {
    this.ringGeometry ??= unitTorus();
    this.ringMaterials ??= [createShadedMaterial({ color: EFFORT_POSITIVE, doubleSided: true }), createShadedMaterial({ color: EFFORT_NEGATIVE, doubleSided: true })];
    kin.joints.forEach((joint, i) => {
      if (joint.type === "fixed") return;
      const mesh = new Mesh(this.ringGeometry as BufferGeometry, (this.ringMaterials as [ShaderMaterial, ShaderMaterial])[0]);
      mesh.visible = false;
      mesh.quaternion.setFromUnitVectors(Z_AXIS, tmpAxis.set(joint.axis[0], joint.axis[1], joint.axis[2]));
      (this.links[kin.childOf[i] as number] as LinkNode).group.add(mesh);
      const ring = { mesh, joint: i };
      this.rings.push(ring);
      this.ringByJoint[i] = ring;
    });
  }

  private buildVisuals(link: UrdfLink, group: Group, generation: number): void {
    for (const visual of link.visuals) {
      const holder = new Group();
      placeOrigin(holder, visual.origin);
      group.add(holder);
      const g = visual.geometry;
      if (g.type === "mesh") {
        this.loadMesh(visual, holder, generation);
        continue;
      }
      const material = this.colorMaterial(visual.material?.rgba ?? null);
      if (g.type === "box") {
        const mesh = new Mesh(this.shape("cube"), material);
        mesh.scale.set(g.size[0], g.size[1], g.size[2]);
        holder.add(mesh);
      } else if (g.type === "cylinder") {
        const mesh = new Mesh(this.shape("cylinder"), material);
        mesh.scale.set(2 * g.radius, 2 * g.radius, g.length);
        holder.add(mesh);
      } else {
        const mesh = new Mesh(this.shape("sphere"), material);
        mesh.scale.setScalar(2 * g.radius);
        holder.add(mesh);
      }
    }
  }

  private loadMesh(visual: UrdfVisual, holder: Group, generation: number): void {
    const g = visual.geometry;
    if (g.type !== "mesh") return;
    const url = resolveMeshUrl(g.filename, {
      meshBaseUrl: this.options.meshBaseUrl ?? null,
      packageUrls: this.options.packageUrls ?? null,
      documentUrl: this.options.descriptionUrl ?? null,
    });
    if (!url) {
      this.fail(g.filename, new Error("no URL: set meshBaseUrl or packageUrls for package:// resources"), holder);
      return;
    }
    this.pending++;
    const done = (): void => {
      if (generation !== this.generation) return;
      this.pending--;
      this.context?.requestRender();
      this.releaseWaiters();
    };
    this.meshes.load(url, g.filename).then(
      (template) => {
        if (generation !== this.generation) return;
        const clone = template.clone(true);
        const color = visual.material?.rgba ?? null;
        clone.traverse((o) => {
          const mesh = o as Mesh;
          if (!mesh.isMesh) return;
          mesh.material = color ? this.colorMaterial(color) : this.templateMaterial(Array.isArray(mesh.material) ? (mesh.material[0] as Material) : mesh.material);
        });
        clone.scale.set(g.scale[0], g.scale[1], g.scale[2]);
        holder.add(clone);
        done();
      },
      (e: unknown) => {
        if (generation !== this.generation) return;
        this.fail(g.filename, e, holder);
        done();
      },
    );
  }

  private fail(filename: string, e: unknown, holder: Group): void {
    const reason = `${filename}: ${e instanceof Error ? e.message : String(e)}`;
    this.failures.push(reason);
    const box = new Mesh(this.shape("cube"), this.colorMaterial([0.8, 0.3, 0.3, 0.5]));
    box.scale.setScalar(0.05);
    holder.add(box);
    this.context?.reportError(new Error(`robot mesh ${reason}`), this);
  }

  /** Applies joint positions (and efforts) by name, as if a message had arrived on the topic. */
  feedJointState(message: JointState): void {
    const kin = this.kin;
    if (!kin) return;
    const names = message.name;
    let same = names.length === this.jointNames.length;
    for (let k = 0; same && k < names.length; k++) same = names[k] === this.jointNames[k];
    if (!same) {
      this.jointNames = names;
      this.jointMap = new Int32Array(names.length);
      for (let k = 0; k < names.length; k++) this.jointMap[k] = kin.jointIndex.get(names[k] as string) ?? -1;
    }
    const position = message.position;
    const effort = message.effort;
    const rings = this.rings;
    for (let k = 0; k < names.length; k++) {
      const j = this.jointMap[k] as number;
      if (j < 0) continue;
      if (k < position.length) kin.values[j] = position[k] as number;
      if (k < effort.length && rings.length > 0) this.setEffort(j, effort[k] as number);
    }
    this.jointsChanged = true;
    this.context?.requestRender();
  }

  private setEffort(joint: number, value: number): void {
    const ring = this.ringByJoint[joint];
    if (!ring) return;
    const r = Math.abs(value) * (this.options.effortScale ?? 0.01);
    ring.mesh.visible = r > 1e-4;
    ring.mesh.scale.setScalar(r);
    ring.mesh.material = (this.ringMaterials as [ShaderMaterial, ShaderMaterial])[value >= 0 ? 0 : 1];
  }

  override update(frame: FrameInfo): void {
    const context = this.context;
    const kin = this.kin;
    if (!context || !kin) return;
    const tfChanged = frame.tfVersion !== this.seenVersion || frame.fixedFrame !== this.seenFixed;
    this.seenVersion = frame.tfVersion;
    this.seenFixed = frame.fixedFrame;
    if (this.modeIsFk) {
      if (this.jointsChanged || this.dirty) {
        kin.solve();
        const p = kin.poses;
        for (let i = 0; i < this.links.length; i++) {
          const o = i * POSE_STRIDE;
          const g = (this.links[i] as LinkNode).group;
          g.position.set(p[o] as number, p[o + 1] as number, p[o + 2] as number);
          g.quaternion.set(p[o + 3] as number, p[o + 4] as number, p[o + 5] as number, p[o + 6] as number);
          g.visible = true;
        }
      }
      if (tfChanged || this.dirty) {
        const rootFrame = (this.links[0] as LinkNode).frame;
        if (rootFrame === frame.fixedFrame || !(context.tf.tryLookup(frame.fixedFrame, rootFrame, LATEST, transform))) {
          this.root.position.set(0, 0, 0);
          this.root.quaternion.set(0, 0, 0, 1);
        } else applyTransform(this.root, transform);
      }
    } else if (tfChanged || this.dirty) {
      this.root.position.set(0, 0, 0);
      this.root.quaternion.set(0, 0, 0, 1);
      for (const link of this.links) {
        const g = link.group;
        if (link.frame === frame.fixedFrame) {
          g.position.set(0, 0, 0);
          g.quaternion.set(0, 0, 0, 1);
          g.visible = true;
        } else if (context.tf.tryLookup(frame.fixedFrame, link.frame, LATEST, transform)) {
          applyTransform(g, transform);
          g.visible = true;
        } else g.visible = false;
      }
    }
    this.dirty = false;
    this.jointsChanged = false;
  }

  /** Counts of the joint states handled when the display subscribes to them, otherwise of the descriptions. */
  stats(): DisplayStats {
    return this.jointSubscription ? this.jointCounters.snapshot() : this.descriptionCounters.snapshot();
  }

  /** Counts of the other stream: the descriptions when `stats` counts joint states. */
  updateStats(): DisplayStats {
    return this.jointSubscription ? this.descriptionCounters.snapshot() : this.jointCounters.snapshot();
  }

  protected override onDispose(): void {
    this.generation++;
    this.descriptionSubscription?.close();
    this.jointSubscription?.close();
    this.descriptionSubscription = this.jointSubscription = null;
    this.root.clear();
    for (const m of [...this.materials.values(), ...this.cloned.values()]) m.dispose();
    this.materials.clear();
    this.cloned.clear();
    for (const g of this.shapes.values()) g.dispose();
    this.shapes.clear();
    this.ringGeometry?.dispose();
    this.ringMaterials?.forEach((m) => m.dispose());
    if (this.ownsMeshes) this.meshes.dispose();
    this.pending = 0;
    this.releaseWaiters();
  }
}

const Z_AXIS = new Vector3(0, 0, 1);
const tmpAxis = new Vector3();
const tmpQuat = new Quaternion();

function unitTorus(): BufferGeometry {
  return new TorusGeometry(1, 0.06, 8, 40);
}

function placeOrigin(object: Object3D, origin: UrdfOrigin): void {
  object.position.set(origin.xyz[0], origin.xyz[1], origin.xyz[2]);
  const q = quaternionFromRpy(origin.rpy);
  object.quaternion.copy(tmpQuat.set(q[0], q[1], q[2], q[3]));
}
