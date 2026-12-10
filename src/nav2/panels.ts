// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Views of the Nav2 panels in plain DOM: each takes its model, builds its elements once, and updates
// them from the model's snapshots, leaving a focused field alone. The elements carry `nav2-*` classes,
// `data-action` on buttons and `data-field` on inputs; the application styles them.

import type { DockingController, DockingSnapshot } from "./docking.js";
import { button, checkbox, clear, download, el, field, fileButton, rowsTable } from "./dom.js";
import type { Nav2Navigator, NavigatorSnapshot } from "./navigator.js";
import type { RouteToolModel } from "./route-tool.js";
import type { SelectorEntry, SelectorModel } from "./selector.js";
import { waypointsFromYaml, waypointsToYaml, type PlanarPose } from "./waypoints.js";

/** A panel's element and the function that detaches it from its model. */
export interface PanelView {
  /** The panel's root element; append it where it belongs. */
  element: HTMLElement;
  /** Stops following the model and removes the element. The model stays open. */
  dispose(): void;
}

const num = (v: string): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const TITLE: Record<string, string> = { "nav-to-pose": "NavigateToPose", waypoints: "NavigateThroughPoses / Waypoint Following" };

/**
 * The Nav2 panel: the navigation and goal status, the feedback, the behaviour tree field, the Startup / Reset,
 * Pause / Resume and waypoint mode buttons, and two tabs: a typed NavigateToPose goal, and the waypoint list with
 * Add, Save, Load, Pause Waypoint Following, the loop count and "Store initial_pose".
 */
