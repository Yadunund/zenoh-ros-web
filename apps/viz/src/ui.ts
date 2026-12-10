// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The cards of the side column. Each builder returns its element and, where the app has to update it
// later, a function that does.

import { CATALOG, hasTopic, suitableTopics } from "./catalog.js";
import type { ButtonRunner } from "./buttons.js";
import type { ToolEvent } from "zenoh-ros-web/viz";
import type { ToolType } from "./config.js";
import { clear, h } from "./dom.js";
import type { DisplayEntry, DisplayList } from "./displays.js";
import type { LinkStatus } from "./connection.js";

export const TOOL_LABELS: Record<ToolType, string> = {
  "pose-estimate": "2D Pose Estimate",
  "goal-pose": "2D Goal Pose",
  "publish-point": "Publish Point",
  select: "Select",
  measure: "Measure",
  "nav2-goal": "Nav2 Goal",
  "costmap-cost": "Costmap Cost",
};

const TOOL_HINTS: Record<ToolType | "camera", string> = {
  camera: "Drag to move the camera.",
  "pose-estimate": "Press on the ground to place, drag to turn, release to publish.",
  "goal-pose": "Press on the ground to place, drag to turn, release to publish.",
  "publish-point": "Press on the ground to place, drag to turn, release to publish.",
  select: "Click to pick what is under the cursor, drag a box to pick several, Escape to clear.",
  measure: "Click two points to measure between them; a third click starts over, Escape clears.",
  "nav2-goal": "Press on the ground to place, drag to turn, release: the Navigation 2 panel sends the goal, or adds it to its waypoints.",
  "costmap-cost": "Click a point to ask the local and global costmaps for its cost.",
};

const metres = (v: number): string => v.toFixed(2);

/** One line for each thing a select or measure event reports, for the tool card; an empty string for a tool that publishes. */
export function describeToolEvent(e: ToolEvent): string {
  if (e.tool === "measure") return e.distance === null || e.start === null || e.end === null ? "" : `${e.distance.toFixed(3)} m  from (${metres(e.start.x)}, ${metres(e.start.y)}, ${metres(e.start.z)}) to (${metres(e.end.x)}, ${metres(e.end.y)}, ${metres(e.end.z)})`;
  if (e.tool !== "select") return "";
  const lines = e.hits.slice(0, 6).map((h) => {
    const d = h.details;
    const where = `(${metres(h.x)}, ${metres(h.y)}, ${metres(h.z)})`;
    const name = h.displayType ?? "scene";
    const topic = h.topic ? ` ${h.topic}` : "";
    if (!d) return `${name}${topic}  ${where}`;
    switch (d.kind) {
      case "point-cloud":
        return `${name}${topic}  point ${d.index}  ${where}  ${Object.entries(d.fields).filter(([k]) => k !== "x" && k !== "y" && k !== "z").map(([k, v]) => `${k} ${Number(v.toFixed(3))}`).join(" ")}`.trimEnd();
      case "laser-scan":
        return `${name}${topic}  beam ${d.index}  range ${d.range.toFixed(3)} m`;
      case "marker":
        return `${name}${topic}  ${d.ns}/${d.id}  ${where}`;
      case "interactive-marker":
        return `${name}${topic}  ${d.marker}/${d.control || "-"}  ${where}`;
      case "map":
        return `${name}${topic}  cell ${d.column}, ${d.row}  value ${d.value}`;
      case "pose":
        return `${name}${topic}  pose ${d.index}  ${where}`;
      case "tf-frame":
        return `${name}  frame ${d.frame}`;
    }
  });
  if (e.total > lines.length) lines.push(`and ${e.total - lines.length} more`);
  return lines.join("\n");
}

export interface GraphTopicInfo {
  name: string;
  types: readonly string[];
}

export function card(title: string, ...body: (Node | null)[]): HTMLElement {
  return h("section", { class: "card" }, h("h2", {}, title), ...body);
}

