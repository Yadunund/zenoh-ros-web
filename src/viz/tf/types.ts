// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** A translation: any object with numeric `x`, `y` and `z`. */
export interface Vector3Like {
  /** Metres along x. */
  x: number;
  /** Metres along y. */
  y: number;
  /** Metres along z. */
  z: number;
}

/** A rotation as a unit quaternion. */
export interface QuaternionLike {
  /** The x component. */
  x: number;
  /** The y component. */
  y: number;
  /** The z component. */
  z: number;
  /** The scalar component. */
  w: number;
}

/**
 * A rigid transform that maps points expressed in the source frame into the target frame, valid at
 * `stamp` (seconds). `stamp` is 0 when every edge of the path is static.
 */
export interface Transform {
  /** Where the source frame's origin is in the target frame. */
  translation: Vector3Like;
  /** The source frame's orientation in the target frame. */
  rotation: QuaternionLike;
  /** The time the transform is valid at, in seconds. */
  stamp: number;
}

/** A decoded `geometry_msgs/msg/TransformStamped`. */
export interface TransformStampedLike {
  /** The time and the parent frame. */
  header: {
    /** The time the transform is valid at. */
    stamp: {
      /** Whole seconds. */
      sec: number;
      /** Nanoseconds beyond `sec`. */
      nanosec: number;
    };
    /** The parent (target) frame. */
    frame_id: string;
  };
  /** The child (source) frame. */
  child_frame_id: string;
  /** The pose of the child frame in the parent frame. */
  transform: {
    /** Where the child frame's origin is in the parent frame. */
    translation: Vector3Like;
    /** The child frame's orientation in the parent frame. */
    rotation: QuaternionLike;
  };
}

/** A decoded `tf2_msgs/msg/TFMessage`. */
export interface TfMessageLike {
  /** The transforms the message carries. */
  transforms: readonly TransformStampedLike[];
}

/** A new identity transform with stamp 0; pass it to `TfBuffer.tryLookup` and reuse it to look transforms up without allocating. */
export function createTransform(): Transform {
  return { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, stamp: 0 };
}

/** Seconds since the epoch of a ROS `builtin_interfaces/msg/Time`. */
export function stampToSeconds(stamp: { sec: number; nanosec: number }): number {
  return stamp.sec + stamp.nanosec * 1e-9;
}
