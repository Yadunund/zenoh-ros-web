// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Worker of the viz arm's worker variants: the library's viewer host with the benchmark's display.

import { serveViewer } from "../../src/viz/worker/host.js";
import { registerBenchDisplays } from "./viz-display.js";

serveViewer(registerBenchDisplays);
