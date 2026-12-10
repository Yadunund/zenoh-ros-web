// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Worker that runs the viewer: transport, ROS layer, decoding, TF and rendering. Displays of
// the application's own would be registered here; the app uses the built-in ones.

import { serveViewer } from "zenoh-ros-web/viz";

serveViewer();