export function createNav2Panel(navigator: Nav2Navigator): PanelView {
  const status = rowsTable("nav2-status");
  const feedback = rowsTable("nav2-feedback");
  const note = el("p", { class: "nav2-note", "data-testid": "nav2-note", "aria-live": "polite" });
  const bt = field("Behavior Tree XML", "behavior-tree", (v) => navigator.setBehaviorTree(v.trim()), { placeholder: "Leave empty for default behavior tree" });
  const pauseResume = button("pause-resume", () => void navigator.pressPauseResume());
  const startReset = button("start-reset", () => void navigator.pressStartReset());
  const mode = button("mode", () => void navigator.pressMode());

  const tabButtons = new Map<string, HTMLButtonElement>();
  const tabBodies = new Map<string, HTMLElement>();
  let shownTab = "nav-to-pose";
  const showTab = (key: string): void => {
    shownTab = key;
    for (const [k, b] of tabButtons) b.setAttribute("aria-selected", String(k === key));
    for (const [k, body] of tabBodies) body.hidden = k !== key;
  };
  const tabList = el("div", { class: "nav2-tabs", role: "tablist" });
  for (const key of ["nav-to-pose", "waypoints"]) {
    const b = el("button", { type: "button", class: "nav2-tab", role: "tab", "data-tab": key, onclick: () => showTab(key) }, TITLE[key] as string);
    tabButtons.set(key, b);
    tabList.append(b);
  }

  // NavigateToPose tab.
  const set = (p: Partial<PlanarPose>): void => navigator.setNavToPose(p);
  const frame = field("Frame ID", "nav-frame", (v) => set({ frameId: v.trim() || "map" }));
  const x = field("Position X", "nav-x", (v) => set({ x: num(v) }), { type: "number", step: "0.1" });
  const y = field("Position Y", "nav-y", (v) => set({ y: num(v) }), { type: "number", step: "0.1" });
  const yaw = field("Yaw (radians)", "nav-yaw", (v) => set({ yaw: num(v) }), { type: "number", step: "0.01" });
  const send = button("nav-to-pose", () => void navigator.sendNavToPose());
  send.textContent = "Start NavigateToPose";
  tabBodies.set("nav-to-pose", el("div", { class: "nav2-tab-body", role: "tabpanel", "data-tab": "nav-to-pose" }, el("div", { class: "nav2-grid" }, frame.element, x.element, y.element, yaw.element), send));

  // Waypoint tab.
  const list = el("ol", { class: "nav2-poses", "data-testid": "nav2-poses" });
  const empty = el("p", { class: "nav2-hint" }, "No poses. Add them with the goal tool or Add Pose.");
  const add = button("add-pose", () => navigator.addPose());
  const save = button("save-waypoints", () => {
    const poses = navigator.snapshot().poses;
    if (poses.length > 0) download("waypoints.yaml", waypointsToYaml(poses), "application/yaml");
  });
  const load = fileButton("Load", "load-waypoints", ".yaml,.yml", (text) => {
    try {
      navigator.appendPoses(waypointsFromYaml(text));
    } catch (e) {
      note.textContent = `Note: ${e instanceof Error ? e.message : String(e)}`;
    }
  });
  const pauseWaypoints = button("pause-waypoints", () => void navigator.pressPauseWaypoints());
  const loops = field("Num of loops", "loops", (v) => navigator.setLoops(v), { type: "text" });
  const storeInitial = checkbox("Store initial_pose", "store-initial-pose", (on) => navigator.setStoreInitialPose(on));
  tabBodies.set(
    "waypoints",
    el(
      "div",
      { class: "nav2-tab-body", role: "tabpanel", "data-tab": "waypoints" },
      el("p", { class: "nav2-label" }, "Accumulated poses:"),
      list,
      empty,
      el("div", { class: "nav2-buttons" }, add, save, load.button, load.input),
      el("p", { class: "nav2-label" }, "Waypoint Following Options:"),
      el("div", { class: "nav2-buttons" }, pauseWaypoints),
      el("div", { class: "nav2-grid" }, loops.element, storeInitial.element),
    ),
  );

  const element = el(
    "section",
    { class: "nav2-panel nav2-navigation", "data-panel": "nav2" },
    status.element,
    feedback.element,
    note,
    bt.element,
    el("div", { class: "nav2-buttons" }, pauseResume, startReset, mode),
    tabList,
    ...tabBodies.values(),
  );

  let posesKey = "";
  let lastTab: string | null = null;
  const renderPoses = (s: NavigatorSnapshot): void => {
    const key = JSON.stringify([s.poses, s.controls.removePose]);
    if (key === posesKey) return;
    // A pose field keeps its focus while the list changes under it.
    if (list.contains(document.activeElement)) return;
    posesKey = key;
    clear(list);
    s.poses.forEach((p, i) => {
      const update = (q: Partial<PlanarPose>): void => navigator.updatePose(i, q);
      const f = field("Frame ID", `pose-${i}-frame`, (v) => update({ frameId: v.trim() || "map" }));
      const px = field("X", `pose-${i}-x`, (v) => update({ x: num(v) }), { type: "number", step: "0.1" });
      const py = field("Y", `pose-${i}-y`, (v) => update({ y: num(v) }), { type: "number", step: "0.1" });
      const pyaw = field("Yaw", `pose-${i}-yaw`, (v) => update({ yaw: num(v) }), { type: "number", step: "0.01" });
      const editable = s.controls.removePose;
      f.set(p.frameId, editable);
      px.set(String(Number(p.x.toFixed(3))), editable);
      py.set(String(Number(p.y.toFixed(3))), editable);
      pyaw.set(String(Number(p.yaw.toFixed(4))), editable);
      const remove = button(`remove-pose`, () => navigator.removePose(i));
      remove.setState("Remove", editable, `Remove pose ${i + 1}`);
      list.append(el("li", { class: "nav2-pose", "data-index": i }, el("span", { class: "nav2-pose-name" }, `Pose ${i + 1}`), f.element, px.element, py.element, pyaw.element, remove));
    });
    empty.hidden = s.poses.length > 0;
  };

  const render = (s: NavigatorSnapshot): void => {
    const c = s.controls;
    const managers = Object.entries(s.managers);
    status.set([
      ...managers.map(([name, v], i) => ({ label: i === 0 ? "Navigation" : name, value: v, tone: v === "active" ? "ok" : "neutral" })),
      { label: "Feedback", value: s.goalStatus.text, tone: s.goalStatus.tone },
    ]);
    feedback.set(s.feedback);
    note.textContent = s.note;
    note.hidden = s.note === "";
    bt.set(s.behaviorTree);
    pauseResume.setState(c.pauseResume.label, c.pauseResume.enabled, c.pauseResume.tooltip);
    startReset.setState(c.startReset.label, c.startReset.enabled, c.startReset.tooltip);
    mode.setState(c.mode.label, c.mode.enabled, c.mode.tooltip);
    for (const [k, b] of tabButtons) b.disabled = c.tab !== k;
    if (c.tab !== null && c.tab !== lastTab) showTab(c.tab);
    lastTab = c.tab;
    if (c.tab === null) showTab(shownTab);
    const navOn = c.tab === "nav-to-pose";
    frame.set(s.navToPose.frameId, navOn);
    x.set(String(s.navToPose.x), navOn);
    y.set(String(s.navToPose.y), navOn);
    yaw.set(String(s.navToPose.yaw), navOn);
    send.disabled = !c.navToPose;
    add.setState("Add Pose", c.addPose);
    save.setState("Save", c.save);
    load.button.disabled = !c.load;
    pauseWaypoints.setState(c.pauseWaypoints.label, c.pauseWaypoints.enabled, c.pauseWaypoints.tooltip);
    loops.set(s.loops, c.loops);
    storeInitial.set(s.storeInitialPose, c.storeInitialPose);
    renderPoses(s);
    element.dataset["state"] = s.state;
  };
  showTab("nav-to-pose");
  render(navigator.snapshot());
  const stop = navigator.onChange(render);
  return {
    element,
    dispose() {
      stop();
      element.remove();
    },
  };
}

