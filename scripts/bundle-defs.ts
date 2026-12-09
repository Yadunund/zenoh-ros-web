// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Generates src/cdr/standard-definitions.ts from the interface definitions in the ROS installation
// of the pixi environment, and test/fixtures/cdr/type-hashes.json from the type hashes ROS installed
// next to them. Run with `pixi run bundle-defs`; the library needs no ROS at runtime.
//
// `--set nav2` generates src/nav2/definitions.ts and test/fixtures/cdr/nav2-type-hashes.json instead:
// every interface of nav2_msgs and the interfaces of other packages that Nav2's servers use
// (`NAV2_EXTRAS`). nav2_msgs is installed in the `viz` environment: `pixi run -e viz bundle-nav2-defs`.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGES = [
  "action_msgs",
  "builtin_interfaces",
  "diagnostic_msgs",
  "example_interfaces",
  "geometry_msgs",
  "map_msgs",
  "nav_msgs",
  "point_cloud_interfaces",
  "rcl_interfaces",
  "rosgraph_msgs",
  "sensor_msgs",
  "service_msgs",
  "shape_msgs",
  "statistics_msgs",
  "std_msgs",
  "tf2_msgs",
  "unique_identifier_msgs",
  "visualization_msgs",
];

/** Interfaces outside nav2_msgs that the Nav2 servers use: the lifecycle manager's `is_active` service. */
export const NAV2_EXTRAS = ["std_srvs/srv/Trigger"];

const set = process.argv.includes("--set") ? process.argv[process.argv.indexOf("--set") + 1] : "standard";
if (set !== "standard" && set !== "nav2") throw new Error(`unknown --set ${set}; known: standard, nav2`);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const prefix = process.env["CONDA_PREFIX"];
if (!prefix) throw new Error("CONDA_PREFIX is not set; run through pixi run bundle-defs");

/** Drops comments and blank lines; the text keeps constants, fields and defaults. */
function compact(text: string): string {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let quote: string | null = null;
    let end = raw.length;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i] as string;
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "#") {
        end = i;
        break;
      }
    }
    const line = raw.slice(0, end).trim().replace(/\s+/g, " ");
    if (line !== "") out.push(line);
  }
  return out.join("\n");
}

const definitions: Record<string, string> = {};
const hashes: Record<string, string> = {};

/** Reads one interface file (`<share>/<pkg>/<kind>/<file>`) and the type hashes installed beside it. */
function readInterface(pkg: string, kind: string, file: string): void {
  const dir = path.join(prefix as string, "share", pkg, kind);
  const name = `${pkg}/${kind}/${file.slice(0, -kind.length - 1)}`;
  definitions[name] = compact(readFileSync(path.join(dir, file), "utf8"));
  const json = JSON.parse(readFileSync(path.join(dir, file.replace(/\.[a-z]+$/, ".json")), "utf8")) as {
    type_hashes: { type_name: string; hash_string: string }[];
  };
  for (const h of json.type_hashes) hashes[h.type_name] = h.hash_string;
}

const packages = set === "nav2" ? ["nav2_msgs"] : PACKAGES;
for (const pkg of packages) {
  for (const kind of ["msg", "srv", "action"] as const) {
    let files: string[];
    try {
      files = readdirSync(path.join(prefix, "share", pkg, kind)).filter((f) => f.endsWith(`.${kind}`));
    } catch {
      continue;
    }
    for (const f of files) readInterface(pkg, kind, f);
  }
}
/** Interfaces of the nav2 set that use a package outside the bundled ones (FollowGPSWaypoints uses geographic_msgs); they are left out. */
const skipped: string[] = [];
if (set === "nav2") {
  const known = new Set([...PACKAGES, "nav2_msgs", ...NAV2_EXTRAS.map((n) => n.split("/")[0] as string)]);
  for (const [name, text] of Object.entries(definitions)) {
    const used = [...text.matchAll(/^([a-z][a-z0-9_]*)\/[A-Z]\w*/gm)].map((m) => m[1] as string);
    if (used.some((pkg) => !known.has(pkg))) {
      skipped.push(name);
      delete definitions[name];
    }
  }
}
if (set === "nav2") {
  if (Object.keys(definitions).length === 0) throw new Error(`nav2_msgs is not installed in ${prefix}; run through pixi run -e viz bundle-nav2-defs`);
  for (const extra of NAV2_EXTRAS) {
    const [pkg, kind, type] = extra.split("/") as [string, string, string];
    readInterface(pkg, kind, `${type}.${kind}`);
  }
}

const names = Object.keys(definitions).sort();
const body = names.map((n) => `  ${JSON.stringify(n)}: ${JSON.stringify(definitions[n])},`).join("\n");
const hashDir = path.join(root, "test/fixtures/cdr");
mkdirSync(hashDir, { recursive: true });
const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : 1)));
if (set === "nav2") {
  writeFileSync(
    path.join(root, "src/nav2/definitions.ts"),
    `// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Generated by scripts/bundle-defs.ts (--set nav2) from the interface definitions of nav2_msgs (Apache-2.0)
// and ${NAV2_EXTRAS.join(", ")}. Do not edit.${skipped.length > 0 ? `\n// Left out, as they use packages that are not bundled: ${skipped.join(", ")}.` : ""}

/** The definition text (.msg, .srv or .action, comments removed) of every interface of nav2_msgs, and of ${NAV2_EXTRAS.join(", ")}, by full name. */
export const NAV2_DEFINITIONS: Readonly<Record<string, string>> = {
${body}
};
`,
  );
  const bundled = new Set([...PACKAGES, "nav2_msgs", ...NAV2_EXTRAS.map((n) => n.split("/")[0] as string)]);
  const kept = Object.fromEntries(Object.entries(sorted).filter(([n]) => bundled.has(n.split("/")[0] as string) && !skipped.some((s) => n === s || n.startsWith(`${s}_`))));
  writeFileSync(path.join(hashDir, "nav2-type-hashes.json"), JSON.stringify(kept, null, 1) + "\n");
  console.log(`${names.length} definitions, ${Object.keys(kept).length} type hashes`);
  process.exit(0);
}
writeFileSync(
  path.join(root, "src/cdr/standard-definitions.ts"),
  `// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Generated by scripts/bundle-defs.ts from the ROS interface definitions of ${PACKAGES.length} packages. Do not edit.

/** The definition text (.msg, .srv or .action, comments removed) of every bundled interface, by full name. */
export const STANDARD_DEFINITIONS: Readonly<Record<string, string>> = {
${body}
};
`,
);

writeFileSync(path.join(hashDir, "type-hashes.json"), JSON.stringify(sorted, null, 1) + "\n");
console.log(`${names.length} definitions, ${Object.keys(hashes).length} type hashes`);
