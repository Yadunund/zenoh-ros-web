// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Waypoints of the Nav2 panel: planar poses, their messages, the markers the panel publishes on
// `/waypoints`, and the YAML file the panel saves and loads. The file is the one nav2_panel.cpp writes:
//
//   waypoints:
//     waypoint0:
//       pose: [x, y, z]
//       orientation: [w, x, y, z]
//
// Sequences may be written in flow (`[1, 2, 3]`) or block (`- 1`) style.

/** A goal of the panel: a position in a frame and a heading. */
export interface PlanarPose {
  /** The frame of the pose. */
  frameId: string;
  /** Metres. */
  x: number;
  /** Metres. */
  y: number;
  /** Radians about z. */
  yaw: number;
}

/** A unit quaternion. */
export interface Quaternion {
  /** x */
  x: number;
  /** y */
  y: number;
  /** z */
  z: number;
  /** w */
  w: number;
}

/** The quaternion of a rotation of `yaw` radians about z (`orientationAroundZAxis`). */
export function quaternionOfYaw(yaw: number): Quaternion {
  return { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) };
}

/** The yaw of a quaternion (the z angle of its roll, pitch, yaw decomposition). */
export function yawOf(q: Quaternion): number {
  return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
}

/** A `geometry_msgs/PoseStamped` as the publishers and action clients take it. */
export interface PoseStampedMessage {
  /** The header. */
  header: {
    /** The time. */
    stamp: {
      /** Whole seconds. */
      sec: number;
      /** Nanoseconds beyond `sec`. */
      nanosec: number;
    };
    /** The frame. */
    frame_id: string;
  };
  /** The pose. */
  pose: {
    /** Metres. */
    position: {
      /** x */
      x: number;
      /** y */
      y: number;
      /** z */
      z: number;
    };
    /** The orientation. */
    orientation: Quaternion;
  };
}

/** A `geometry_msgs/PoseStamped` of a planar pose, stamped `stamp`. */
export function poseStampedOf(p: PlanarPose, stamp: { sec: number; nanosec: number } = { sec: 0, nanosec: 0 }): PoseStampedMessage {
  return { header: { stamp, frame_id: p.frameId }, pose: { position: { x: p.x, y: p.y, z: 0 }, orientation: quaternionOfYaw(p.yaw) } };
}

/** `visualization_msgs/Marker` values the markers use. */
const ARROW = 0;
const SPHERE = 2;
const TEXT_VIEW_FACING = 9;
const DELETEALL = 3;

/**
 * The two `visualization_msgs/MarkerArray` messages the panel publishes when its waypoints change: one that
 * deletes every marker, then a green arrow, a red sphere and a `wp_<n>` label per waypoint.
 */
export function waypointMarkers(poses: readonly PlanarPose[]): [Record<string, unknown>, Record<string, unknown>] {
  const clear = { markers: [{ action: DELETEALL }] };
  const markers: Record<string, unknown>[] = [];
  let id = 0;
  for (let i = 0; i < poses.length; i++) {
    const p = poses[i] as PlanarPose;
    const header = { stamp: { sec: 0, nanosec: 0 }, frame_id: p.frameId };
    const pose = { position: { x: p.x, y: p.y, z: 0 }, orientation: quaternionOfYaw(p.yaw) };
    markers.push(
      { header, id: id++, type: ARROW, action: 0, pose, scale: { x: 0.3, y: 0.05, z: 0.02 }, color: { r: 0, g: 1, b: 0, a: 1 } },
      { header, id: id++, type: SPHERE, action: 0, pose, scale: { x: 0.05, y: 0.05, z: 0.05 }, color: { r: 1, g: 0, b: 0, a: 1 } },
      { header, id: id++, type: TEXT_VIEW_FACING, action: 0, pose: { ...pose, position: { ...pose.position, z: 0.2 } }, scale: { x: 0.07, y: 0.07, z: 0.07 }, color: { r: 0, g: 1, b: 0, a: 1 }, text: `wp_${i + 1}` },
    );
  }
  return [clear, { markers }];
}

