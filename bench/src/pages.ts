// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Builds the benchmark pages with Vite and serves them from a private port.

import http from "node:http";
import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { build, type InlineConfig } from "vite";
import { appBuildConfig } from "../../apps/viz/vite.config.js";
import { BENCH_DIR, PAGES_OUT, REPO_ROOT } from "./paths.js";
import { freePort } from "./proc.js";


export async function buildPages(): Promise<void> {
  const pages = path.join(BENCH_DIR, "pages");
  await build({
    root: pages,
    base: "./",
    configFile: false,
    logLevel: "warn",
    build: {
      outDir: PAGES_OUT,
      emptyOutDir: true,
      minify: false,
      rollupOptions: {
        input: {
          sse: path.join(pages, "sse.html"),
          foxglove: path.join(pages, "foxglove.html"),
          calibration: path.join(pages, "calibration.html"),
          "zenoh-ts": path.join(pages, "zenoh-ts.html"),
          "zenoh-ros": path.join(pages, "zenoh-ros.html"),
          "layer-overhead": path.join(pages, "layer-overhead.html"),
          viz: path.join(pages, "viz.html"),
          "viz-smoke": path.join(pages, "viz-smoke.html"),
          "stress-transport": path.join(pages, "stress-transport.html"),
        },
      },
    },
    // The viz arm's page starts a module Worker (bench/pages/viz-worker.ts).
    worker: { format: "es" },
  });
  // The default visualizer (apps/viz) from the library's sources, and the configurations of the app arm.
  // It is built when the app's npm packages are installed (`npm ci` in apps/viz, which bench-setup runs).
  if (existsSync(path.join(REPO_ROOT, "apps", "viz", "node_modules", "@fontsource-variable"))) {
    // The app resolves its own copy of vite, so its config is typed by that copy; the configuration is plain data.
    await build(appBuildConfig({ outDir: path.join(PAGES_OUT, "app"), librarySource: true, minify: false }) as unknown as InlineConfig);
    cpSync(path.join(pages, "app-configs"), path.join(PAGES_OUT, "app-configs"), { recursive: true });
  }
  // The zenoh layer as a page would ship it: one minified module.
  await build({
    root: path.join(REPO_ROOT, "src", "zenoh"),
    configFile: false,
    logLevel: "warn",
    build: {
      outDir: path.join(PAGES_OUT, "transports", "ts"),
      emptyOutDir: true,
      minify: true,
      lib: { entry: path.join(REPO_ROOT, "src", "zenoh", "index.ts"), formats: ["es"], fileName: () => "zenoh-ts.js" },
    },
  });
  // The ros layer as a page would ship it: the Zenoh client, the ros layer and the codecs in one minified module.
  await build({
    root: pages,
    configFile: false,
    logLevel: "warn",
    build: {
      outDir: path.join(PAGES_OUT, "transports", "ros"),
      emptyOutDir: true,
      minify: true,
      lib: { entry: path.join(pages, "ros-layer.ts"), formats: ["es"], fileName: () => "zenoh-ros.js" },
    },
  });
  // The ros layer alone and the cdr layer without its definitions, for per-layer sizes: the other
  // layers are imports the bundle leaves unresolved. The zenoh layer alone is transports/ts/zenoh-ts.js.
  const layerBundle = async (entry: string, fileName: string, external: RegExp): Promise<void> => {
    await build({
      root: path.join(BENCH_DIR, "layers"),
      configFile: false,
      logLevel: "warn",
      build: {
        outDir: path.join(PAGES_OUT, "layer-bundles"),
        emptyOutDir: false,
        minify: true,
        rollupOptions: { external: (id) => external.test(id) },
        lib: { entry, formats: ["es"], fileName: () => fileName },
      },
    });
  };
  await layerBundle(path.join(REPO_ROOT, "src", "ros", "index.ts"), "ros.js", /(^|\/)(zenoh|cdr)\/index\.js$/);
  await layerBundle(path.join(BENCH_DIR, "layers", "cdr-code.ts"), "cdr.js", /standard-definitions\.js$/);
  // The viz layer with every other layer and three left as imports, the TF buffer alone, and everything in one module.
  await layerBundle(path.join(REPO_ROOT, "src", "viz", "index.ts"), "viz.js", /(^|\/)(zenoh|ros|cdr)\/index\.js$|^three(\/|$)/);
  await layerBundle(path.join(REPO_ROOT, "src", "viz", "tf", "index.ts"), "viz-tf.js", /(^|\/)ros\/index\.js$/);
  await layerBundle(path.join(REPO_ROOT, "src", "viz", "index.ts"), "viz-all.js", /^$/);
  // Single displays with their own helpers, and the lazy loader chunks, for per-display sizes.
  const viz = path.join(REPO_ROOT, "src", "viz");
  const displays: [string, string][] = [
    ["robot-model", path.join(viz, "builtin", "robot", "robot-model.ts")],
    ["image", path.join(viz, "builtin", "image", "image-display.ts")],
    ["camera", path.join(viz, "builtin", "image", "camera-display.ts")],
    ["image-panel", path.join(viz, "panel", "image-panel.ts")],
    ["sensors", path.join(viz, "builtin", "sensors.ts")],
    ["scalars", path.join(viz, "builtin", "scalars.ts")],
    ["tools", path.join(viz, "tools.ts")],
  ];
  for (const [name, entry] of displays) await layerBundle(entry, `viz-display-${name}.js`, /(^|\/)(zenoh|ros|cdr)\/index\.js$|^three(\/|$)/);
  const loaders = path.join(REPO_ROOT, "node_modules", "three", "examples", "jsm", "loaders");
  for (const [name, file] of [["collada", "ColladaLoader.js"], ["gltf", "GLTFLoader.js"], ["obj", "OBJLoader.js"]] as const) await layerBundle(path.join(loaders, file), `viz-loader-${name}.js`, /^three$/);
}

// Paths served cross-origin isolated (COOP same-origin, COEP require-corp): the ros-layer page and the
// layer-overhead page use it for the finer timer (5 us instead of 100 us) that sub-millisecond stages need.
export function isIsolated(urlPath: string): boolean {
  return (
    urlPath.startsWith("/zenoh-ros.") ||
    urlPath.startsWith("/layer-overhead.")
  );
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".map": "application/json",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".dae": "model/vnd.collada+xml",
  ".stl": "model/stl",
  ".urdf": "text/xml",
  ".woff2": "font/woff2",
};

export interface PageServer {
  origin: string;
  close(): Promise<void>;
}

/** The URL path under which the ROS packages' share directory is served (`/share/<package>/...`), for `package://` meshes. */
export const SHARE_PATH = "/share";

export async function servePages(): Promise<PageServer> {
  const port = await freePort();
  const share = process.env["CONDA_PREFIX"] ? path.join(process.env["CONDA_PREFIX"], "share") : null;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const isShare = share !== null && url.pathname.startsWith(`${SHARE_PATH}/`);
    const root = isShare ? (share as string) : PAGES_OUT;
    let rel: string;
    try {
      // Package paths may hold spaces and other escaped characters (`package://pkg/My Model/mesh.glb`).
      rel = decodeURIComponent(isShare ? url.pathname.slice(SHARE_PATH.length) : url.pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const file = path.join(root, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const headers: Record<string, string> = { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" };
    // `?csp=1` serves a page under a policy that forbids string evaluation.
    if (url.searchParams.has("csp")) headers["content-security-policy"] = "script-src 'self'";
    if (isIsolated(url.pathname)) {
      headers["cross-origin-opener-policy"] = "same-origin";
      headers["cross-origin-embedder-policy"] = "require-corp";
    }
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
