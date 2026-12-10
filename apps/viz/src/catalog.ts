// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What the display list offers: the display types of the library's default registry, the label of
// each, and the ROS message types a topic must have to suit it (the topic picker lists the topics of
// the graph that match).

export interface CatalogEntry {
  type: string;
  label: string;
  /** Message types of a suitable topic; empty when the display has no topic of its own. */
  messageTypes: string[];
  /** The default topic, when the display has a conventional one. */
  defaultTopic?: string;
}

const msg = (pkg: string, name: string): string => `${pkg}/msg/${name}`;

export const CATALOG: readonly CatalogEntry[] = [
  { type: "grid", label: "Grid", messageTypes: [] },
  { type: "axes", label: "Axes", messageTypes: [] },
  { type: "tf", label: "TF", messageTypes: [] },
  { type: "robot-model", label: "Robot model", messageTypes: [msg("std_msgs", "String")], defaultTopic: "/robot_description" },
  { type: "effort", label: "Effort", messageTypes: [msg("std_msgs", "String")], defaultTopic: "/robot_description" },
  { type: "map", label: "Map", messageTypes: [msg("nav_msgs", "OccupancyGrid")], defaultTopic: "/map" },
  { type: "laser-scan", label: "Laser scan", messageTypes: [msg("sensor_msgs", "LaserScan")], defaultTopic: "/scan" },
  { type: "point-cloud", label: "Point cloud", messageTypes: [msg("sensor_msgs", "PointCloud2")] },
  { type: "path", label: "Path", messageTypes: [msg("nav_msgs", "Path")], defaultTopic: "/plan" },
  { type: "polygon", label: "Polygon", messageTypes: [msg("geometry_msgs", "PolygonStamped")] },
  { type: "pose", label: "Pose", messageTypes: [msg("geometry_msgs", "PoseStamped")], defaultTopic: "/goal_pose" },
  { type: "pose-array", label: "Pose array", messageTypes: [msg("geometry_msgs", "PoseArray")] },
  { type: "particle-cloud", label: "Particle cloud", messageTypes: [msg("nav2_msgs", "ParticleCloud")], defaultTopic: "/particle_cloud" },
  { type: "pose-covariance", label: "Pose with covariance", messageTypes: [msg("geometry_msgs", "PoseWithCovarianceStamped")] },
  { type: "odometry", label: "Odometry", messageTypes: [msg("nav_msgs", "Odometry")], defaultTopic: "/odom" },
  { type: "marker", label: "Marker", messageTypes: [msg("visualization_msgs", "Marker")] },
  { type: "marker-array", label: "Marker array", messageTypes: [msg("visualization_msgs", "MarkerArray")] },
  { type: "interactive-markers", label: "Interactive markers", messageTypes: [msg("visualization_msgs", "InteractiveMarkerUpdate")] },
  { type: "image", label: "Image", messageTypes: [msg("sensor_msgs", "Image")] },
  { type: "compressed-image", label: "Compressed image", messageTypes: [msg("sensor_msgs", "CompressedImage")] },
  { type: "camera", label: "Camera", messageTypes: [msg("sensor_msgs", "Image"), msg("sensor_msgs", "CompressedImage")] },
  { type: "point-stamped", label: "Point", messageTypes: [msg("geometry_msgs", "PointStamped")], defaultTopic: "/clicked_point" },
  { type: "range", label: "Range", messageTypes: [msg("sensor_msgs", "Range")] },
  { type: "wrench", label: "Wrench", messageTypes: [msg("geometry_msgs", "WrenchStamped")] },
  { type: "twist", label: "Twist", messageTypes: [msg("geometry_msgs", "TwistStamped")] },
  { type: "accel", label: "Acceleration", messageTypes: [msg("geometry_msgs", "AccelStamped")] },
  { type: "imu", label: "IMU", messageTypes: [msg("sensor_msgs", "Imu")] },
  { type: "grid-cells", label: "Grid cells", messageTypes: [msg("nav_msgs", "GridCells")] },
  { type: "temperature", label: "Temperature", messageTypes: [msg("sensor_msgs", "Temperature")] },
  { type: "illuminance", label: "Illuminance", messageTypes: [msg("sensor_msgs", "Illuminance")] },
  { type: "fluid-pressure", label: "Fluid pressure", messageTypes: [msg("sensor_msgs", "FluidPressure")] },
  { type: "relative-humidity", label: "Relative humidity", messageTypes: [msg("sensor_msgs", "RelativeHumidity")] },
  { type: "text-log", label: "Text log", messageTypes: [msg("std_msgs", "String")] },
];

export function catalogEntry(type: string): CatalogEntry | undefined {
  return CATALOG.find((e) => e.type === type);
}

/** The topics (name, types) that suit a display type, in name order. A display with no topic of its own has none. */
export function suitableTopics(type: string, topics: readonly { name: string; types: readonly string[] }[]): string[] {
  const entry = catalogEntry(type);
  if (!entry || entry.messageTypes.length === 0) return [];
  return topics
    .filter((t) => t.types.some((ty) => entry.messageTypes.includes(ty)))
    .map((t) => t.name)
    .sort();
}

/** Whether a display type takes a topic. */
export function hasTopic(type: string): boolean {
  const entry = catalogEntry(type);
  return entry ? entry.messageTypes.length > 0 : true;
}
