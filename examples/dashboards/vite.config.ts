// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

/** Where ROS packages keep their meshes; run.sh runs in the pixi environment that holds the Panda description. */
const SHARE = path.join(process.env["CONDA_PREFIX"] ?? "/opt/ros/lyrical", "share");

/** Serves the ROS share directory under /share/, so `package://` meshes load over HTTP. */
const share: Plugin = {
  name: "ros-share",
  configureServer(server) {
    server.middlewares.use("/share", (req, res) => {
      const file = path.join(SHARE, decodeURIComponent((req.url ?? "").split("?")[0] ?? ""));
      if (!file.startsWith(SHARE + path.sep) || !path.extname(file) || !existsSync(file)) {
        res.statusCode = 404;
        res.end();
      } else createReadStream(file).pipe(res);
    });
  },
};

// Vite's root is the dashboard's folder, given on the command line; the library is two folders up from here.
export default defineConfig({
  base: "./",
  plugins: [share],
  resolve: { dedupe: ["three"] },
  worker: { format: "es" },
  build: { chunkSizeWarningLimit: 2000 },
  server: { host: "127.0.0.1", port: 5611, strictPort: true, fs: { allow: ["../.."] } },
});
