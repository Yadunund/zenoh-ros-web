// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Browser counterparts of the Nav2 RViz plugins (nav2_rviz_plugins): the bundled nav2_msgs definitions,
// models of the Nav2, Docking, Selector and Route Tool panels and of the Costmap Cost tool, and plain-DOM
// views of the panels. It uses the `ros` layer only (no three.js); the ParticleCloud display is the
// `particle-cloud` display type of `zenoh-ros-web/viz`.

/** The name of this module. */
export const NAV2_MODULE = "nav2" as const;

export { NAV2_DEFINITIONS } from "./definitions.js";
export { registerNav2Definitions } from "./definitions-registry.js";
export { DOCK_ERRORS, DOCK_STATES, dockErrorName, dockFeedbackRows, dockStateName, fixed, goalStatusText, navigationFeedbackRows, seconds } from "./format.js";
export type { DockFeedback, DurationLike, NavigationFeedback, Row, StatusText } from "./format.js";
export { LifecycleManagerClient, ManageCommand } from "./lifecycle.js";
export type { SystemStatus } from "./lifecycle.js";
export { getStringArrayParameter, pluginChoices } from "./parameters.js";
export { poseStampedOf, quaternionOfYaw, waypointMarkers, waypointsFromYaml, waypointsToYaml, yawOf } from "./waypoints.js";
export type { PlanarPose, PoseStampedMessage, Quaternion } from "./waypoints.js";
export { Nav2Navigator, checkLoops, navigatorControls } from "./navigator.js";
export type { ButtonControl, Nav2NavigatorOptions, NavigatorControls, NavigatorSnapshot, NavigatorState } from "./navigator.js";
export { DockingController, dockingControls } from "./docking.js";
export type { DockingControllerOptions, DockingControls, DockingForm, DockingSnapshot, DockingState } from "./docking.js";
export { NAV2_SELECTORS, SelectorModel } from "./selector.js";
export type { SelectorEntry, SelectorModelOptions, SelectorSpec } from "./selector.js";
export { CostmapCostClient, formatCosts } from "./costs.js";
export type { CostmapCostOptions, PointCosts } from "./costs.js";
export { RouteGraph, routeGraphMarkers } from "./route-graph.js";
export type { MarkerArrayMessage, RouteEdge, RouteNode } from "./route-graph.js";
export { RouteToolModel } from "./route-tool.js";
export type { RouteToolOptions } from "./route-tool.js";
export { createDockingPanel, createNav2Panel, createRouteToolPanel, createSelectorPanel } from "./panels.js";
export type { PanelView } from "./panels.js";
