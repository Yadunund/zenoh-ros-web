// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Color, ConeGeometry, CylinderGeometry, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from "three";
import { createViewer, MeshLoader, RobotModelDisplay, TfBuffer, type CreatedViewer, type Viewer, type ViewOptions } from "zenoh-ros-web/viz";
import { CELL_BOUNDS, Fixtures } from "./fixtures";
import { fit } from "./framing";
import { C, SEARCH_LIMIT } from "./model";
import type { Cycle } from "./store";
import { COLORS } from "./surface";
import { Trail } from "./trail";

const BASE = "panda_link0";
/** Where the tool camera looks: beside the tool, so that the hand stays clear of the sentence over the canvas. */
const TOOL_VIEW = "tool_view";
const TOOL_YAW = 0.35;
const BESIDE = 0.1;
const PACKAGE = "moveit_resources_panda_description";
const JOINTS = [1, 2, 3, 4, 5, 6, 7].map((i) => `panda_joint${i}`).concat("panda_finger_joint1", "panda_finger_joint2");
/** Length of the force arrow per newton, by camera. */
const METRES_PER_NEWTON = { cell: 0.004, tool: 0.0014, free: 0.0025 };

export type Shot = "cell" | "tool" | "free";

/** A joint state message filled from a buffer row. */
function jointState(): Parameters<RobotModelDisplay["feedJointState"]>[0] {
  return { header: { stamp: { sec: 0, nanosec: 0 }, frame_id: BASE }, name: JOINTS, position: new Float64Array(9), velocity: new Float64Array(0), effort: new Float64Array(0) };
}

/**
 * The 3D cell, drawn from buffer rows only: the viewer has no ROS node. The robot is the library's robot model in joint-states
 * mode; the tool is a static TF edge that is replaced each frame, so the camera can follow it at any time in the past.
 */