export function connectionPill(url: string): { el: HTMLElement; update(s: LinkStatus): void } {
  const dot = h("span", { class: "dot", "aria-hidden": "true" });
  const label = h("span", { class: "pill-label" });
  const el = h("div", { class: "status", role: "status", "data-testid": "connection", title: url }, dot, label, h("span", { class: "mono muted url" }, url.replace(/^wss?:\/\//, "")));
  return {
    el,
    update(s) {
      el.dataset["state"] = s.state;
      label.textContent = s.state === "open" ? "Connected" : s.state === "closed" ? "Disconnected" : s.attempt > 0 ? `${s.state === "connecting" ? "Connecting" : "Reconnecting"} (${s.attempt})` : "Connecting";
    },
  };
}

export function toolsCard(tools: readonly ToolType[], select: (tool: ToolType | null) => void): { el: HTMLElement; set(tool: ToolType | null): void; show(event: ToolEvent): void; note(text: string): void } {
  const row = h("div", { class: "segmented", role: "group", "aria-label": "Tool" });
  const buttons = new Map<ToolType | "camera", HTMLButtonElement>();
  const add = (key: ToolType | "camera", label: string): void => {
    const b = h("button", { type: "button", class: "pill", "aria-pressed": "false", "data-tool": key, onclick: () => select(key === "camera" ? null : key) }, label);
    buttons.set(key, b);
    row.append(b);
  };
  add("camera", "Camera");
  for (const t of tools) add(t, TOOL_LABELS[t]);
  const hint = h("p", { class: "hint" }, TOOL_HINTS.camera);
  const result = h("pre", { class: "mono tool-result", "data-testid": "tool-result", "aria-live": "polite", hidden: true });
  const set = (tool: ToolType | null): void => {
    for (const [key, b] of buttons) b.setAttribute("aria-pressed", String(key === (tool ?? "camera")));
    hint.textContent = TOOL_HINTS[tool ?? "camera"];
    result.hidden = true;
  };
  set(null);
  const show = (event: ToolEvent): void => {
    const text = describeToolEvent(event);
    result.textContent = text;
    result.hidden = text === "";
  };
  const note = (text: string): void => {
    result.textContent = text;
    result.hidden = text === "";
  };
  return { el: card("Tool", row, hint, result), set, show, note };
}

export function viewCard(opts: {
  fixedFrame: string;
  frames: readonly string[];
  mode: "topdown" | "orbit";
  /** The frame the follow switch toggles; without one there is no switch. */
  followFrame: string | null;
  /** Whether the view follows `followFrame` at the start. */
  following: boolean;
  setFrame(frame: string): void;
  setMode(mode: "topdown" | "orbit"): void;
  setFollow(follow: boolean): void;
}): { el: HTMLElement; setMode(mode: "topdown" | "orbit"): void; setFollow(follow: boolean): void } {
  const list = h("datalist", { id: "frames" }, ...[...new Set([opts.fixedFrame, ...opts.frames])].map((f) => h("option", { value: f })));
  const input = h("input", { type: "text", class: "mono field", value: opts.fixedFrame, list: "frames", "aria-label": "Fixed frame", "data-testid": "fixed-frame", spellcheck: "false", autocomplete: "off" });
  const commit = (): void => {
    const v = input.value.trim();
    if (v !== "") opts.setFrame(v);
  };
  input.addEventListener("change", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commit();
  });
  const modes = new Map<string, HTMLButtonElement>();
  const row = h("div", { class: "segmented", role: "group", "aria-label": "View" });
  for (const [m, label] of [
    ["topdown", "Top-down"],
    ["orbit", "Orbit"],
  ] as const) {
    const b = h("button", { type: "button", class: "pill", "aria-pressed": "false", "data-view": m, onclick: () => opts.setMode(m) }, label);
    modes.set(m, b);
    row.append(b);
  }
  const setMode = (mode: "topdown" | "orbit"): void => {
    for (const [m, b] of modes) b.setAttribute("aria-pressed", String(m === mode));
  };
  setMode(opts.mode);
  let follow: HTMLButtonElement | null = null;
  if (opts.followFrame) {
    const toggle = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(opts.following), "aria-label": `Follow ${opts.followFrame}`, "data-testid": "follow", onclick: () => opts.setFollow(toggle.getAttribute("aria-checked") !== "true") });
    follow = toggle;
  }
  const setFollow = (on: boolean): void => follow?.setAttribute("aria-checked", String(on));
  const followRow = opts.followFrame ? h("div", { class: "row" }, h("span", { class: "muted" }, "Follow ", h("span", { class: "mono" }, opts.followFrame)), follow as HTMLElement) : null;
  return { el: card("View", h("label", { class: "row" }, h("span", { class: "muted" }, "Fixed frame"), input, list), followRow, row), setMode, setFollow };
}

