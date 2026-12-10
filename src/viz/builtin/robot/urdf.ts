// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A URDF parser: links with their visual geometry and materials, and joints with their origin,
// axis, limits and mimic. `<xacro:...>` is not expanded; a description has to be plain URDF (what
// robot_state_publisher takes). Link names and joint names are kept as written.

import { parseXml, type XmlElement } from "./xml.js";

export type Vec3 = [number, number, number];

/** A pose as URDF writes it: a translation and fixed-axis roll, pitch, yaw (radians). */
export interface UrdfOrigin {
  /** The translation in metres. */
  xyz: Vec3;
  /** Fixed-axis roll, pitch and yaw in radians. */
  rpy: Vec3;
}

/** The geometry of a visual. */
export type UrdfGeometry =
  | {
      /** A box. */
      type: "box";
      /** The side lengths along x, y and z in metres. */
      size: Vec3;
    }
  | {
      /** A cylinder along z. */
      type: "cylinder";
      /** The radius in metres. */
      radius: number;
      /** The length in metres. */
      length: number;
    }
  | {
      /** A sphere. */
      type: "sphere";
      /** The radius in metres. */
      radius: number;
    }
  | {
      /** A mesh file. */
      type: "mesh";
      /** The mesh URI as written in the URDF. */
      filename: string;
      /** The scale along x, y and z. */
      scale: Vec3;
    };

/** The material of a visual. */
export interface UrdfMaterial {
  /** The material name; null when it has none. */
  name: string | null;
  /** Red, green, blue and alpha in [0, 1]; null when the material only names one that is defined elsewhere. */
  rgba: [number, number, number, number] | null;
}

/** A visual element of a link. */
export interface UrdfVisual {
  /** The pose of the visual in the link's frame. */
  origin: UrdfOrigin;
  /** The geometry. */
  geometry: UrdfGeometry;
  /** The material; null when none is given. */
  material: UrdfMaterial | null;
}

/** A link of a URDF robot. */
export interface UrdfLink {
  /** The link name. */
  name: string;
  /** The visual elements of the link. */
  visuals: UrdfVisual[];
}

/** The type of a joint. */
export type JointType = "revolute" | "continuous" | "prismatic" | "fixed" | "floating" | "planar";

/** A joint of a URDF robot. */
export interface UrdfJoint {
  /** The joint name. */
  name: string;
  /** The joint type. */
  type: JointType;
  /** The name of the parent link. */
  parent: string;
  /** The name of the child link. */
  child: string;
  /** The pose of the joint's frame in the parent link's frame. */
  origin: UrdfOrigin;
  /** The unit axis in the joint's own frame (the child link's frame). */
  axis: Vec3;
  /** The lower position limit in radians or metres. */
  lower: number;
  /** The upper position limit in radians or metres. */
  upper: number;
  /** The effort limit; 0 when none is declared. */
  effortLimit: number;
  /** The joint this one mimics; null when it mimics none. */
  mimic: {
    /** The joint whose position is followed. */
    joint: string;
    /** This joint's position is `multiplier` times the followed joint's plus `offset`. */
    multiplier: number;
    /** See `multiplier`. */
    offset: number;
  } | null;
}

/** A parsed URDF robot. */
export interface UrdfRobot {
  /** The robot name. */
  name: string;
  /** The links by name. */
  links: Map<string, UrdfLink>;
  /** The joints in document order. */
  joints: UrdfJoint[];
  /** The link that is no joint's child. */
  rootLink: string;
}

const JOINT_TYPES = new Set<string>(["revolute", "continuous", "prismatic", "fixed", "floating", "planar"]);

function numbers(text: string, count: number, fallback: number[]): number[] {
  const parts = text.trim().split(/\s+/).filter((s) => s !== "").map(Number);
  if (parts.length === 0) return fallback;
  if (parts.length < count || parts.some((p) => !Number.isFinite(p))) throw new Error(`URDF: expected ${count} numbers, got "${text}"`);
  return parts.slice(0, count);
}

function origin(e: XmlElement | undefined): UrdfOrigin {
  return {
    xyz: numbers(e?.getAttribute("xyz") ?? "", 3, [0, 0, 0]) as Vec3,
    rpy: numbers(e?.getAttribute("rpy") ?? "", 3, [0, 0, 0]) as Vec3,
  };
}

function first(e: XmlElement, name: string): XmlElement | undefined {
  return e.children.find((c) => c.nodeName === name);
}

function number(text: string, fallback: number): number {
  if (text === "") return fallback;
  const v = Number(text);
  if (!Number.isFinite(v)) throw new Error(`URDF: "${text}" is not a number`);
  return v;
}

