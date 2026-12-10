// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The default Worker of Worker mode: the built-in displays only. An application with its own
// displays writes an entry module that registers them and calls `serveViewer`, and passes a
// Worker made from it to `createViewer`.

import { serveViewer } from "./worker/host.js";

serveViewer();
