// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The mapping of a parsed RViz 2 file to displays, view and tools. The input is plain objects, as a YAML parser
// returns them; real files are imported in the app's tests.

import { describe, expect, test } from "vitest";
import { importRviz } from "../../src/viz/index.js";

const topic = (value: string): object => ({ Depth: 5, "Durability Policy": "Volatile", "History Policy": "Keep Last", "Reliability Policy": "Reliable", Value: value });

function file(displays: object[], extra: Record<string, unknown> = {}): object {
  return { "Visualization Manager": { Class: "", Enabled: true, "Global Options": { "Fixed Frame": "/odom" }, Displays: displays, ...extra } };
}

const one = (display: object): ReturnType<typeof importRviz> => importRviz(file([{ Enabled: true, Name: "D", ...display }]));

describe("importRviz", () => {
  test("input that is not an RViz file gives an empty import and a warning, never an error", () => {
    for (const bad of [null, 3, "x", [], {}, { "Visualization Manager": 5 }]) {
      const r = importRviz(bad);
      expect(r.displays).toEqual([]);
      expect(r.warnings).toHaveLength(1);
    }
  });

  test("the fixed frame loses its leading slash; topics become global names", () => {
    const r = one({ Class: "rviz_default_plugins/LaserScan", Topic: topic("scan"), "Color Transformer": "FlatColor", Color: "10; 20; 30" });
    expect(r.fixedFrame).toBe("odom");
    expect(r.displays[0]!.options["topic"]).toBe("/scan");
    expect(one({ Class: "rviz_default_plugins/LaserScan", Topic: topic("/robot/scan") }).displays[0]!.options["topic"]).toBe("/robot/scan");
    expect(r.displays[0]!.options["color"]).toBe((10 << 16) | (20 << 8) | 30);
  });

  test("laser scan: decay time, sizes by style, intensity bounds, colormap from min and max colours", () => {
    const o = one({
      Class: "rviz_default_plugins/LaserScan",
      Topic: topic("scan"),
      "Decay Time": 4.5,
      Style: "Flat Squares",
      "Size (Pixels)": 3,
      "Size (m)": 0.05,
      Alpha: 0.5,
      "Color Transformer": "Intensity",
      "Autocompute Intensity Bounds": false,
      "Min Intensity": 10,
      "Max Intensity": 200,
      "Use rainbow": false,
      "Min Color": "0; 0; 255",
      "Max Color": "255; 0; 0",
    });
    expect(o.warnings).toEqual([]);
    expect(o.displays[0]).toEqual({
      type: "laser-scan",
      label: "D",
      enabled: true,
      options: { topic: "/scan", decay: 4.5, size: 0.05, sizeMetres: true, alpha: 0.5, colorBy: "intensity", min: 10, max: 200, colormap: { stops: [{ t: 0, color: 0x0000ff }, { t: 1, color: 0xff0000 }] } },
    });
    expect(one({ Class: "rviz_default_plugins/LaserScan", Style: "Points", "Size (Pixels)": 6, "Size (m)": 0.5 }).displays[0]!.options).toMatchObject({ size: 6 });
    expect(one({ Class: "rviz_default_plugins/LaserScan", Style: "Points", "Size (Pixels)": 6 }).displays[0]!.options["sizeMetres"]).toBeUndefined();
  });

  test("point cloud: channel, axis colouring with its bounds, rgb, and the transformers that have no counterpart", () => {
    const axis = one({ Class: "rviz_default_plugins/PointCloud2", "Color Transformer": "AxisColor", Axis: "X", "Autocompute Value Bounds": { Value: false, "Min Value": -2, "Max Value": 3 }, "Decay Time": 1 });
    expect(axis.displays[0]!.options).toMatchObject({ colorBy: "axis", axis: "x", min: -2, max: 3, decay: 1 });
    expect(one({ Class: "rviz_default_plugins/PointCloud2", "Color Transformer": "Intensity", "Channel Name": "reflectivity" }).displays[0]!.options).toMatchObject({ colorBy: "intensity", field: "reflectivity" });
    expect(one({ Class: "rviz_default_plugins/PointCloud2", "Color Transformer": "RGB8" }).displays[0]!.options["colorBy"]).toBe("rgb");
    const laserAxis = one({ Class: "rviz_default_plugins/LaserScan", "Color Transformer": "AxisColor", Color: "1; 2; 3" });
    expect(laserAxis.displays[0]!.options["colorBy"]).toBe("flat");
    expect(laserAxis.warnings).toEqual([expect.stringMatching(/AxisColor.*laser/)]);
    expect(one({ Class: "rviz_default_plugins/PointCloud2", "Color Transformer": "Weird" }).warnings).toEqual([expect.stringMatching(/Weird/)]);
    expect(one({ Class: "rviz_default_plugins/PointCloud2", "Color Transformer": "Intensity", "Invert Rainbow": true }).warnings).toEqual([expect.stringMatching(/Invert Rainbow/)]);
  });

  test("grid, axes, TF with a frame filter", () => {
    expect(one({ Class: "rviz_default_plugins/Grid", "Cell Size": 0.5, "Plane Cell Count": 30, Plane: "XZ", Color: "#102030", Alpha: 0.3, "Reference Frame": "base_link" }).displays[0]!.options).toEqual({ cellSize: 0.5, cells: 30, plane: "xz", color: 0x102030, alpha: 0.3, frame: "base_link" });
    expect(one({ Class: "rviz_default_plugins/Axes", Length: 2, Radius: 0.1, Alpha: 0.5, "Reference Frame": "<Fixed Frame>" }).displays[0]!.options).toEqual({ length: 2, alpha: 0.5 });
    const tf = one({ Class: "rviz_default_plugins/TF", "Show Axes": true, "Show Names": false, "Show Arrows": false, "Marker Scale": 2, Frames: { "All Enabled": false, a: { Value: true }, b: { Value: false } } });
    expect(tf.displays[0]!.options).toEqual({ showAxes: true, showNames: false, showLinks: false, axesLength: 0.6, nameSize: 0.2, frames: ["a"] });
    expect(one({ Class: "rviz_default_plugins/TF", Frames: { "All Enabled": true, a: { Value: true } } }).displays[0]!.options["frames"]).toBeUndefined();
  });

  test("map: scheme, layer from Draw Behind, update topic; the binary representation and unknown schemes warn", () => {
    expect(one({ Class: "rviz_default_plugins/Map", Topic: topic("map"), "Update Topic": topic("map_updates"), "Color Scheme": "costmap", Alpha: 0.4, "Draw Behind": true }).displays[0]!.options).toEqual({ topic: "/map", updatesTopic: "/map_updates", scheme: "costmap", alpha: 0.4, layer: -1 });
    expect(one({ Class: "rviz_default_plugins/Map", "Binary representation": true }).warnings).toEqual([expect.stringMatching(/binary/)]);
    expect(one({ Class: "rviz_default_plugins/Map", "Color Scheme": "viridis" }).warnings).toEqual([expect.stringMatching(/viridis/)]);
  });

  test("poses: shape, length from head and shaft, covariance; odometry keeps its tolerances", () => {
    expect(one({ Class: "rviz_default_plugins/Pose", Topic: topic("goal_pose"), Shape: "Arrow", "Head Length": 0.3, "Shaft Length": 0.7, Color: "255; 25; 0" }).displays[0]).toMatchObject({ type: "pose", options: { shape: "arrow", length: 1, color: 0xff1900 } });
    expect(one({ Class: "rviz_default_plugins/Pose", Shape: "Axes", "Axes Length": 0.5 }).displays[0]!.options).toMatchObject({ shape: "axes", length: 0.5 });
    expect(one({ Class: "rviz_default_plugins/PoseArray", Shape: "Arrow (Flat)", "Arrow Length": 0.4 }).displays[0]!.options).toMatchObject({ shape: "arrow", length: 0.4 });
    const odom = one({
      Class: "rviz_default_plugins/Odometry",
      Keep: 50,
      "Position Tolerance": 0.2,
      "Angle Tolerance": 0.3,
      Shape: "Arrow",
      Covariance: { Value: true, Position: { Alpha: 0.2, Color: "204; 51; 204", Scale: 2, Value: true }, Orientation: { Value: false } },
    });
    expect(odom.warnings).toEqual([]);
    expect(odom.displays[0]!.options).toMatchObject({ keep: 50, positionTolerance: 0.2, angleTolerance: 0.3, covariance: true, covarianceAlpha: 0.2, covarianceScale: 2, covarianceColor: 0xcc33cc });
    expect(one({ Class: "rviz_default_plugins/PoseWithCovariance", Covariance: { Value: false } }).displays[0]!.options["covariance"]).toBe(false);
  });

  test("path, polygon, marker namespaces, robot model, camera, range, wrench, point, grid cells, imu, effort", () => {
    expect(one({ Class: "rviz_default_plugins/Path", Topic: topic("plan"), Color: "255; 0; 0", Alpha: 0.5, "Line Width": 0.1, "Pose Style": "Axes", Length: 0.4 }).displays[0]!.options).toEqual({ topic: "/plan", color: 0xff0000, alpha: 0.5, width: 0.1, poses: "axes", poseLength: 0.4 });
    expect(one({ Class: "rviz_default_plugins/Polygon", Topic: topic("fp"), Color: "25; 255; 0", Alpha: 0.8 }).displays[0]!.options).toEqual({ topic: "/fp", color: 0x19ff00, alpha: 0.8 });
    expect(one({ Class: "rviz_default_plugins/MarkerArray", Topic: topic("m"), Namespaces: { a: true, b: false, c: true } }).displays[0]!.options).toEqual({ topic: "/m", namespaces: ["a", "c"] });
    expect(one({ Class: "rviz_default_plugins/MarkerArray", Topic: topic("m"), Namespaces: { a: true } }).displays[0]!.options["namespaces"]).toBeUndefined();
    expect(one({ Class: "rviz_default_plugins/Marker", Topic: topic("mk") }).displays[0]!.type).toBe("marker");
    const im = one({ Class: "rviz_default_plugins/InteractiveMarkers", "Interactive Markers Namespace": "/basic_controls", "Show Descriptions": false, "Show Axes": true, "Show Visual Aids": true, "Enable Transparency": false });
    expect(im.warnings).toEqual([]);
    expect(im.displays[0]).toMatchObject({ type: "interactive-markers", options: { namespace: "/basic_controls", showDescriptions: false, showAxes: true, showVisualAids: true, enableTransparency: false } });
    expect(one({ Class: "rviz_default_plugins/RobotModel", "Description Topic": topic("robot_description"), Alpha: 0.5, "Visual Enabled": false, "TF Prefix": "r1" }).displays[0]!.options).toEqual({ topic: "/robot_description", alpha: 0.5, showModel: false, tfPrefix: "r1/" });
    expect(one({ Class: "rviz_default_plugins/RobotModel", "Description Source": "File", "Collision Enabled": true }).warnings).toHaveLength(2);
    expect(one({ Class: "rviz_default_plugins/Camera", "Image Topic": topic("cam/image"), "Overlay Alpha": 0.7 }).displays[0]).toMatchObject({ type: "camera", options: { topic: "/cam/image", alpha: 0.7 } });
    expect(one({ Class: "rviz_default_plugins/Range", Topic: topic("r"), Color: "1; 2; 3", Alpha: 0.2 }).displays[0]!.options).toEqual({ topic: "/r", color: 0x010203, alpha: 0.2 });
    expect(one({ Class: "rviz_default_plugins/Wrench", Topic: topic("w"), "Force Color": "255; 0; 0", "Torque Color": "0; 0; 255", "Force Arrow Scale": 2, "Torque Arrow Scale": 3, "Arrow Width": 0.1, Alpha: 0.9 }).displays[0]!.options).toEqual({ topic: "/w", linearColor: 0xff0000, angularColor: 0x0000ff, linearScale: 2, angularScale: 3, width: 0.1, alpha: 0.9 });
    expect(one({ Class: "rviz_default_plugins/Twist", Topic: topic("t"), "Linear Color": "1; 1; 1" }).displays[0]).toMatchObject({ type: "twist", options: { linearColor: 0x010101 } });
    expect(one({ Class: "rviz_default_plugins/PointStamped", Topic: topic("p"), Radius: 0.3 }).displays[0]).toMatchObject({ type: "point-stamped", options: { radius: 0.3 } });
    expect(one({ Class: "rviz_default_plugins/GridCells", Topic: topic("g"), Color: "9; 9; 9" }).displays[0]).toMatchObject({ type: "grid-cells", options: { color: 0x090909 } });
    expect(one({ Class: "rviz_default_plugins/Imu", Topic: topic("imu"), Box: { Enabled: true }, Axes: { Enabled: true, Scale: 0.2 }, Acceleration: { Enabled: true, Scale: 0.5, Color: "255; 0; 0" } })).toMatchObject({ displays: [{ type: "imu", options: { axesLength: 0.2, accelerationScale: 0.5, accelerationColor: 0xff0000 } }], warnings: [expect.stringMatching(/box/)] });
    expect(one({ Class: "rviz_default_plugins/Effort", Topic: topic("joint_states"), Alpha: 0.6 }).displays[0]).toMatchObject({ type: "effort", options: { jointStatesTopic: "/joint_states", alpha: 0.6 } });
    expect(one({ Class: "rviz_default_plugins/Temperature", Topic: topic("temp") }).displays[0]).toMatchObject({ type: "temperature", options: { topic: "/temp" } });
  });

  test("an Image display is a panel, not a display", () => {
    const r = one({ Class: "rviz_default_plugins/Image", Topic: topic("image_raw"), "Normalize Range": true, "Median window": 5 });
    expect(r.displays).toEqual([]);
    expect(r.images).toEqual([{ label: "D", topic: "/image_raw", enabled: true }]);
    expect(r.warnings).toEqual([]);
  });

  test("groups flatten and a disabled group, or a disabled manager, disables what is in them", () => {
    const r = importRviz(
      file([
        { Class: "rviz_common/Group", Name: "G", Enabled: false, Displays: [{ Class: "rviz_default_plugins/Grid", Name: "in", Enabled: true }, { Class: "rviz_common/Group", Name: "H", Enabled: true, Displays: [{ Class: "rviz_default_plugins/Axes", Name: "deep", Enabled: true }] }] },
        { Class: "rviz_default_plugins/Grid", Name: "out", Enabled: true },
      ]),
    );
    expect(r.displays.map((d) => [d.label, d.enabled])).toEqual([["in", false], ["deep", false], ["out", true]]);
    expect(importRviz(file([{ Class: "rviz_default_plugins/Grid", Name: "g", Enabled: true }], { Enabled: false })).displays[0]!.enabled).toBe(false);
  });

  test("unknown classes and properties are warnings that name the display", () => {
    const r = importRviz(file([{ Class: "vendor/Fancy", Name: "Fancy one", Enabled: true }, { Class: "rviz_default_plugins/Grid", Name: "Floor", Enabled: true, Sparkle: 3, Status: "Ok" }]));
    expect(r.displays.map((d) => d.label)).toEqual(["Floor"]);
    expect(r.warnings).toEqual(['Fancy one: the display class "vendor/Fancy" is not supported', 'Floor: property "Sparkle" is not supported']);
  });

  test("views: Orbit, XYOrbit, TopDownOrtho, a followed frame, and the ones approximated or unknown", () => {
    const view = (current: object): ReturnType<typeof importRviz> => importRviz(file([], { Views: { Current: current } }));
    expect(view({ Class: "rviz_default_plugins/Orbit", Distance: 12, Yaw: 1, Pitch: 0.5, "Focal Point": { X: 1, Y: 2, Z: 3 }, "Target Frame": "<Fixed Frame>", "Near Clip Distance": 0.01 }).view).toEqual({ controls: "rviz", mode: "orbit", distance: 12, yaw: 1, pitch: 0.5, target: { x: 1, y: 2, z: 3 } });
    expect(view({ Class: "rviz_default_plugins/XYOrbit", Distance: 5, "Target Frame": "/base_link", "Focal Point": { X: 0, Y: 0, Z: 0 } }).view).toMatchObject({ mode: "orbit", distance: 5, follow: { frame: "base_link" } });
    expect(view({ Class: "rviz_default_plugins/TopDownOrtho", Scale: 40, Angle: 0.3, X: 2, Y: -1 }).view).toEqual({ controls: "rviz", mode: "topdown", scale: 40, yaw: 0.3, target: { x: 2, y: -1 } });
    const fps = view({ Class: "rviz_default_plugins/FPS", Yaw: 2 });
    expect(fps.view!.mode).toBe("orbit");
    expect(fps.warnings).toEqual([expect.stringMatching(/FPS/)]);
    const odd = view({ Class: "vendor/Odd" });
    expect(odd.view).toEqual({ controls: "rviz" });
    expect(odd.warnings).toEqual([expect.stringMatching(/Odd/)]);
    expect(importRviz(file([])).view).toBeNull();
  });

  test("tools: those with a counterpart are offered once, camera tools are skipped, others warn", () => {
    const r = importRviz(
      file([], {
        Tools: [
          { Class: "rviz_default_plugins/MoveCamera" },
          { Class: "rviz_default_plugins/Select" },
          { Class: "rviz_default_plugins/Measure" },
          { Class: "rviz_default_plugins/SetInitialPose" },
          { Class: "rviz_default_plugins/SetGoal" },
          { Class: "nav2_rviz_plugins/GoalTool" },
          { Class: "rviz_default_plugins/PublishPoint" },
          { Class: "rviz_default_plugins/Interact" },
          { Class: "nav2_rviz_plugins/CostmapCostTool" },
          { Class: "vendor/Tool" },
        ],
      }),
    );
    expect(r.tools).toEqual(["select", "measure", "pose-estimate", "goal-pose", "publish-point"]);
    expect(r.nav2Tools).toEqual(["goal", "costmap-cost"]);
    expect(r.warnings).toEqual(['the tool class "vendor/Tool" is not supported']);
  });

  test("panels: the panels of nav2_rviz_plugins are listed with their names; RViz's own panels are not read", () => {
    const doc = {
      ...(file([]) as Record<string, unknown>),
      Panels: [
        { Class: "rviz_common/Displays", Name: "Displays" },
        { Class: "nav2_rviz_plugins/Navigation 2", Name: "Navigation 2" },
        { Class: "nav2_rviz_plugins/Docking", Name: "Docking" },
        { Class: "nav2_rviz_plugins/Selector", Name: "Selector" },
        { Class: "nav2_rviz_plugins/Route Tool", Name: "Route Tool" },
      ],
    };
    expect(importRviz(doc).panels).toEqual([
      { type: "nav2", label: "Navigation 2" },
      { type: "docking", label: "Docking" },
      { type: "selector", label: "Selector" },
      { type: "route-tool", label: "Route Tool" },
    ]);
  });

  test("nav2_rviz_plugins/ParticleCloud: shape, colour, alpha and the two arrow lengths", () => {
    const r = importRviz(file([{ Class: "nav2_rviz_plugins/ParticleCloud", Name: "Particles", Enabled: true, Shape: "Arrow (3D)", Color: "0; 180; 0", Alpha: 0.5, "Min Arrow Length": 0.05, "Max Arrow Length": 0.4, Topic: { Value: "particle_cloud" } }]));
    expect(r.displays).toEqual([{ type: "particle-cloud", label: "Particles", enabled: true, options: { topic: "/particle_cloud", shape: "arrow-3d", color: 0x00b400, alpha: 0.5, minLength: 0.05, maxLength: 0.4 } }]);
    expect(r.warnings).toEqual([]);
  });
});