function parseMaterial(e: XmlElement): UrdfMaterial {
  const color = first(e, "color");
  const rgba = color ? (numbers(color.getAttribute("rgba"), 4, [0.5, 0.5, 0.5, 1]) as [number, number, number, number]) : null;
  return { name: e.getAttribute("name") || null, rgba };
}

function parseGeometry(e: XmlElement): UrdfGeometry | null {
  const g = e.children[0];
  if (!g) return null;
  switch (g.nodeName) {
    case "box":
      return { type: "box", size: numbers(g.getAttribute("size"), 3, [1, 1, 1]) as Vec3 };
    case "cylinder":
      return { type: "cylinder", radius: number(g.getAttribute("radius"), 1), length: number(g.getAttribute("length"), 1) };
    case "sphere":
      return { type: "sphere", radius: number(g.getAttribute("radius"), 1) };
    case "mesh": {
      const scale = g.getAttribute("scale");
      const s = scale === "" ? [1, 1, 1] : numbers(scale, scale.trim().split(/\s+/).length === 1 ? 1 : 3, [1, 1, 1]);
      return { type: "mesh", filename: g.getAttribute("filename"), scale: (s.length === 1 ? [s[0], s[0], s[0]] : s) as Vec3 };
    }
    default:
      return null;
  }
}

/** Parses URDF text. Throws when it is not XML, has no `<robot>`, or has no link without a parent. */
export function parseUrdf(text: string): UrdfRobot {
  const doc = parseXml(text);
  const root = doc.documentElement;
  if (!root || root.nodeName !== "robot") throw new Error("URDF: the root element is not <robot>");
  const materials = new Map<string, UrdfMaterial>();
  for (const m of root.children) if (m.nodeName === "material" && m.getAttribute("name") !== "") materials.set(m.getAttribute("name"), parseMaterial(m));
  const links = new Map<string, UrdfLink>();
  const joints: UrdfJoint[] = [];
  for (const e of root.children) {
    if (e.nodeName === "link") {
      const name = e.getAttribute("name");
      if (name === "") throw new Error("URDF: a link without a name");
      const visuals: UrdfVisual[] = [];
      for (const v of e.children) {
        if (v.nodeName !== "visual") continue;
        const geometryElement = first(v, "geometry");
        const geometry = geometryElement ? parseGeometry(geometryElement) : null;
        if (!geometry) continue;
        const materialElement = first(v, "material");
        let material: UrdfMaterial | null = null;
        if (materialElement) {
          material = parseMaterial(materialElement);
          if (material.rgba === null && material.name !== null) material = materials.get(material.name) ?? material;
        }
        visuals.push({ origin: origin(first(v, "origin")), geometry, material });
      }
      links.set(name, { name, visuals });
    } else if (e.nodeName === "joint") {
      const type = e.getAttribute("type");
      if (!JOINT_TYPES.has(type)) throw new Error(`URDF: joint "${e.getAttribute("name")}" has the unknown type "${type}"`);
      const parent = first(e, "parent")?.getAttribute("link") ?? "";
      const child = first(e, "child")?.getAttribute("link") ?? "";
      if (parent === "" || child === "") throw new Error(`URDF: joint "${e.getAttribute("name")}" needs a parent and a child link`);
      const axis = numbers(first(e, "axis")?.getAttribute("xyz") ?? "", 3, [1, 0, 0]) as Vec3;
      const norm = Math.hypot(axis[0], axis[1], axis[2]);
      const unit: Vec3 = norm > 0 ? [axis[0] / norm, axis[1] / norm, axis[2] / norm] : [1, 0, 0];
      const limit = first(e, "limit");
      const mimic = first(e, "mimic");
      joints.push({
        name: e.getAttribute("name"),
        type: type as JointType,
        parent,
        child,
        origin: origin(first(e, "origin")),
        axis: unit,
        lower: number(limit?.getAttribute("lower") ?? "", 0),
        upper: number(limit?.getAttribute("upper") ?? "", 0),
        effortLimit: number(limit?.getAttribute("effort") ?? "", 0),
        mimic: mimic ? { joint: mimic.getAttribute("joint"), multiplier: number(mimic.getAttribute("multiplier"), 1), offset: number(mimic.getAttribute("offset"), 0) } : null,
      });
    }
  }
  const children = new Set(joints.map((j) => j.child));
  const rootLink = [...links.keys()].find((n) => !children.has(n));
  if (rootLink === undefined) throw new Error("URDF: every link is the child of a joint");
  for (const j of joints) if (!links.has(j.parent) || !links.has(j.child)) throw new Error(`URDF: joint "${j.name}" refers to a link that is not defined`);
  return { name: root.getAttribute("name"), links, joints, rootLink };
}
