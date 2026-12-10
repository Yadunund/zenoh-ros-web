// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { DisplayRegistry } from "../registry.js";
import { AxesDisplay, type AxesOptions } from "./axes.js";
import { GridDisplay, type GridOptions } from "./grid.js";
import { laserScanConverter, type LaserScanOptions } from "./laser-scan.js";
import { pathConverter, polygonConverter, type LineOptions, type PathOptions } from "./lines.js";
import { MapDisplay, type MapOptions } from "./map.js";
import { MarkerDisplay, type MarkerOptions } from "./marker/marker-display.js";
import { InteractiveMarkerDisplay, type InteractiveMarkerOptions } from "./interactive/interactive-marker-display.js";
import { particleCloudConverter, type ParticleCloudOptions } from "./particle-cloud.js";
import { pointCloudConverter, type PointCloudOptions } from "./point-cloud.js";
import { compressedCloudTranscoder, pointCloudTranscoders, type CloudTransportOptions } from "./cloud/compressed-cloud.js";
import { odometryConverter, poseArrayConverter, poseConverter, poseWithCovarianceConverter, type CovarianceOptions, type OdometryOptions, type PoseShapeOptions } from "./poses.js";
import { TextLogDisplay, type TextLogOptions } from "./text-log.js";
import { TfDisplay, type TfOptions } from "./tf-display.js";
import { CameraDisplay, type CameraOptions } from "./image/camera-display.js";
import { ImageDisplay, type ImageDisplayOptions } from "./image/image-display.js";
import { RobotModelDisplay, type RobotModelOptions } from "./robot/robot-model.js";
import { ScalarDisplay, type ScalarDisplayOptions, type ScalarKind } from "./scalars.js";
import {
  accelConverter,
  gridCellsConverter,
  imuConverter,
  pointStampedConverter,
  rangeConverter,
  twistConverter,
  wrenchConverter,
  type GridCellsOptions,
  type ImuOptions,
  type PointOptions,
  type RangeOptions,
  type VectorOptions,
} from "./sensors.js";

export { AxesDisplay, CameraDisplay, GridDisplay, ImageDisplay, InteractiveMarkerDisplay, MapDisplay, MarkerDisplay, RobotModelDisplay, ScalarDisplay, TextLogDisplay, TfDisplay };
export { accelConverter, gridCellsConverter, imuConverter, pointStampedConverter, rangeConverter, twistConverter, wrenchConverter };
export { particleCloudConverter };
export type { ParticleCloudOptions };
export { compressedCloudTranscoder, pointCloudTranscoders };
export { laserScanConverter, odometryConverter, pathConverter, pointCloudConverter, poseArrayConverter, poseConverter, polygonConverter, poseWithCovarianceConverter };
export type { CameraOptions, GridCellsOptions, ImageDisplayOptions, ImuOptions, PointOptions, RangeOptions, RobotModelOptions, ScalarDisplayOptions, ScalarKind, TextLogOptions, VectorOptions };
export type { InteractiveMarkerOptions };
export type { CloudTransportOptions };
export type { AxesOptions, CovarianceOptions, GridOptions, LaserScanOptions, LineOptions, MapOptions, MarkerOptions, OdometryOptions, PathOptions, PointCloudOptions, PoseShapeOptions, TfOptions };

/**
 * A registry holding the built-in display types: `grid`, `axes`, `tf`, `map`, `point-cloud`,
 * `laser-scan`, `path`, `pose`, `pose-array`, `pose-covariance`, `odometry`, `polygon`, `marker`,
 * `marker-array`, `interactive-markers`, `particle-cloud`, `robot-model`, `effort`, `image`, `compressed-image`, `camera`, `point-stamped`,
 * `range`, `wrench`, `twist`, `accel`, `imu`, `grid-cells`, `temperature`, `illuminance`,
 * `fluid-pressure`, `relative-humidity` and `text-log`. `point-cloud` also takes point_cloud_transport's
 * compressed topics (`CloudTransportOptions`).
 */
export function createDefaultRegistry(): DisplayRegistry {
  return new DisplayRegistry()
    .registerDisplay("grid", (o) => new GridDisplay(o as GridOptions))
    .registerDisplay("axes", (o) => new AxesDisplay(o as AxesOptions))
    .registerDisplay("tf", (o) => new TfDisplay(o as TfOptions))
    .registerDisplay("map", (o) => new MapDisplay(o as MapOptions))
    .registerDisplay("marker", (o) => new MarkerDisplay("marker", o as MarkerOptions))
    .registerDisplay("marker-array", (o) => new MarkerDisplay("marker-array", o as MarkerOptions))
    .registerDisplay("interactive-markers", (o) => new InteractiveMarkerDisplay(o as InteractiveMarkerOptions))
    .registerConverter("point-cloud", pointCloudConverter, pointCloudTranscoders)
    .registerConverter("laser-scan", laserScanConverter)
    .registerConverter("path", pathConverter)
    .registerConverter("polygon", polygonConverter)
    .registerConverter("pose", poseConverter)
    .registerConverter("pose-array", poseArrayConverter)
    .registerConverter("particle-cloud", particleCloudConverter)
    .registerConverter("pose-covariance", poseWithCovarianceConverter)
    .registerConverter("odometry", odometryConverter)
    .registerDisplay("robot-model", (o) => new RobotModelDisplay(o as RobotModelOptions))
    .registerDisplay("effort", (o) => new RobotModelDisplay({ showModel: false, effort: true, ...(o as RobotModelOptions) }, "effort"))
    .registerDisplay("image", (o) => new ImageDisplay(false, o as ImageDisplayOptions))
    .registerDisplay("compressed-image", (o) => new ImageDisplay(true, o as ImageDisplayOptions))
    .registerDisplay("camera", (o) => new CameraDisplay(o as CameraOptions))
    .registerConverter("point-stamped", pointStampedConverter)
    .registerConverter("range", rangeConverter)
    .registerConverter("wrench", wrenchConverter)
    .registerConverter("twist", twistConverter)
    .registerConverter("accel", accelConverter)
    .registerConverter("imu", imuConverter)
    .registerConverter("grid-cells", gridCellsConverter)
    .registerDisplay("temperature", (o) => new ScalarDisplay("temperature", o as ScalarDisplayOptions))
    .registerDisplay("illuminance", (o) => new ScalarDisplay("illuminance", o as ScalarDisplayOptions))
    .registerDisplay("fluid-pressure", (o) => new ScalarDisplay("fluid-pressure", o as ScalarDisplayOptions))
    .registerDisplay("relative-humidity", (o) => new ScalarDisplay("relative-humidity", o as ScalarDisplayOptions))
    .registerDisplay("text-log", (o) => new TextLogDisplay(o as TextLogOptions));
}