/** The Docking panel: the goal status and result, the feedback, the dock fields and the Dock / Undock buttons. */
export function createDockingPanel(controller: DockingController): PanelView {
  const status = rowsTable("docking-status");
  const feedback = rowsTable("docking-feedback");
  const note = el("p", { class: "nav2-note", "data-testid": "docking-note", "aria-live": "polite" });
  const staging = checkbox("Nav. to staging pose", "navigate-to-staging", (on) => controller.setForm({ navigateToStaging: on }));
  const useId = checkbox("Dock id", "use-dock-id", (on) => controller.setForm({ useDockId: on }));
  const dockId = field("Dock id", "dock-id", (v) => controller.setForm({ dockId: v }));
  const type = el("select", { class: "nav2-field", name: "dock-type", "data-field": "dock-type", "aria-label": "Dock type" });
  type.addEventListener("change", () => controller.setForm({ dockType: type.value }));
  const px = field("X", "dock-x", (v) => controller.setForm({ pose: { x: v } }), { type: "number", step: "0.1" });
  const py = field("Y", "dock-y", (v) => controller.setForm({ pose: { y: v } }), { type: "number", step: "0.1" });
  const pyaw = field("θ", "dock-yaw", (v) => controller.setForm({ pose: { yaw: v } }), { type: "number", step: "0.01" });
  const dock = button("dock", () => void controller.pressDock());
  const undock = button("undock", () => void controller.pressUndock());
  const element = el(
    "section",
    { class: "nav2-panel nav2-docking", "data-panel": "docking" },
    status.element,
    feedback.element,
    note,
    el(
      "div",
      { class: "nav2-group" },
      staging.element,
      el("div", { class: "nav2-grid" }, useId.element, dockId.element),
      el("label", { class: "nav2-labelled" }, el("span", { class: "nav2-label" }, "Dock type"), type),
      el("div", { class: "nav2-grid nav2-pose-fields" }, el("span", { class: "nav2-label" }, "Dock pose"), px.element, py.element, pyaw.element),
    ),
    el("div", { class: "nav2-buttons" }, dock, undock),
  );
  let typesKey = "";
  const render = (s: DockingSnapshot): void => {
    status.set([{ label: "Feedback", value: s.result ? `${s.goalStatus.text} ${s.result}` : s.goalStatus.text, tone: s.goalStatus.tone }]);
    feedback.set(s.feedback);
    note.textContent = s.note;
    note.hidden = s.note === "";
    const on = s.controls.fields;
    staging.set(s.form.navigateToStaging, on);
    useId.set(s.form.useDockId, on);
    dockId.set(s.form.dockId, on && s.form.useDockId);
    px.set(s.form.pose.x, on && !s.form.useDockId);
    py.set(s.form.pose.y, on && !s.form.useDockId);
    pyaw.set(s.form.pose.yaw, on && !s.form.useDockId);
    const key = JSON.stringify(s.dockTypes);
    if (key !== typesKey) {
      typesKey = key;
      clear(type);
      for (const t of s.dockTypes) type.append(el("option", { value: t }, t));
    }
    if (s.form.dockType && s.dockTypes.includes(s.form.dockType)) type.value = s.form.dockType;
    type.disabled = !on;
    dock.setState(s.controls.dock.label, s.controls.dock.enabled);
    undock.setState(s.controls.undock.label, s.controls.undock.enabled);
    element.dataset["state"] = s.state;
  };
  render(controller.snapshot());
  const stop = controller.onChange(render);
  return {
    element,
    dispose() {
      stop();
      element.remove();
    },
  };
}

