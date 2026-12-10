// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The configuration of the app: one JSON file per robot (public/configs/<name>.json), read at start.
// It names the router, the fixed frame, the displays, the tools, the buttons that call services and
// send action goals, an image panel, and the interface definitions the buttons need.

/**
 * The tools: the library's five, and two of nav2_rviz_plugins: `nav2-goal` (a goal pose handed to the Nav2 panel, which sends
 * it as NavigateToPose or adds it to its waypoints) and `costmap-cost` (a click asks both costmaps for the cost there).
 */
export type ToolType = "pose-estimate" | "goal-pose" | "publish-point" | "select" | "measure" | "nav2-goal" | "costmap-cost";

export const TOOL_TYPES: readonly ToolType[] = ["pose-estimate", "goal-pose", "publish-point", "select", "measure", "nav2-goal", "costmap-cost"];

/** The tools offered when a configuration names none. */
export const DEFAULT_TOOLS: readonly ToolType[] = ["pose-estimate", "goal-pose", "publish-point", "select", "measure"];

/** The panels of nav2_rviz_plugins the app draws as cards. */
export type PanelType = "nav2" | "docking" | "selector" | "route-tool";

export const PANEL_TYPES: readonly PanelType[] = ["nav2", "docking", "selector", "route-tool"];

export interface PanelConfig {
  type: PanelType;
  /** The card's title; default the panel's name in RViz. */
  label?: string;
  /**
   * `nav2`: `lifecycleManagers` (default `["lifecycle_manager_nav2"]`) and `baseFrame` (the robot frame of "Store initial_pose",
   * default `base_footprint`). `docking`: `server` (default `docking_server`). `route-tool`: `topic` (default `route_graph`).
   */
  options?: Record<string, unknown>;
}

export interface DisplayConfig {
  /** A display type registered with the viewer (`grid`, `map`, `laser-scan`, ...). */
  type: string;
  /** Name in the display list; default the type. */
  label?: string;
  /** Options of the display (`topic`, `frame` and its own). */
  options?: Record<string, unknown>;
  /** Whether it is shown at start. Default true. */
  enabled?: boolean;
}

export interface ServiceButtonConfig {
  kind: "service";
  label: string;
  service: string;
  /** Full type name, for example `nav2_msgs/srv/ClearEntireCostmap`. */
  type: string;
  request?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface ActionButtonConfig {
  kind: "action";
  label: string;
  action: string;
  /** Full type name, for example `nav2_msgs/action/NavigateToPose`. */
  type: string;
  goal?: Record<string, unknown>;
  timeoutMs?: number;
}

export type ButtonConfig = ServiceButtonConfig | ActionButtonConfig;

export interface ImageConfig {
  topic: string;
  /** A `CompressedImage` topic. Default: true when the topic ends in `/compressed`. */
  compressed?: boolean;
  /** `dock` (default): a card beside the viewer. `center`: floats over the middle of the page. */
  placement?: "dock" | "center";
  fit?: "contain" | "stretch";
}

export interface ViewConfig {
  mode?: "topdown" | "orbit";
  /** Top-down view: pixels per metre. */
  scale?: number;
  /** Orbit view: metres from the focal point. */
  distance?: number;
  /** Radians: the orbit view's angle around z, or the top-down view's heading (default a quarter turn, +x to the right). */
  yaw?: number;
  /** Orbit view: elevation above the ground plane, radians. */
  pitch?: number;
  target?: { x?: number; y?: number; z?: number };
  /** The input mapping: `rerun` (default) or `rviz`. */
  controls?: "rerun" | "rviz";
  /** A TF frame the view follows from the start; the view card offers a switch to follow it again after a pan dropped it. */
  follow?: { frame: string } | null;
}

export interface AppConfig {
  /** The name shown in the header. */
  title: string;
  /** Router WebSocket endpoint. The `router` query parameter overrides it. */
  router: string;
  fixedFrame: string;
  /** Frames offered by the fixed-frame field besides the current one. */
  frames: string[];
  view: ViewConfig;
  displays: DisplayConfig[];
  /** The tools offered. Default: the library's five. */
  tools: ToolType[];
  /** The panels of nav2_rviz_plugins shown as cards. Default none. */
  panels: PanelConfig[];
  buttons: ButtonConfig[];
  image: ImageConfig | null;
  /** Message, service and action types of the buttons that the library does not bundle; their definitions are served at `interfaces/<name>.<kind>`. */
  interfaces: string[];
  /** Package name to base URL of its files, for the meshes of a robot model; a relative URL resolves against the page. */
  packageUrls: Record<string, string>;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(`configuration: ${message}`);
    this.name = "ConfigError";
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function str(o: Obj, key: string, where: string, fallback?: string): string {
  const v = o[key];
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== "string" || v === "") throw new ConfigError(`${where}.${key} must be a non-empty string`);
  return v;
}

function optObj(o: Obj, key: string, where: string): Obj | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new ConfigError(`${where}.${key} must be an object`);
  return v;
}

