// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** The name of this layer. */
export const VIZ_LAYER = "viz" as const;

export * from "./tf/index.js";
export { createViewer, workerModeUnavailable, DEFAULT_MODE } from "./create.js";
export type { CreateViewerOptions, CreatedViewer, ViewerMode } from "./create.js";
export { Viewer, connectNode, defaultScheduler } from "./viewer.js";
export type { FrameScheduler, RendererLike, ViewerApi, ViewerOptions, ViewerStats } from "./viewer.js";
export { DisplayHost } from "./host.js";
export type { DisplayHostOptions } from "./host.js";
export type { CameraInfo, Display, DisplayContext, DisplayHandle, DisplayInputContext, FrameInfo } from "./display.js";
export { showContextMenu } from "./menu.js";
export { tokenColor, watchTheme } from "./theme.js";
export type { ContextMenuHandle, ContextMenuHandler, ContextMenuItem, ContextMenuRequest } from "./menu.js";
export { MessageStats } from "./stats.js";
export type { DisplayStats } from "./stats.js";
export { DisplayRegistry } from "./registry.js";
export type { Converter, DisplayFactory, UpdateInfo } from "./registry.js";
export { BoxTester, RayTester, pickIntersections, pickScene } from "./pick.js";
export type { BoxPickResult, BoxQuery, DisplayBoxPick, DisplayPick, PickDetails, PickHit, PickPoint, PickPose } from "./pick.js";
export { DEFAULT_MAX_POINTS, PointRing } from "./builtin/decay.js";
export type { FixedPoint, Pose, RingSegment, RingSegmentInit, RingSlot, RingStats } from "./builtin/decay.js";
export { ObjectDisplay } from "./object-display.js";
export { SubscribingDisplay } from "./subscribing-display.js";
export { TopicDisplay } from "./topic-display.js";
export { LatestDecoder } from "./transcoder.js";
export type { TranscodeCounts, Transcoder, TranscoderSelector } from "./transcoder.js";
export { FramePlacer, applyTransform } from "./placement.js";
export { setAttribute, disposeObject } from "./gpu.js";
export { ViewControls, DEFAULT_VIEW } from "./controls.js";
export type { ControlScheme, FollowTarget, ScenePoint, ViewControlsOptions, ViewMode, ViewOptions, ViewState } from "./controls.js";
export { bindCanvas } from "./input.js";
export type { CanvasBinding, ViewInput } from "./input.js";
export {
  AxesDisplay,
  CameraDisplay,
  GridDisplay,
  ImageDisplay,
  InteractiveMarkerDisplay,
  MapDisplay,
  MarkerDisplay,
  RobotModelDisplay,
  ScalarDisplay,
  TextLogDisplay,
  TfDisplay,
  accelConverter,
  compressedCloudTranscoder,
  createDefaultRegistry,
  pointCloudTranscoders,
  gridCellsConverter,
  imuConverter,
  pointStampedConverter,
  rangeConverter,
  twistConverter,
  wrenchConverter,
  laserScanConverter,
  odometryConverter,
  particleCloudConverter,
  pathConverter,
  pointCloudConverter,
  polygonConverter,
  poseArrayConverter,
  poseConverter,
  poseWithCovarianceConverter,
} from "./builtin/index.js";
export type {
  AxesOptions,
  CameraOptions,
  CloudTransportOptions,
  CovarianceOptions,
  GridCellsOptions,
  ImageDisplayOptions,
  ImuOptions,
  InteractiveMarkerOptions,
  PointOptions,
  RangeOptions,
  RobotModelOptions,
  ScalarDisplayOptions,
  ScalarKind,
  TextLogOptions,
  VectorOptions,
  GridOptions,
  LaserScanOptions,
  LineOptions,
  MapOptions,
  MarkerOptions,
  OdometryOptions,
  ParticleCloudOptions,
  PathOptions,
  PointCloudOptions,
  PoseShapeOptions,
  TfOptions,
} from "./builtin/index.js";
export { MarkerType } from "./builtin/marker/visuals.js";
export { FeedbackType, namespaceOf } from "./builtin/interactive/interactive-marker-display.js";
export type { InteractiveMarkerStatus } from "./builtin/interactive/interactive-marker-display.js";
export { InteractiveMarkerClient, UpdateType } from "./builtin/interactive/client.js";
export type { InteractiveMarkerClientCounters, InteractiveMarkerClientOptions, InteractiveMarkerClientParts, InteractiveMarkerClientState, GetInteractiveMarkersResponse, InteractiveMarkerUpdateMsg, Readiness, StatusLevel } from "./builtin/interactive/client.js";
export { InteractionMode, OrientationMode, autoComplete, makeTitle } from "./builtin/interactive/autocomplete.js";
export type { InteractiveMarkerControlMsg, InteractiveMarkerMsg, MenuEntryMsg } from "./builtin/interactive/autocomplete.js";
export { ControlDragger, closestPointOnLineToPoint, findClosestPoint, intersectYzPlane, rotationTo, viewFacingOrientation } from "./builtin/interactive/control-math.js";
export type { ControlSpec, DragView, Modifiers, PoseQ } from "./builtin/interactive/control-math.js";
export { Highlight, MenuCommand, menuTree } from "./builtin/interactive/interactive-marker.js";
export { PARTICLE_CLOUD_DEFINITIONS, PARTICLE_CLOUD_TYPE, particleLength } from "./builtin/particle-cloud.js";
export { mapPalette, mapRenderOrder, OCCUPANCY_GRID_UPDATE_TYPE } from "./builtin/map.js";
export type { MapColor, MapScheme, OccupancyGridUpdate } from "./builtin/map.js";
export {
  BUILTIN_COLORMAPS,
  LUT_BYTES,
  LUT_SIZE,
  checkLut,
  createColormapTexture,
  lutHasAlpha,
  rerunCostmapPalette,
  rerunMapPalette,
  resolveColormap,
  stopsToLut,
  updateColormapTexture,
} from "./colormap.js";
export type { BuiltinColormap, ColorStop, ColorValue, Colormap, ColormapFilter, ColormapLut, ColormapStops, OutOfRange } from "./colormap.js";
export { serializableOptions } from "./worker/proxy.js";
export { pushLogText } from "./builtin/text-log.js";
export { eigenSymmetric3 } from "./builtin/covariance.js";
export { serveViewer } from "./worker/host.js";
export type { WorkerScope } from "./worker/host.js";
export type { FromWorker, ToWorker } from "./worker/protocol.js";
export { RobotKinematics, POSE_STRIDE, quaternionFromRpy } from "./builtin/robot/kinematics.js";
export { parseUrdf } from "./builtin/robot/urdf.js";
export type { JointType, UrdfGeometry, UrdfJoint, UrdfLink, UrdfMaterial, UrdfOrigin, UrdfRobot, UrdfVisual } from "./builtin/robot/urdf.js";
export { MiniDomParser, ensureDomParser, parseXml } from "./builtin/robot/xml.js";
export { MeshLoader, resolveMeshUrl } from "./builtin/marker/mesh-loader.js";
export type { ResolveOptions } from "./builtin/marker/mesh-loader.js";
export { compressedMime, describeEncoding, IMAGE_ENCODINGS } from "./builtin/image/encoding.js";
export { CLOUD_FORMATS, cloudTransportOf, decodeCompressedCloud } from "./builtin/cloud/compressed-cloud.js";
export type { CloudFormat, CompressedPointCloud2 } from "./builtin/cloud/compressed-cloud.js";
export { ImageSurface } from "./builtin/image/image-surface.js";
export type { ImageMessage, ImageStyle, PlanarImage, PlanarMatrix } from "./builtin/image/image-surface.js";
export { infoTopicOf } from "./builtin/image/camera-display.js";
export { ScalarPanel, SCALARS, formatScalar } from "./builtin/scalars.js";
export type { ScalarPanelOptions } from "./builtin/scalars.js";
export { ImagePanel } from "./panel/image-panel.js";
export type { ImagePanelOptions, PanelStats } from "./panel/image-panel.js";
export { createImagePanel } from "./panel/create.js";
export type { CreateImagePanelOptions, ImagePanelApi } from "./panel/create.js";
export { servePanel } from "./panel/host.js";
export {
  TOOL_TOPICS,
  ToolController,
  defaultPoseCovariance,
  goalPoseMessage,
  pointMessage,
  poseEstimateMessage,
  timeOf,
  yawQuaternion,
} from "./tools.js";
export type { MeasureToolEvent, PublishToolEvent, PublishToolType, SelectToolEvent, ToolControllerParts, ToolEvent, ToolOptions, ToolType } from "./tools.js";
export { DEFAULT_MAX_HITS, SelectTool } from "./select.js";
export type { SelectParts } from "./select.js";
export { MeasureTool, formatDistance } from "./measure.js";
export type { MeasureParts } from "./measure.js";
export { importRviz } from "./rviz-import.js";
export type { RvizDisplay, RvizImage, RvizImport, RvizPanel } from "./rviz-import.js";