/** The Selector panel: one choice per plugin kind; choosing publishes the plugin on the kind's selector topic. */
export function createSelectorPanel(model: SelectorModel): PanelView {
  const grid = el("div", { class: "nav2-grid nav2-selectors" });
  const selects = new Map<string, HTMLSelectElement>();
  for (const e of model.list()) {
    const s = el("select", { class: "nav2-field", name: e.spec.key, "data-field": e.spec.key, "aria-label": e.spec.label });
    s.addEventListener("change", () => model.select(e.spec.key, s.value));
    selects.set(e.spec.key, s);
    grid.append(el("label", { class: "nav2-labelled" }, el("span", { class: "nav2-label" }, e.spec.label), s));
  }
  const element = el("section", { class: "nav2-panel nav2-selector", "data-panel": "selector" }, grid);
  const keys = new Map<string, string>();
  const render = (entries: SelectorEntry[]): void => {
    for (const e of entries) {
      const s = selects.get(e.spec.key);
      if (!s) continue;
      const key = JSON.stringify(e.choices);
      if (keys.get(e.spec.key) !== key) {
        keys.set(e.spec.key, key);
        clear(s);
        for (const c of e.choices) s.append(el("option", { value: c }, c));
      }
      if (e.choices.includes(e.current)) s.value = e.current;
      s.disabled = e.choices.length === 0;
    }
  };
  render(model.list());
  const stop = model.onChange(render);
  return {
    element,
    dispose() {
      stop();
      element.remove();
    },
  };
}

/**
 * The Route Tool panel: load and save a GeoJSON graph, add a node (X, Y) or an edge (start and end node ids),
 * edit a node's position or an edge's nodes by id, and remove a node or an edge by id. A clicked point fills the
 * X and Y fields.
 */
