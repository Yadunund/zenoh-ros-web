// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Size of the files a page loads for its transport, raw and gzip-compressed.

import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { PAGES_OUT } from "./paths.js";

export interface BundleFile {
  file: string;
  rawBytes: number;
  gzipBytes: number;
}

export interface BundleSize {
  files: BundleFile[];
  rawBytes: number;
  gzipBytes: number;
}

/** Totals the sizes of the given files; paths are relative to the pages output directory. */
export function sumBundle(files: BundleFile[]): BundleSize {
  return {
    files,
    rawBytes: files.reduce((n, f) => n + f.rawBytes, 0),
    gzipBytes: files.reduce((n, f) => n + f.gzipBytes, 0),
  };
}

export function measureBundle(files: string[], root: string = PAGES_OUT): BundleSize {
  return sumBundle(
    files.map((file) => {
      const data = readFileSync(path.join(root, file));
      return { file, rawBytes: data.byteLength, gzipBytes: gzipSync(data, { level: 9 }).byteLength };
    }),
  );
}