/** The YAML file of a list of waypoints, as the panel's Save writes it (z is 0). */
export function waypointsToYaml(poses: readonly PlanarPose[]): string {
  const lines = ["waypoints:"];
  poses.forEach((p, i) => {
    const q = quaternionOfYaw(p.yaw);
    lines.push(`  waypoint${i}:`, `    pose: [${p.x}, ${p.y}, 0]`, `    orientation: [${q.w}, ${q.x}, ${q.y}, ${q.z}]`);
  });
  return `${lines.join("\n")}\n`;
}

type Yaml = string | Yaml[] | { [key: string]: Yaml };

/** Parses the YAML subset of the waypoint file: block mappings, block sequences and flow sequences of scalars. */
function parseYaml(text: string): Yaml {
  const lines = text
    .split(/\r?\n/)
    .map((raw) => raw.replace(/\s+#.*$/, "").replace(/^#.*$/, ""))
    .filter((l) => l.trim() !== "" && l.trim() !== "---")
    .map((l) => ({ indent: l.length - l.trimStart().length, text: l.trim() }));
  let i = 0;
  const scalar = (s: string): Yaml => {
    const t = s.trim();
    if (t.startsWith("[") && t.endsWith("]")) {
      const inner = t.slice(1, -1).trim();
      return inner === "" ? [] : inner.split(",").map((x) => x.trim());
    }
    return t.replace(/^["']|["']$/g, "");
  };
  const block = (indent: number): Yaml => {
    const first = lines[i];
    if (!first) return "";
    if (first.text.startsWith("- ") || first.text === "-") {
      const out: Yaml[] = [];
      while (i < lines.length && (lines[i] as { indent: number }).indent === indent && (lines[i] as { text: string }).text.startsWith("-")) {
        out.push(scalar((lines[i] as { text: string }).text.slice(1)));
        i++;
      }
      return out;
    }
    const out: { [key: string]: Yaml } = {};
    while (i < lines.length && (lines[i] as { indent: number }).indent === indent) {
      const line = lines[i] as { indent: number; text: string };
      const colon = line.text.indexOf(":");
      if (colon < 0) throw new Error(`waypoints: line "${line.text}" is not "key: value"`);
      const key = line.text.slice(0, colon).trim().replace(/^["']|["']$/g, "");
      const rest = line.text.slice(colon + 1).trim();
      i++;
      if (rest !== "") out[key] = scalar(rest);
      else {
        const next = lines[i];
        // A block sequence may sit at the indent of its key.
        out[key] = next && (next.indent > indent || (next.indent === indent && next.text.startsWith("-"))) ? block(next.indent) : "";
      }
    }
    return out;
  };
  return block(lines[0]?.indent ?? 0);
}

/** The waypoints of a file in the panel's format, in file order; frames are `map`, as the panel loads them. Throws on a malformed file. */
export function waypointsFromYaml(text: string): PlanarPose[] {
  const doc = parseYaml(text);
  const list = typeof doc === "object" && !Array.isArray(doc) ? doc["waypoints"] : undefined;
  if (!list || typeof list !== "object" || Array.isArray(list)) throw new Error('waypoints: the file has no "waypoints" mapping');
  const numbers = (v: Yaml | undefined, n: number, what: string): number[] => {
    if (!Array.isArray(v) || v.length < n) throw new Error(`waypoints: ${what} must be a sequence of ${n} numbers`);
    const out = v.slice(0, n).map((x) => Number(x));
    if (out.some((x) => !Number.isFinite(x))) throw new Error(`waypoints: ${what} must be a sequence of ${n} numbers`);
    return out;
  };
  return Object.entries(list).map(([name, w]) => {
    if (typeof w !== "object" || Array.isArray(w)) throw new Error(`waypoints: ${name} must be a mapping`);
    const [x, y] = numbers(w["pose"], 3, `${name}.pose`) as [number, number];
    const [qw, qx, qy, qz] = numbers(w["orientation"], 4, `${name}.orientation`) as [number, number, number, number];
    return { frameId: "map", x, y, yaw: yawOf({ x: qx, y: qy, z: qz, w: qw }) };
  });
}