function list(o: Obj, key: string, where: string): unknown[] {
  const v = o[key];
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new ConfigError(`${where}.${key} must be an array`);
  return v;
}

/** Colour options are written `"#rrggbb"` in a file; the displays take numbers. */
function hex(v: unknown): unknown {
  return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? parseInt(v.slice(1), 16) : v;
}

/**
 * A `colormap` or `scheme` option: a name stays a name; `{ "stops": [{ "t", "color" }] }` takes `"#rrggbb"` colours; `{ "lut": [...] }` is
 * 1024 numbers from 0 to 255 (256 RGBA entries) and is checked here so the error names the field.
 */
function palette(v: unknown, where: string): unknown {
  if (!isObj(v)) return v;
  if (Array.isArray(v["lut"])) {
    const lut = v["lut"] as unknown[];
    if (lut.length !== 1024) throw new ConfigError(`${where}.lut must hold 1024 numbers (256 RGBA entries), not ${lut.length}`);
    if (!lut.every((x) => typeof x === "number" && x >= 0 && x <= 255)) throw new ConfigError(`${where}.lut must hold numbers from 0 to 255`);
    return { lut: Uint8Array.from(lut as number[]) };
  }
  if (Array.isArray(v["stops"])) {
    const stops = (v["stops"] as unknown[]).map((st, i) => {
      if (!isObj(st) || typeof st["t"] !== "number") throw new ConfigError(`${where}.stops[${i}] must be { "t": number, "color": ... }`);
      return { t: st["t"], color: hex(st["color"]) };
    });
    return { stops };
  }
  throw new ConfigError(`${where} must be a name, { "stops": [...] } or { "lut": [...] }`);
}

function colours(options: Obj, where: string): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(options)) {
    out[k] = k === "colormap" || k === "scheme" ? palette(v, `${where}.${k}`) : /color/i.test(k) ? hex(v) : v;
  }
  return out;
}

function parseButton(v: unknown, where: string): ButtonConfig {
  if (!isObj(v)) throw new ConfigError(`${where} must be an object`);
  const label = str(v, "label", where);
  const timeoutMs = typeof v["timeoutMs"] === "number" ? { timeoutMs: v["timeoutMs"] } : {};
  if (v["kind"] === "service") {
    const request = optObj(v, "request", where);
    return { kind: "service", label, service: str(v, "service", where), type: str(v, "type", where), ...(request ? { request } : {}), ...timeoutMs };
  }
  if (v["kind"] === "action") {
    const goal = optObj(v, "goal", where);
    return { kind: "action", label, action: str(v, "action", where), type: str(v, "type", where), ...(goal ? { goal } : {}), ...timeoutMs };
  }
  throw new ConfigError(`${where}.kind must be "service" or "action"`);
}

function parseImage(v: unknown): ImageConfig | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw new ConfigError("image must be an object");
  const placement = v["placement"];
  if (placement !== undefined && placement !== "dock" && placement !== "center") throw new ConfigError('image.placement must be "dock" or "center"');
  const fit = v["fit"];
  if (fit !== undefined && fit !== "contain" && fit !== "stretch") throw new ConfigError('image.fit must be "contain" or "stretch"');
  return {
    topic: str(v, "topic", "image"),
    ...(typeof v["compressed"] === "boolean" ? { compressed: v["compressed"] } : {}),
    ...(placement ? { placement } : {}),
    ...(fit ? { fit } : {}),
  };
}

