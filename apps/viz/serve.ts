// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Serves the built app (`dist/`) and, under `/share/`, the share directory of the ROS installation, so
// that `package://` meshes of a robot model load over HTTP. Run with `npm run serve -- [--port N]
// [--host H] [--share DIR] [--dir DIR]`; `viz-app` in pixi.toml builds first.

import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".dae": "model/vnd.collada+xml",
  ".stl": "model/stl",
  ".obj": "text/plain",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".action": "text/plain",
  ".srv": "text/plain",
  ".msg": "text/plain",
};

export interface ServeOptions {
  dir?: string;
  /** The directory served as `/share/`; default `<CONDA_PREFIX>/share` when a ROS installation is active. */
  share?: string | null;
  port?: number;
  host?: string;
}

export interface Served {
  origin: string;
  close(): Promise<void>;
}

function resolveIn(root: string, urlPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const file = path.resolve(root, `.${path.posix.normalize(`/${rel}`)}`);
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

export async function serve(opts: ServeOptions = {}): Promise<Served> {
  const dir = path.resolve(opts.dir ?? path.join(HERE, "dist"));
  const prefix = process.env["CONDA_PREFIX"];
  const shareDir = opts.share === undefined ? (prefix ? path.join(prefix, "share") : null) : opts.share;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let file: string | null;
    if (shareDir && url.pathname.startsWith("/share/")) file = resolveIn(shareDir, url.pathname.slice("/share/".length));
    else file = resolveIn(dir, url.pathname === "/" ? "/index.html" : url.pathname);
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve);
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    origin: `http://${opts.host ?? "127.0.0.1"}:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: "string", default: "8080" }, host: { type: "string", default: "127.0.0.1" }, share: { type: "string" }, dir: { type: "string" } } });
  const served = await serve({ port: Number(values.port), host: values.host ?? "127.0.0.1", ...(values.dir ? { dir: values.dir } : {}), ...(values.share ? { share: values.share } : {}) });
  console.log(`serving ${served.origin}/?config=nav2`);
  const stop = (): void => void served.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
