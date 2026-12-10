// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Picking: what is under a pixel. Displays whose geometry the raycaster can read (meshes, instanced
// solids) are hit through three's `Raycaster` and describe the intersection themselves; displays that
// draw points from raw buffers (point clouds, laser scans) test their own data against the ray or a
// screen-space box. `DisplayHost.pick` and `pickBox` combine both and attribute each hit to a display.

import type { Intersection, Matrix4, Object3D, Ray, Raycaster, Vector3 } from "three";

/** A point in the fixed frame, in metres. */
export interface PickPoint {
  /** Metres, in the fixed frame. */
  x: number;
  /** Metres, in the fixed frame. */
  y: number;
  /** Metres, in the fixed frame. */
  z: number;
}

/** A pose: a position in metres and a unit quaternion. */
export interface PickPose {
  /** The position. */
  position: PickPoint;
  /** The orientation. */
  orientation: {
    /** Quaternion x. */
    x: number;
    /** Quaternion y. */
    y: number;
    /** Quaternion z. */
    z: number;
    /** Quaternion w. */
    w: number;
  };
}

/** What a display reports about the thing that was hit; `kind` says which. Plain data, so it crosses from a Worker as is. */
export type PickDetails =
  | {
      /** A point of a `point-cloud` display. */
      kind: "point-cloud";
      /** The index of the point in its message. */
      index: number;
      /** The numeric fields of the point by name. With a `decay` above zero: `x`, `y` and `z` in the fixed frame and the colour value as `value`. */
      fields: Record<string, number>;
    }
  | {
      /** A beam of a `laser-scan` display. */
      kind: "laser-scan";
      /** The index of the beam. */
      index: number;
      /** The measured range in metres. */
      range: number;
      /** The beam's angle in the scan frame, radians. */
      angle: number;
      /** The beam's intensity, when the scan has intensities. */
      intensity?: number;
    }
  | {
      /** A marker of a `marker` or `marker-array` display. */
      kind: "marker";
      /** The marker's namespace. */
      ns: string;
      /** The marker's id. */
      id: number;
      /** The marker's `type` (`MarkerType`). */
      markerType: number;
    }
  | {
      /** A control of an `interactive-markers` display. */
      kind: "interactive-marker";
      /** The interactive marker's name. */
      marker: string;
      /** The control's name. */
      control: string;
      /** The control's `interaction_mode`. */
      interactionMode: number;
    }
  | {
      /** A cell of a `map` display. */
      kind: "map";
      /** The cell's column. */
      column: number;
      /** The cell's row. */
      row: number;
      /** The occupancy value of the cell: 0 to 100, or -1 for unknown. */
      value: number;
    }
  | {
      /** A pose of a `pose`, `pose-array`, `pose-covariance` or `odometry` display. */
      kind: "pose";
      /** The index of the pose in its message or in the display's history; 0 for a single pose. */
      index: number;
      /** The pose in the display's frame. */
      pose: PickPose;
    }
  | {
      /** A frame of a `tf` display. */
      kind: "tf-frame";
      /** The frame's name. */
      frame: string;
    };

/** What a display returns for a ray or a box. */
export interface DisplayPick {
  /** The distance of the hit from the ray's origin, for ordering hits. */
  distance: number;
  /** The hit in the fixed frame. */
  point: PickPoint;
  /** The frame the hit's data is expressed in; default the display's frame, or the fixed frame. */
  frame?: string;
  /** What was hit. */
  details: PickDetails;
}

/** One hit of `Viewer.pick`, and the elements of a select event. */
export interface PickHit extends PickPoint {
  /** The distance from the camera ray's origin. */
  distance: number;
  /** The id the host gave the display that was hit; null for scene content no display owns. */
  displayId: number | null;
  /** The registered type name of the display; null with `displayId`. */
  displayType: string | null;
  /** The topic the display is subscribed to; null for none. */
  topic: string | null;
  /** The frame the hit's data is expressed in (the fixed frame for content placed in it). */
  frame: string;
  /** What was hit, per display type; null where the display cannot say. */
  details: PickDetails | null;
}

/** The result of a box pick. */
export interface BoxPickResult {
  /** The hits, at most the requested limit. */
  hits: PickHit[];
  /** The number of things in the box, which can exceed `hits`. */
  total: number;
}

