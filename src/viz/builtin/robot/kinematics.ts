// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Forward kinematics of a URDF robot from joint positions: the pose of every link in the frame of
// the root link. Revolute and continuous joints turn about their axis, prismatic joints slide along
// it, fixed joints do nothing, and a joint that mimics another takes `multiplier * value + offset`
// of it. Floating and planar joints are held at their origin. Solving allocates nothing.

import type { UrdfJoint, UrdfRobot, UrdfOrigin } from "./urdf.js";

/** Components of the pose of link `i`, in `poses`: `[x, y, z, qx, qy, qz, qw]` at offset `i * 7`. */
export const POSE_STRIDE = 7;

/** The quaternion of fixed-axis roll, pitch, yaw (URDF's `rpy`: `Rz(yaw) Ry(pitch) Rx(roll)`), as `[x, y, z, w]`. */
export function quaternionFromRpy(rpy: readonly [number, number, number]): [number, number, number, number] {
  const cr = Math.cos(rpy[0] / 2);
  const sr = Math.sin(rpy[0] / 2);
  const cp = Math.cos(rpy[1] / 2);
  const sp = Math.sin(rpy[1] / 2);
  const cy = Math.cos(rpy[2] / 2);
  const sy = Math.sin(rpy[2] / 2);
  return [sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy];
}

/** Forward kinematics of a URDF robot: it solves the pose of every link from joint positions, honouring mimic joints. */
export class RobotKinematics {
  /** Link names in solving order (the root first). */
  readonly linkNames: string[];
  /** The joints that move something, in solving order; `values` is indexed alike. */
  readonly joints: UrdfJoint[];
  /** Joint index by name, over every non-fixed joint. */
  readonly jointIndex = new Map<string, number>();
  /** The joint position per joint, as set by `set`. */
  readonly values: Float64Array;
  /** The pose of every link in the root link's frame (`POSE_STRIDE` numbers per link, in `linkNames` order). */
  readonly poses: Float64Array;
  /** Link index (in `linkNames`) that each joint moves. */
  readonly childOf: Int32Array;
  private readonly parentLink: Int32Array;
  private readonly originPose: Float64Array;
  private readonly mimicOf: Int32Array;
  private readonly mimicMultiplier: Float64Array;
  private readonly mimicOffset: Float64Array;
  private readonly effective: Float64Array;
  private readonly axis: Float64Array;

  /** Builds the solving order of a robot's links and joints. */
  constructor(robot: UrdfRobot) {
    const byParent = new Map<string, UrdfJoint[]>();
    for (const j of robot.joints) {
      const list = byParent.get(j.parent);
      if (list) list.push(j);
      else byParent.set(j.parent, [j]);
    }
    const order: UrdfJoint[] = [];
    const names = [robot.rootLink];
    const visited = new Set(names);
    for (let head = 0; head < names.length; head++) {
      for (const j of byParent.get(names[head] as string) ?? []) {
        if (visited.has(j.child)) continue;
        visited.add(j.child);
        names.push(j.child);
        order.push(j);
      }
    }
    this.linkNames = names;
    this.joints = order;
    const linkOf = new Map(names.map((n, i) => [n, i]));
    const n = order.length;
    this.values = new Float64Array(n);
    this.effective = new Float64Array(n);
    this.poses = new Float64Array(names.length * POSE_STRIDE);
    this.childOf = new Int32Array(n);
    this.parentLink = new Int32Array(n);
    this.originPose = new Float64Array(n * POSE_STRIDE);
    this.mimicOf = new Int32Array(n).fill(-1);
    this.mimicMultiplier = new Float64Array(n);
    this.mimicOffset = new Float64Array(n);
    this.axis = new Float64Array(n * 3);
    order.forEach((j, i) => {
      this.jointIndex.set(j.name, i);
      this.childOf[i] = linkOf.get(j.child) as number;
      this.parentLink[i] = linkOf.get(j.parent) as number;
      this.setOrigin(i, j.origin);
      this.axis.set(j.axis, i * 3);
    });
    order.forEach((j, i) => {
      if (j.mimic) {
        const target = this.jointIndex.get(j.mimic.joint);
        if (target !== undefined) {
          this.mimicOf[i] = target;
          this.mimicMultiplier[i] = j.mimic.multiplier;
          this.mimicOffset[i] = j.mimic.offset;
        }
      }
    });
    this.poses.set([0, 0, 0, 0, 0, 0, 1], 0);
    this.solve();
  }

  private setOrigin(i: number, o: UrdfOrigin): void {
    const q = quaternionFromRpy(o.rpy);
    this.originPose.set([o.xyz[0], o.xyz[1], o.xyz[2], q[0], q[1], q[2], q[3]], i * POSE_STRIDE);
  }