/** Validates a parsed JSON value and fills the defaults. Throws `ConfigError` naming the offending field. */
export function parseConfig(json: unknown): AppConfig {
  if (!isObj(json)) throw new ConfigError("the file must hold an object");
  const displays = list(json, "displays", "config").map((d, i): DisplayConfig => {
    const where = `displays[${i}]`;
    if (!isObj(d)) throw new ConfigError(`${where} must be an object`);
    const options = optObj(d, "options", where);
    return {
      type: str(d, "type", where),
      ...(typeof d["label"] === "string" ? { label: d["label"] } : {}),
      ...(options ? { options: colours(options, `${where}.options`) } : {}),
      ...(typeof d["enabled"] === "boolean" ? { enabled: d["enabled"] } : {}),
    };
  });
  const tools = json["tools"] === undefined ? [...DEFAULT_TOOLS] : list(json, "tools", "config");
  const panels = list(json, "panels", "config").map((p, i): PanelConfig => {
    const where = `panels[${i}]`;
    if (!isObj(p)) throw new ConfigError(`${where} must be an object`);
    if (!PANEL_TYPES.includes(p["type"] as PanelType)) throw new ConfigError(`${where}.type must be one of ${PANEL_TYPES.join(", ")}`);
    const options = optObj(p, "options", where);
    return { type: p["type"] as PanelType, ...(typeof p["label"] === "string" ? { label: p["label"] } : {}), ...(options ? { options } : {}) };
  });
  for (const t of tools) if (!TOOL_TYPES.includes(t as ToolType)) throw new ConfigError(`tools: unknown tool ${JSON.stringify(t)}; known: ${TOOL_TYPES.join(", ")}`);
  const view = optObj(json, "view", "config") ?? {};
  if (view["mode"] !== undefined && view["mode"] !== "topdown" && view["mode"] !== "orbit") throw new ConfigError('view.mode must be "topdown" or "orbit"');
  if (view["controls"] !== undefined && view["controls"] !== "rerun" && view["controls"] !== "rviz") throw new ConfigError('view.controls must be "rerun" or "rviz"');
  const follow = view["follow"];
  if (follow !== undefined && follow !== null) {
    const frame = typeof follow === "object" ? (follow as Obj)["frame"] : undefined;
    if (typeof frame !== "string" || frame === "") throw new ConfigError('view.follow must be null or { "frame": "<frame>" }');
  }
  const packageUrls = optObj(json, "packageUrls", "config") ?? {};
  for (const [k, v] of Object.entries(packageUrls)) if (typeof v !== "string") throw new ConfigError(`packageUrls.${k} must be a string`);
  return {
    title: str(json, "title", "config", "Visualizer"),
    router: str(json, "router", "config"),
    fixedFrame: str(json, "fixedFrame", "config", "map"),
    frames: list(json, "frames", "config").map((f, i) => {
      if (typeof f !== "string") throw new ConfigError(`frames[${i}] must be a string`);
      return f;
    }),
    view: view as ViewConfig,
    displays,
    tools: tools as ToolType[],
    panels,
    buttons: list(json, "buttons", "config").map((b, i) => parseButton(b, `buttons[${i}]`)),
    image: parseImage(json["image"]),
    interfaces: list(json, "interfaces", "config").map((n, i) => {
      if (typeof n !== "string" || !/^[\w]+\/(msg|srv|action)\/\w+$/.test(n)) throw new ConfigError(`interfaces[${i}] must be a full type name such as pkg/srv/Name`);
      return n;
    }),
    packageUrls: packageUrls as Record<string, string>,
  };
}

/** Where a configuration is read from: a bare name is `configs/<name>.json` beside the page; anything with a `/` or `.json` is a URL. */
export function configUrl(name: string, base: string): string {
  return new URL(/[/.]/.test(name) ? name : `configs/${name}.json`, base).href;
}

export async function loadConfig(name: string, base: string): Promise<AppConfig> {
  const url = configUrl(name, base);
  const res = await fetch(url);
  if (!res.ok) throw new ConfigError(`${url}: HTTP ${res.status}`);
  return parseConfig(await res.json());
}

const toHex = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;

/** A colour option as a file holds it: a 0xRRGGBB number becomes `"#rrggbb"`. */
function hexOf(v: unknown): unknown {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffff ? toHex(v) : v;
}

/** The inverse of `palette`: stop colours as `"#rrggbb"`, a table as a plain array of numbers. */
function paletteJson(v: unknown): unknown {
  if (!isObj(v)) return v;
  if (v["lut"] instanceof Uint8Array || Array.isArray(v["lut"])) return { lut: Array.from(v["lut"] as ArrayLike<number>) };
  if (Array.isArray(v["stops"])) return { stops: (v["stops"] as unknown[]).map((st) => (isObj(st) ? { ...st, color: hexOf(st["color"]) } : st)) };
  return v;
}

function optionsJson(options: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(options)) {
    if (v === undefined) continue;
    out[k] = k === "colormap" || k === "scheme" ? paletteJson(v) : /color/i.test(k) ? hexOf(v) : v;
  }
  return out;
}

/**
 * A configuration as the JSON object a file holds, the inverse of `parseConfig`: colours as `"#rrggbb"`, tables as arrays of
 * numbers, nothing left undefined. `parseConfig(serializeConfig(c))` equals `c`, also after a pass through `JSON.stringify`.
 */
export function serializeConfig(config: AppConfig): Record<string, unknown> {
  return {
    title: config.title,
    router: config.router,
    fixedFrame: config.fixedFrame,
    frames: [...config.frames],
    view: { ...config.view, ...(config.view.target ? { target: { ...config.view.target } } : {}) },
    displays: config.displays.map((d) => ({
      type: d.type,
      ...(d.label !== undefined ? { label: d.label } : {}),
      ...(d.options ? { options: optionsJson(d.options) } : {}),
      ...(d.enabled !== undefined ? { enabled: d.enabled } : {}),
    })),
    tools: [...config.tools],
    ...(config.panels.length > 0 ? { panels: config.panels.map((p) => ({ ...p, ...(p.options ? { options: { ...p.options } } : {}) })) } : {}),
    buttons: config.buttons.map((b) => ({ ...b })),
    ...(config.image ? { image: { ...config.image } } : {}),
    interfaces: [...config.interfaces],
    packageUrls: { ...config.packageUrls },
  };
}