/** A screen-space box with the camera that projects into it. */
export interface BoxQuery {
  /** Maps the fixed frame to clip space (projection times view). */
  viewProjection: Matrix4;
  /** The canvas width in CSS pixels. */
  width: number;
  /** The canvas height in CSS pixels. */
  height: number;
  /** Left edge in CSS pixels. */
  x0: number;
  /** Top edge in CSS pixels. */
  y0: number;
  /** Right edge in CSS pixels. */
  x1: number;
  /** Bottom edge in CSS pixels. */
  y1: number;
  /** The most hits a display returns. */
  limit: number;
}

/** What a display that tests its own data returns for a box. */
export interface DisplayBoxPick {
  /** The hits, at most `BoxQuery.limit`. */
  hits: DisplayPick[];
  /** The number of points in the box. */
  total: number;
}

/** Tests points against a ray: the distance along the ray of a point within `threshold` of it, or -1. */
export class RayTester {
  private readonly ox: number;
  private readonly oy: number;
  private readonly oz: number;
  private readonly dx: number;
  private readonly dy: number;
  private readonly dz: number;
  private readonly t2: number;

  /** Tests against `ray` (unit direction) within `threshold` metres. */
  constructor(ray: Ray, threshold: number) {
    this.ox = ray.origin.x;
    this.oy = ray.origin.y;
    this.oz = ray.origin.z;
    this.dx = ray.direction.x;
    this.dy = ray.direction.y;
    this.dz = ray.direction.z;
    this.t2 = threshold * threshold;
  }

  /** The distance along the ray of the point (x, y, z) when it lies in front of the origin and within the threshold of the ray, else -1. */
  test(x: number, y: number, z: number): number {
    const vx = x - this.ox;
    const vy = y - this.oy;
    const vz = z - this.oz;
    const t = vx * this.dx + vy * this.dy + vz * this.dz;
    if (!(t >= 0)) return -1;
    const perp = vx * vx + vy * vy + vz * vz - t * t;
    return perp <= this.t2 ? t : -1;
  }
}

/** Tests points against a screen-space box. */
export class BoxTester {
  private readonly e: Float32Array | number[];
  private readonly nx0: number;
  private readonly nx1: number;
  private readonly ny0: number;
  private readonly ny1: number;

  /** Prepares the test for `query`. */
  constructor(query: BoxQuery) {
    this.e = query.viewProjection.elements;
    const toX = (px: number): number => (px / query.width) * 2 - 1;
    const toY = (py: number): number => 1 - (py / query.height) * 2;
    this.nx0 = Math.min(toX(query.x0), toX(query.x1));
    this.nx1 = Math.max(toX(query.x0), toX(query.x1));
    this.ny0 = Math.min(toY(query.y0), toY(query.y1));
    this.ny1 = Math.max(toY(query.y0), toY(query.y1));
  }

  /** Whether the point (x, y, z) of the fixed frame is in front of the camera and projects into the box. */
  test(x: number, y: number, z: number): boolean {
    const e = this.e;
    const w = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
    if (!(w > 0)) return false;
    const nx = (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / w;
    if (nx < this.nx0 || nx > this.nx1) return false;
    const ny = (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / w;
    if (ny < this.ny0 || ny > this.ny1) return false;
    const nz = (e[2]! * x + e[6]! * y + e[10]! * z + e[14]!) / w;
    return nz >= -1 && nz <= 1;
  }
}

/**
 * Casts the ray of `raycaster` at the visible meshes and point objects with a `position` attribute under
 * `root` and returns every intersection, nearest first. Lines, sprites, everything under an invisible
 * object and objects flagged `userData.pickable === false` are skipped.
 */
export function pickIntersections(root: Object3D, raycaster: Raycaster): Intersection[] {
  const hits: Intersection[] = [];
  const visit = (o: Object3D): void => {
    if (!o.visible || o.userData["pickable"] === false) return;
    const kind = o as { isMesh?: boolean; isPoints?: boolean; geometry?: { attributes?: Record<string, unknown> } };
    if ((kind.isMesh || kind.isPoints) && kind.geometry?.attributes?.["position"] !== undefined) {
      try {
        o.raycast(raycaster, hits);
      } catch {
        // A mesh whose geometry the CPU cannot read cannot be picked.
      }
    }
    for (const child of o.children) visit(child);
  };
  visit(root);
  hits.sort((a, b) => a.distance - b.distance);
  return hits;
}

/**
 * Casts the ray of `raycaster` at the visible meshes and point objects under `root` and puts the
 * nearest hit into `out`. Returns `out`, or null where nothing is hit.
 */
export function pickScene(root: Object3D, raycaster: Raycaster, out: Vector3): Vector3 | null {
  const nearest = pickIntersections(root, raycaster)[0];
  return nearest ? out.copy(nearest.point) : null;
}
