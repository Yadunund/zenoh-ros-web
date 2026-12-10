// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Reads a file the app is given to load: its own JSON configuration, or an RViz 2 `.rviz` file, which is YAML. The mapping of
// an RViz file to displays, view and tools is `importRviz` of the library; this module parses the YAML and puts the result
// into a configuration, keeping what an RViz file does not hold (the router, the buttons) from the configuration it replaces.

import { importRviz, type RvizImport } from "zenoh-ros-web/viz";
import { parse } from "yaml";
import { parseConfig, TOOL_TYPES, type AppConfig, type DisplayConfig, type PanelConfig, type ToolType } from "./config.js";

/** A configuration that was read, with what the reading left out. */
export interface Loaded {
  config: AppConfig;
  /** One sentence per property or display class that had no counterpart. Empty for the app's own format. */
  warnings: string[];
  /** Which format the file was in. */
  format: "json" | "rviz";
}

/** Whether a file is RViz's: by its name, else by its first character (a JSON file starts with `{`). */
export function isRvizFile(name: string, text: string): boolean {
  if (/\.rviz$/i.test(name) || /\.ya?ml$/i.test(name)) return true;
  if (/\.json$/i.test(name)) return false;
  return !text.trimStart().startsWith("{");
}

/** Reads the text of an RViz file into the pieces of the library's importer. Throws when it is not YAML. */
export function parseRviz(text: string): RvizImport {
  return importRviz(parse(text) as unknown);
}

/**
 * Puts an import into `base`: the imported fixed frame, view, displays (as the displays of the configuration), tools, nav2_rviz_plugins
 * panels and first image panel replace `base`'s; the router, buttons, interfaces and package URLs stay. A tool is offered when the file lists it; a file with
 * no tool that has a counterpart keeps `base`'s tools.
 */
export function applyRviz(imported: RvizImport, base: AppConfig): Loaded {
  const warnings = [...imported.warnings];
  const displays: DisplayConfig[] = imported.displays.map((d) => ({ type: d.type, label: d.label, options: d.options, enabled: d.enabled }));
  let tools: ToolType[] = imported.tools.filter((t) => TOOL_TYPES.includes(t as ToolType)) as ToolType[];
  const panels: PanelConfig[] = imported.panels.map((p) => ({ type: p.type, label: p.label }));
  // RViz's Nav2 Goal tool hands its pose to the Navigation 2 panel; without the panel it is the plain goal tool.
  if (imported.nav2Tools.includes("goal") && panels.some((p) => p.type === "nav2")) tools = tools.map((t) => (t === "goal-pose" ? "nav2-goal" : t));
  if (imported.nav2Tools.includes("costmap-cost")) tools.push("costmap-cost");
  const [first, ...more] = imported.images;
  for (const extra of more) warnings.push(`${extra.label}: only one image panel is drawn; the first one, "${first?.label}", is kept`);
  const view = imported.view ? { ...imported.view } : base.view;
  return {
    format: "rviz",
    warnings,
    config: {
      ...base,
      fixedFrame: imported.fixedFrame ?? base.fixedFrame,
      frames: imported.fixedFrame && !base.frames.includes(imported.fixedFrame) ? [...base.frames, imported.fixedFrame] : base.frames,
      view: view as AppConfig["view"],
      displays,
      tools: tools.length > 0 ? tools : base.tools,
      panels,
      image: first ? { topic: first.topic } : null,
    },
  };
}

/** Reads a file's text in either format; `base` supplies what an RViz file lacks. Throws `ConfigError` or the YAML parser's error. */
export function loadConfigText(name: string, text: string, base: AppConfig): Loaded {
  if (isRvizFile(name, text)) return applyRviz(parseRviz(text), base);
  return { format: "json", warnings: [], config: parseConfig(JSON.parse(text) as unknown) };
}