export class CellScene {
  onShot: (shot: Shot) => void = () => undefined;
  readonly errors: string[] = [];
  private readonly tf = new TfBuffer();
  private readonly meshes = new MeshLoader();
  private readonly options = { mode: "joint-states" as const, topic: null, packageUrls: { [PACKAGE]: `/share/${PACKAGE}` }, meshLoader: this.meshes };
  private readonly robot = new RobotModelDisplay(this.options);
  private readonly ghost = new RobotModelDisplay({ ...this.options, alpha: 0.22 });
  private readonly message = jointState();
  private readonly ghostMessage = jointState();
  private readonly fixtures = new Fixtures();
  private readonly trail = new Trail();
  private readonly arrow = new Group();
  private readonly arrowMaterial = new MeshBasicMaterial({ depthTest: false, transparent: true });
  private readonly shaft = new Mesh(new CylinderGeometry(0.0045, 0.0045, 1, 16).translate(0, 0.5, 0), this.arrowMaterial);
  private readonly head = new Mesh(new ConeGeometry(0.012, 0.03, 20).translate(0, 0.015, 0), this.arrowMaterial);
  private readonly tip = new Vector3();
  private readonly direction = new Vector3();
  private readonly turn = new Quaternion();
  private viewer: CreatedViewer | null = null;
  private loaded = false;
  private shot: Shot = "cell";

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly label: HTMLElement,
    private readonly caption: HTMLElement,
  ) {}

  private get local(): Viewer {
    return this.viewer?.local as Viewer;
  }

  async open(): Promise<void> {
    this.viewer = await createViewer({
      canvas: this.canvas, mode: "main", fixedFrame: BASE, tf: this.tf, view: this.cellView(),
      onFollowChange: () => this.setShot("free"),
      onError: (e) => {
        const message = e instanceof Error ? e.message : String(e);
        this.errors.push(message);
        console.error(message);
      },
    });
    this.local.add(this.robot);
    this.local.add(this.ghost);
    const sun = new DirectionalLight(0xffffff, 1.6);
    sun.position.set(0.5, 0.3, 1.5);
    this.arrow.add(this.shaft, this.head);
    this.shaft.renderOrder = this.head.renderOrder = 10;
    this.local.scene.add(new HemisphereLight(0xffffff, 0x99a39a, 2), sun, this.fixtures.group, this.trail.ahead, this.trail.done, this.arrow);
    this.recolor();
    new ResizeObserver(() => {
      if (this.shot === "cell") this.viewer?.setView(this.cellView());
    }).observe(this.canvas);
  }

  describe(urdf: string): void {
    if (this.loaded || !this.viewer) return;
    this.loaded = true;
    this.robot.load(urdf);
    this.ghost.load(urdf);
  }

  recolor(): void {
    if (!this.viewer) return;
    this.local.scene.background = new Color(COLORS.panel);
    this.fixtures.recolor();
    this.trail.recolor(COLORS.blue, COLORS.soft);
    this.viewer.requestRender();
  }

  /** The whole cell. The margins leave the corners free for the sentence and the buttons over the canvas. */
  private cellView(): ViewOptions {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    return fit(CELL_BOUNDS, 0.62, 0.42, w, h, w < 600 ? [0.03, 0.03, 0.03, 0.03] : [0.05, 0.05, 0.04, 0.05]);
  }

  setShot(shot: Shot): void {
    this.shot = shot;
    if (shot === "cell") this.viewer?.setView(this.cellView());
    if (shot === "tool") this.viewer?.setView({ mode: "orbit", yaw: TOOL_YAW, pitch: 0.3, distance: 0.5, follow: { frame: TOOL_VIEW } });
    this.onShot(shot);
  }

  /** Puts the scene at one moment. `now` is the newest live row while the past is shown, for the ghost; null otherwise. */
  show(cycle: Cycle, t: number, sample: Float32Array, now: Float32Array | null, stale: boolean): void {
    if (!this.viewer) return;
    const beside = this.canvas.clientWidth < 600 ? 0 : BESIDE;
    this.tf.setTransform(BASE, TOOL_VIEW, 0, { x: (sample[C.tx] ?? 0) + beside * Math.sin(TOOL_YAW), y: (sample[C.ty] ?? 0) - beside * Math.cos(TOOL_YAW), z: sample[C.tz] ?? 0 }, { x: 0, y: 0, z: 0, w: 1 }, true);
    this.pose(this.robot, this.message, sample);
    const ghostRoot = this.ghost.linkObject(BASE)?.parent;
    const ghostly = now !== null && this.shot !== "tool";
    if (ghostRoot) ghostRoot.visible = ghostly;
    this.caption.hidden = !ghostly;
    if (now) this.pose(this.ghost, this.ghostMessage, now);
    this.canvas.classList.toggle("stale", stale);
    this.fixtures.place(cycle, sample);
    this.trail.show(cycle, t);
    this.force(sample);
    this.viewer.requestRender();
  }

  private pose(robot: RobotModelDisplay, message: ReturnType<typeof jointState>, sample: Float32Array): void {
    const p = message.position as Float64Array;
    for (let i = 0; i < 7; i++) p[i] = sample[C.q1 + i] ?? 0;
    p[7] = p[8] = sample[C.finger] ?? 0;
    robot.feedJointState(message);
  }

  /** The force the housing puts on the part, from the foot of the part. */
  private force(sample: Float32Array): void {
    const f = this.direction.set(sample[C.fx] ?? 0, sample[C.fy] ?? 0, sample[C.fz] ?? 0);
    const n = f.length();
    const shown = n > 4.5;
    this.arrow.visible = shown;
    this.label.hidden = !shown;
    if (!shown) return;
    f.divideScalar(n);
    this.arrow.position.set(sample[C.tx] ?? 0, sample[C.ty] ?? 0, (sample[C.tz] ?? 0) - 0.05);
    this.arrow.quaternion.copy(this.turn.setFromUnitVectors(this.arrow.up.set(0, 1, 0), f));
    const length = n * METRES_PER_NEWTON[this.shot];
    const thick = this.shot === "tool" ? 0.55 : 1;
    this.shaft.scale.x = this.shaft.scale.z = thick;
    this.head.scale.setScalar(thick);
    this.shaft.scale.y = length;
    this.head.position.y = length;
    const over = (sample[C.fz] ?? 0) > SEARCH_LIMIT;
    this.arrowMaterial.color.set(over ? COLORS.red : COLORS.blue);
    this.tip.copy(this.arrow.position).addScaledVector(f, length + 0.03 * thick).project(this.local.camera);
    const x = ((this.tip.x + 1) / 2) * this.canvas.clientWidth;
    const y = ((1 - this.tip.y) / 2) * this.canvas.clientHeight;
    const side = Math.hypot(sample[C.fx] ?? 0, sample[C.fy] ?? 0);
    this.label.textContent = `${(sample[C.fz] ?? 0).toFixed(0)} N axial${side > 4 ? `, ${side.toFixed(0)} N side` : ""}`;
    this.label.classList.toggle("over", over);
    this.label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(10px, -50%)`;
  }
}
