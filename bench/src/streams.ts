// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { StreamSpec } from "./record.js";

// messageBytes is the nominal size of the payload array (0 for JointState). The runner replaces it
// with the observed CDR size when the arm's page reports one.

// The image rate is not a multiple of the 60 Hz display refresh, so publish times sweep across the
// frame phase instead of locking to it.
export const JOINT_STATES: StreamSpec = { topic: "bench/joint_states", type: "joint_state", rateHz: 100, messageBytes: 0 };
export const POINT_CLOUD: StreamSpec = { topic: "bench/pointcloud", type: "pointcloud", rateHz: 10, messageBytes: 1048576 };
export const IMAGE: StreamSpec = { topic: "bench/image", type: "image", rateHz: 31, messageBytes: 640 * 480 * 3 };

export const ALL_STREAMS: StreamSpec[] = [JOINT_STATES, POINT_CLOUD, IMAGE];