  /** Sets the position of the joint with this name; false when the robot has no such joint. */
  set(name: string, value: number): boolean {
    const i = this.jointIndex.get(name);
    if (i === undefined) return false;
    this.values[i] = value;
    return true;
  }

  /** Computes `poses` from `values`. */
  solve(): void {
    const poses = this.poses;
    const eff = this.effective;
    const n = this.joints.length;
    for (let i = 0; i < n; i++) eff[i] = this.values[i] as number;
    for (let i = 0; i < n; i++) {
      const m = this.mimicOf[i] as number;
      if (m >= 0) eff[i] = (this.mimicMultiplier[i] as number) * (this.values[m] as number) + (this.mimicOffset[i] as number);
    }
    for (let i = 0; i < n; i++) {
      const joint = this.joints[i] as UrdfJoint;
      const p = (this.parentLink[i] as number) * POSE_STRIDE;
      const c = (this.childOf[i] as number) * POSE_STRIDE;
      const o = i * POSE_STRIDE;
      // child = parent * origin
      const px = poses[p] as number;
      const py = poses[p + 1] as number;
      const pz = poses[p + 2] as number;
      const qx = poses[p + 3] as number;
      const qy = poses[p + 4] as number;
      const qz = poses[p + 5] as number;
      const qw = poses[p + 6] as number;
      const ox = this.originPose[o] as number;
      const oy = this.originPose[o + 1] as number;
      const oz = this.originPose[o + 2] as number;
      let tx = px + rotX(qx, qy, qz, qw, ox, oy, oz);
      let ty = py + rotY(qx, qy, qz, qw, ox, oy, oz);
      let tz = pz + rotZ(qx, qy, qz, qw, ox, oy, oz);
      const oax = this.originPose[o + 3] as number;
      const oay = this.originPose[o + 4] as number;
      const oaz = this.originPose[o + 5] as number;
      const oaw = this.originPose[o + 6] as number;
      let rx = qw * oax + qx * oaw + qy * oaz - qz * oay;
      let ry = qw * oay - qx * oaz + qy * oaw + qz * oax;
      let rz = qw * oaz + qx * oay - qy * oax + qz * oaw;
      let rw = qw * oaw - qx * oax - qy * oay - qz * oaz;
      const value = eff[i] as number;
      const t = joint.type;
      if (t === "revolute" || t === "continuous") {
        const s = Math.sin(value / 2);
        const ax = (this.axis[i * 3] as number) * s;
        const ay = (this.axis[i * 3 + 1] as number) * s;
        const az = (this.axis[i * 3 + 2] as number) * s;
        const aw = Math.cos(value / 2);
        const nx = rw * ax + rx * aw + ry * az - rz * ay;
        const ny = rw * ay - rx * az + ry * aw + rz * ax;
        const nz = rw * az + rx * ay - ry * ax + rz * aw;
        const nw = rw * aw - rx * ax - ry * ay - rz * az;
        rx = nx;
        ry = ny;
        rz = nz;
        rw = nw;
      } else if (t === "prismatic") {
        const dx = (this.axis[i * 3] as number) * value;
        const dy = (this.axis[i * 3 + 1] as number) * value;
        const dz = (this.axis[i * 3 + 2] as number) * value;
        tx += rotX(rx, ry, rz, rw, dx, dy, dz);
        ty += rotY(rx, ry, rz, rw, dx, dy, dz);
        tz += rotZ(rx, ry, rz, rw, dx, dy, dz);
      }
      poses[c] = tx;
      poses[c + 1] = ty;
      poses[c + 2] = tz;
      poses[c + 3] = rx;
      poses[c + 4] = ry;
      poses[c + 5] = rz;
      poses[c + 6] = rw;
    }
  }

  /** The index of a link in `linkNames`, or -1. */
  linkIndex(name: string): number {
    return this.linkNames.indexOf(name);
  }
}

// The components of the vector (vx, vy, vz) rotated by the unit quaternion (qx, qy, qz, qw).
function rotX(qx: number, qy: number, qz: number, qw: number, vx: number, vy: number, vz: number): number {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return vx + qw * tx + (qy * tz - qz * ty);
}

function rotY(qx: number, qy: number, qz: number, qw: number, vx: number, vy: number, vz: number): number {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return vy + qw * ty + (qz * tx - qx * tz);
}

function rotZ(qx: number, qy: number, qz: number, qw: number, vx: number, vy: number, vz: number): number {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return vz + qw * tz + (qx * ty - qy * tx);
}