export function createRouteToolPanel(model: RouteToolModel): PanelView {
  const note = el("p", { class: "nav2-note", "data-testid": "route-note", "aria-live": "polite" });
  const say = (text: string): void => {
    note.textContent = text;
    note.hidden = text === "";
  };
  const kind = (name: string): { element: HTMLElement; node(): boolean } => {
    const node = el("input", { type: "radio", name, value: "node", checked: true, "data-field": `${name}-node` });
    const edge = el("input", { type: "radio", name, value: "edge", "data-field": `${name}-edge` });
    return { element: el("div", { class: "nav2-buttons", role: "radiogroup" }, el("label", { class: "nav2-labelled nav2-checkbox" }, node, "Node"), el("label", { class: "nav2-labelled nav2-checkbox" }, edge, "Edge")), node: () => node.checked };
  };
  const ints = (...v: string[]): number[] | null => {
    const n = v.map((s) => Number(s));
    return v.some((s) => s.trim() === "") || n.some((x) => !Number.isFinite(x)) ? null : n;
  };
  const addKind = kind("route-add");
  const a1 = field("X / start id", "route-add-1", () => undefined);
  const a2 = field("Y / end id", "route-add-2", () => undefined);
  const create = button("route-create", () => {
    const v = ints(a1.input.value, a2.input.value);
    if (!v) return;
    const [p, q] = v as [number, number];
    if (addKind.node()) say(`Added node ${model.addNode(p, q)}.`);
    else {
      const id = model.addEdge(p, q);
      say(id === null ? `No node ${model.graph.node(p) ? q : p}.` : `Added edge ${id}.`);
    }
    a1.input.value = "";
    a2.input.value = "";
  });
  create.textContent = "Create";
  const editKind = kind("route-edit");
  const editId = field("ID", "route-edit-id", () => undefined, { type: "number" });
  const e1 = field("X / start id", "route-edit-1", () => undefined);
  const e2 = field("Y / end id", "route-edit-2", () => undefined);
  const confirm = button("route-confirm", () => {
    const v = ints(editId.input.value, e1.input.value, e2.input.value);
    if (!v) return;
    const [id, p, q] = v as [number, number, number];
    const ok = editKind.node() ? model.moveNode(id, p, q) : model.reconnectEdge(id, p, q);
    say(ok ? `Changed ${editKind.node() ? "node" : "edge"} ${id}.` : `No such ${editKind.node() ? "node" : "edge or node"}.`);
    for (const f of [editId, e1, e2]) f.input.value = "";
  });
  confirm.textContent = "Confirm";
  const removeKind = kind("route-remove");
  const removeId = field("ID", "route-remove-id", () => undefined, { type: "number" });
  const remove = button("route-delete", () => {
    const v = ints(removeId.input.value);
    if (!v) return;
    const id = v[0] as number;
    const ok = removeKind.node() ? model.removeNode(id) : model.removeEdge(id);
    say(ok ? `Removed ${removeKind.node() ? "node" : "edge"} ${id}.` : `No ${removeKind.node() ? "node" : "edge"} ${id}.`);
    removeId.input.value = "";
  });
  remove.textContent = "Delete";
  const load = fileButton("Load", "route-load", ".geojson,.json", (text, name) => {
    try {
      model.load(text);
      say(`Loaded ${name}: ${model.graph.nodes.length} nodes, ${model.graph.edges.length} edges.`);
    } catch (e) {
      say(e instanceof Error ? e.message : String(e));
    }
  });
  const save = button("route-save", () => download("graph.geojson", model.save(), "application/geo+json"));
  save.textContent = "Save";
  const counts = el("p", { class: "nav2-hint", "data-testid": "route-counts" });
  const showCounts = (): void => {
    counts.textContent = `${model.graph.nodes.length} nodes, ${model.graph.edges.length} edges; next id ${model.graph.nextFreeId}.`;
  };
  const element = el(
    "section",
    { class: "nav2-panel nav2-route", "data-panel": "route-tool" },
    el("div", { class: "nav2-buttons" }, load.button, load.input, save),
    counts,
    el("fieldset", { class: "nav2-group" }, el("legend", {}, "Add"), addKind.element, el("div", { class: "nav2-grid" }, a1.element, a2.element), create),
    el("fieldset", { class: "nav2-group" }, el("legend", {}, "Edit"), editKind.element, el("div", { class: "nav2-grid" }, editId.element, e1.element, e2.element), confirm),
    el("fieldset", { class: "nav2-group" }, el("legend", {}, "Remove"), removeKind.element, el("div", { class: "nav2-grid" }, removeId.element), remove),
    note,
  );
  note.hidden = true;
  showCounts();
  const stops = [
    model.onChange(showCounts),
    model.onClickedPoint((p) => {
      a1.input.value = p.x.toFixed(6);
      a2.input.value = p.y.toFixed(6);
      e1.input.value = p.x.toFixed(6);
      e2.input.value = p.y.toFixed(6);
    }),
  ];
  return {
    element,
    dispose() {
      for (const s of stops) s();
      element.remove();
    },
  };
}