export function displaysCard(list: DisplayList, topics: () => readonly GraphTopicInfo[]): { el: HTMLElement; refresh(): void } {
  const rows = h("ul", { class: "displays", "data-testid": "displays" });
  const empty = h("p", { class: "hint" }, "No displays.");

  const topicInput = (entry: DisplayEntry, datalistId: string): HTMLElement => {
    const current = typeof entry.options["topic"] === "string" ? entry.options["topic"] : "";
    const input = h("input", { type: "text", class: "mono field topic", value: current, list: datalistId, "aria-label": `Topic of ${entry.label}`, spellcheck: "false", autocomplete: "off", placeholder: "topic" });
    const commit = (): void => {
      const v = input.value.trim();
      if (v !== "" && v !== current) list.setTopic(entry.key, v);
    };
    input.addEventListener("change", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commit();
    });
    return input;
  };

  const row = (entry: DisplayEntry): HTMLElement => {
    const id = `topics-${entry.key}`;
    const toggle = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(entry.enabled), "aria-label": `Show ${entry.label}`, onclick: () => list.setEnabled(entry.key, !entry.enabled) });
    const datalist = h("datalist", { id }, ...suitableTopics(entry.type, topics()).map((t) => h("option", { value: t })));
    return h(
      "li",
      { class: "display", "data-key": entry.key, "data-type": entry.type, "data-enabled": String(entry.enabled) },
      toggle,
      h("div", { class: "display-name" }, h("span", {}, entry.label), h("span", { class: "mono muted" }, entry.type)),
      hasTopic(entry.type) ? topicInput(entry, id) : null,
      hasTopic(entry.type) ? datalist : null,
      h("button", { type: "button", class: "icon", "aria-label": `Remove ${entry.label}`, onclick: () => list.remove(entry.key) }, "×"),
    );
  };

  const refresh = (): void => {
    // Rows keep a focused topic field while the graph changes under them.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && rows.contains(active)) return;
    clear(rows);
    for (const e of list.entries) rows.append(row(e));
    empty.hidden = list.entries.length > 0;
  };

  const typeSelect = h("select", { class: "field", "aria-label": "Display type", "data-testid": "add-type" }, ...CATALOG.map((c) => h("option", { value: c.type }, c.label)));
  const topicField = h("input", { type: "text", class: "mono field", list: "add-topics", placeholder: "topic", "aria-label": "Topic of the new display", "data-testid": "add-topic", spellcheck: "false", autocomplete: "off" });
  const addTopics = h("datalist", { id: "add-topics" });
  const syncAdd = (): void => {
    const type = typeSelect.value;
    topicField.hidden = !hasTopic(type);
    clear(addTopics);
    for (const t of suitableTopics(type, topics())) addTopics.append(h("option", { value: t }));
    const def = CATALOG.find((c) => c.type === type)?.defaultTopic;
    topicField.placeholder = def ?? "topic";
  };
  typeSelect.addEventListener("change", () => {
    topicField.value = "";
    syncAdd();
  });
  const add = h(
    "button",
    {
      type: "button",
      class: "pill primary",
      "data-testid": "add-display",
      onclick: () => {
        const type = typeSelect.value;
        const entry = CATALOG.find((c) => c.type === type);
        const topic = topicField.value.trim() || entry?.defaultTopic;
        list.add({ type, options: hasTopic(type) && topic ? { topic } : {} });
        topicField.value = "";
      },
    },
    "Add",
  );
  syncAdd();
  list.onChange(refresh);
  refresh();
  const el = card("Displays", rows, empty, h("div", { class: "add" }, typeSelect, topicField, addTopics, add));
  return {
    el,
    refresh() {
      refresh();
      syncAdd();
    },
  };
}

/** The card to save the configuration, load one, and list what loading left out. */
export function configCard(opts: { save(): void; load(file: File): void }): { el: HTMLElement; report(source: string, warnings: readonly string[]): void; fail(message: string): void } {
  const input = h("input", { type: "file", accept: ".json,.rviz,.yaml,.yml,application/json", hidden: true, "data-testid": "config-file", "aria-label": "Configuration file" });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) opts.load(file);
    input.value = "";
  });
  const save = h("button", { type: "button", class: "pill", "data-testid": "config-save", onclick: () => opts.save() }, "Save");
  const load = h("button", { type: "button", class: "pill", "data-testid": "config-load", onclick: () => input.click() }, "Load");
  const status = h("p", { class: "hint", role: "status", "data-testid": "config-status", hidden: true });
  const warnings = h("ul", { class: "warnings", "data-testid": "import-warnings", hidden: true });
  const report = (source: string, list: readonly string[]): void => {
    clear(warnings);
    for (const w of list) warnings.append(h("li", {}, w));
    warnings.hidden = list.length === 0;
    status.textContent = list.length === 0 ? `Loaded ${source}.` : `Loaded ${source}; ${list.length} ${list.length === 1 ? "item was" : "items were"} left out or approximated.`;
    status.hidden = false;
    status.dataset["state"] = "ok";
  };
  const fail = (message: string): void => {
    clear(warnings);
    warnings.hidden = true;
    status.textContent = message;
    status.hidden = false;
    status.dataset["state"] = "error";
  };
  return {
    el: card("Configuration", h("div", { class: "segmented" }, save, load, input), h("p", { class: "hint" }, "Save the fixed frame, view, displays and tools as JSON. Load a JSON file or an RViz .rviz file, or drop one on the page."), status, warnings),
    report,
    fail,
  };
}

export function buttonsCard(runners: readonly ButtonRunner[]): HTMLElement | null {
  if (runners.length === 0) return null;
  const list = h("ul", { class: "buttons" });
  for (const r of runners) {
    const status = h("span", { class: "mono muted result", "aria-live": "polite", "data-testid": "button-status" });
    const run = h("button", { type: "button", class: "pill", "data-testid": "button", "data-label": r.config.label, onclick: () => void r.run() }, r.config.label);
    const cancel = h("button", { type: "button", class: "pill quiet", hidden: true, "data-testid": "button-cancel", onclick: () => void r.cancel() }, "Cancel");
    const li = h("li", { class: "button-row", "data-kind": r.config.kind, "data-state": "idle" }, h("div", { class: "button-actions" }, run, cancel), status);
    r.onReport((rep) => {
      li.dataset["state"] = rep.state;
      status.textContent = rep.text;
      cancel.hidden = !rep.cancellable;
      run.disabled = rep.state === "working";
    });
    list.append(li);
  }
  return card("Actions", list);
}
