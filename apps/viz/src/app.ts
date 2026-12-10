// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The app: a header with the connection, the viewer with its tools, and a column of cards (view,
// tool, displays, actions, image). Everything it shows comes from the configuration.

import { createImagePanel, createViewer, type CreatedViewer, type ImagePanelApi, type ToolEvent, type ToolOptions, type Transform, type ViewerStats, type ViewState } from "zenoh-ros-web/viz";
import { registerNav2Definitions, type DockingSnapshot, type NavigatorSnapshot } from "zenoh-ros-web/nav2";
import type { Node } from "zenoh-ros-web/ros";
import { ButtonRunner } from "./buttons.js";
import { serializeConfig, type AppConfig, type ImageConfig, type ToolType, type ViewConfig } from "./config.js";
import { Connection } from "./connection.js";
import { clear, h } from "./dom.js";
import { DisplayList } from "./displays.js";
import { loadDefinitions, registerDefinitions } from "./interfaces.js";
import { CostTool, Nav2Panels } from "./nav2.js";
import { loadConfigText } from "./rviz.js";
import { buttonsCard, card, configCard, connectionPill, displaysCard, toolsCard, viewCard, type GraphTopicInfo } from "./ui.js";

export type ViewerMode = "auto" | "main" | "worker";

export interface AppOptions {
  config: AppConfig;
  /** The router endpoint (the configuration's, unless overridden). */
  routerUrl: string;
  /** Worker by default. */
  mode?: ViewerMode;
  theme: "light" | "dark";
  /** Where `interfaces/` is served from. */
  base: string;
  root: HTMLElement;
}

/** What a test or the benchmark harness can see and do from outside the page (`window.__vizApp`). */
export interface AppProbe {
  ready: boolean;
  error: string | null;
  /** The viewer's mode once it exists. */
  viewerMode: string | null;
  connection(): string;
  displays(): { key: number; type: string; topic: string | null; enabled: boolean }[];
  tool(): ToolType | null;
  toolEvents(): ToolEvent[];
  stats(): Promise<ViewerStats | null>;
  panelStats(): Promise<Record<string, unknown> | null>;
  /** JS heap of the viewer's Worker, null outside Worker mode. */
  workerHeapBytes(): Promise<number | null>;
  lookupTransform(target: string, source: string): Promise<Transform | null>;
  setView(view: { mode?: "topdown" | "orbit"; scale?: number; target?: { x?: number; y?: number }; yaw?: number; controls?: "rerun" | "rviz"; follow?: { frame: string } | null }): void;
  renderNow(): Promise<void>;
  /** The canvas of the viewer in CSS pixels, relative to the page. */
  canvasRect(): { x: number; y: number; width: number; height: number };
  errors(): string[];
  /** The topics, services and actions of the ROS graph the app's node sees. */
  graph(): { topics: string[]; services: string[]; actions: string[] };
  /** The app's current state (fixed frame, view, displays with their options, tools, buttons) as the JSON object the app loads. */
  exportConfig(): Record<string, unknown>;
  /** Loads the text of a configuration file, JSON or `.rviz`, as the file picker and a drop do; `name` decides the format. */
  loadConfig(name: string, text: string): Promise<{ ok: boolean; warnings: string[]; error: string | null }>;
  /** What the last load left out or approximated. */
  importWarnings(): string[];
  /** The state of the Nav2 and Docking panels; null for a panel the configuration does not have. */
  panels(): { nav2: NavigatorSnapshot | null; docking: DockingSnapshot | null };
}

declare global {
  interface Window {
    __vizApp?: AppProbe;
  }
}

const BACKGROUND = { light: 0xf5f3f1, dark: 0x1c1a18 } as const;

/** The configuration's view for a viewer's state. */
function viewConfigOf(v: ViewState): ViewConfig {
  return { mode: v.mode, scale: v.scale, distance: v.distance, yaw: v.yaw, pitch: v.pitch, target: { ...v.target }, controls: v.controls, follow: v.follow ? { frame: v.follow.frame } : null };
}

/** The view options that put a viewer where a configuration's view says (a top-down view's default heading has +x to the right). */
function viewOptionsOf(c: ViewConfig): Parameters<CreatedViewer["setView"]>[0] {
  const mode = c.mode ?? "topdown";
  return { mode, ...(mode === "topdown" ? { yaw: Math.PI / 2 } : {}), ...c, controls: c.controls ?? "rerun", follow: c.follow ?? null };
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "configuration";

export function startApp(opts: AppOptions): AppProbe {
  let config = opts.config;
  const { root } = opts;
  const errors: string[] = [];
  const toolEvents: ToolEvent[] = [];
  let viewer: CreatedViewer | null = null;
  let panel: ImagePanelApi | null = null;
  let currentTool: ToolType | null = null;
  let node: Node | null = null;
  let graphTopics: GraphTopicInfo[] = [];
  let nav2: Nav2Panels | null = null;
  const costTool = new CostTool(() => node);
  let warnings: string[] = [];

  const probe: AppProbe = {
    ready: false,
    error: null,
    viewerMode: null,
    connection: () => connection.status.state,
    displays: () => list?.summary() ?? [],
    tool: () => currentTool,
    toolEvents: () => toolEvents.slice(),
    stats: async () => (viewer ? viewer.getStats() : null),
    panelStats: async () => (panel ? ((await panel.getStats()) as unknown as Record<string, unknown>) : null),
    workerHeapBytes: async () =>
      viewer?.mode === "worker" ? (((await viewer.getStats()) as { heapBytes?: number | null }).heapBytes ?? null) : null,
    lookupTransform: async (target, source) => {
      if (!viewer) return null;
      try {
        return await viewer.lookupTransform(target, source);
      } catch {
        return null;
      }
    },
    setView: (view) => viewer?.setView(view),
    renderNow: async () => viewer?.renderNow(),
    canvasRect: () => {
      const r = canvas.getBoundingClientRect();
      return { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height };
    },
    errors: () => errors.slice(),
    graph: () => ({
      topics: node?.graph.topics().map((t) => t.name) ?? [],
      services: node?.graph.services().map((x) => x.name) ?? [],
      actions: node?.graph.actions().map((x) => x.name) ?? [],
    }),
    exportConfig: () => serializeConfig(currentConfig()),
    loadConfig: (name, text) => loadText(name, text),
    importWarnings: () => warnings.slice(),
    panels: () => ({ nav2: nav2?.navigator?.snapshot() ?? null, docking: nav2?.docking?.snapshot() ?? null }),
  };
  window.__vizApp = probe;

  const fail = (message: string): void => {
    errors.push(message);
    console.error(message);
    notice.textContent = message;
    notice.hidden = false;
  };

  const connection = new Connection(opts.routerUrl);
  const pill = connectionPill(opts.routerUrl);
  connection.onStatus((s) => pill.update(s));
  pill.update(connection.status);

  const canvas = h("canvas", { class: "view", "aria-label": "3D view", tabindex: "0" });
  const notice = h("div", { class: "notice", role: "alert", hidden: true });
  const stage = h("div", { class: "stage" }, canvas, notice);
  const side = h("aside", { class: "side" });
  const heading = h("h1", {}, config.title);
  const header = h("header", { class: "bar" }, heading, pill.el);
  clear(root);
  root.append(h("div", { class: "app" }, header, h("main", { class: "main" }, stage, side)));

  let list: DisplayList | null = null;
  let displays: ReturnType<typeof displaysCard> | null = null;
  let tools = makeTools();
  let view = makeView();
  let runners = config.buttons.map((b) => new ButtonRunner(b, () => node));
  let buttons = buttonsCard(runners);
  let imageCard: HTMLElement | null = null;

  function makeTools(): ReturnType<typeof toolsCard> {
    return toolsCard(config.tools, (tool) => selectTool(tool));
  }

  function makeView(): ReturnType<typeof viewCard> {
    const card = viewCard({
      fixedFrame: config.fixedFrame,
      frames: config.frames,
      mode: config.view.mode ?? "topdown",
      followFrame: config.view.follow?.frame ?? null,
      following: config.view.follow != null,
      setFollow: (on) => {
        viewer?.setView({ follow: on && config.view.follow ? { frame: config.view.follow.frame } : null });
        card.setFollow(on);
      },
      setFrame: (f) => viewer?.setFixedFrame(f),
      setMode: (mode) => {
        viewer?.setView({ mode });
        card.setMode(mode);
      },
    });
    return card;
  }

  /** The library tool behind an app tool: the two of nav2_rviz_plugins are the goal and point tools without publishing. */
  function toolOptions(tool: ToolType): ToolOptions {
    if (tool === "nav2-goal") return { type: "goal-pose", publish: false };
    if (tool === "costmap-cost") return { type: "publish-point", publish: false };
    return { type: tool };
  }

  function selectTool(tool: ToolType | null): void {
    currentTool = tool;
    viewer?.setTool(tool ? toolOptions(tool) : null);
    tools.set(tool);
  }

  /** What the app does with a tool event beyond showing it: the Nav2 Goal and Costmap Cost tools act on it. */
  function onToolEvent(e: ToolEvent): void {
    if (e.tool === "goal-pose" && !e.published && currentTool === "nav2-goal") {
      if (!nav2?.goal(e)) fail("the Nav2 Goal tool needs the Navigation 2 panel in the configuration");
      return;
    }
    if (e.tool === "publish-point" && !e.published && currentTool === "costmap-cost") {
      // As RViz's tool with "Single click": the camera takes over after one click.
      selectTool(null);
      tools.note("asking the costmaps");
      void costTool.query(e).then((text) => tools.note(text));
    }
  }

  function makePanels(): void {
    nav2?.dispose();
    nav2 = node && config.panels.length > 0 ? new Nav2Panels(node, config.panels, (target, source) => probe.lookupTransform(target, source)) : null;
  }

  const configUi = configCard({ save: () => download(), load: (file) => void loadFile(file) });

  /** Puts the cards in the side column. */
  function layout(): void {
    clear(side);
    side.append(view.el, tools.el);
    if (displays) side.append(displays.el);
    if (buttons) side.append(buttons);
    if (nav2) side.append(...nav2.cards);
    if (imageCard) side.append(imageCard);
    side.append(configUi.el);
  }

  /** The app's state as a configuration: the live fixed frame, view and displays on what the file said. */
  function currentConfig(): AppConfig {
    return {
      ...config,
      router: opts.routerUrl,
      fixedFrame: viewer?.fixedFrame ?? config.fixedFrame,
      view: viewer ? viewConfigOf(viewer.getView()) : config.view,
      displays: list ? list.entries.map((e) => ({ type: e.type, label: e.label, options: e.options, enabled: e.enabled })) : config.displays,
    };
  }

  function download(): void {
    const text = `${JSON.stringify(serializeConfig(currentConfig()), null, 2)}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = h("a", { href: url, download: `${slug(config.title)}.json` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function loadText(name: string, text: string): Promise<{ ok: boolean; warnings: string[]; error: string | null }> {
    try {
      const loaded = loadConfigText(name, text, currentConfig());
      const extra = loaded.config.router !== opts.routerUrl ? [`the router of the file, ${loaded.config.router}, is not used while the page is connected; the ${opts.routerUrl} connection stays`] : [];
      warnings = [...loaded.warnings, ...extra];
      await applyConfig(loaded.config);
      configUi.report(name, warnings);
      return { ok: true, warnings: warnings.slice(), error: null };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      configUi.fail(`${name}: ${error}`);
      return { ok: false, warnings: [], error };
    }
  }

  async function loadFile(file: File): Promise<void> {
    await loadText(file.name, await file.text());
  }

  /** Makes the running app show a configuration: fixed frame, view, displays, tools, buttons and image panel. */
  async function applyConfig(next: AppConfig): Promise<void> {
    config = next;
    document.title = next.title;
    heading.textContent = next.title;
    viewer?.setFixedFrame(next.fixedFrame);
    viewer?.setView(viewOptionsOf(next.view));
    list?.clear();
    if (list) for (const d of next.displays) list.add(d);
    tools = makeTools();
    view = makeView();
    runners = next.buttons.map((b) => new ButtonRunner(b, () => node));
    buttons = buttonsCard(runners);
    makePanels();
    selectTool(null);
    await setImage(next.image);
    layout();
  }

  /** Shows the image panel for `img`, replacing the previous one; none for null. */
  async function setImage(img: ImageConfig | null): Promise<void> {
    panel?.dispose();
    panel = null;
    imageCard?.remove();
    imageCard = null;
    stage.querySelector(".image-holder")?.remove();
    if (!img || !node) return;
    const imageCanvas = h("canvas", { class: "image-canvas", "aria-label": `Image ${img.topic}`, "data-testid": "image-canvas" });
    const holder = h("div", { class: "image-holder" }, imageCanvas);
    if (img.placement === "center") {
      holder.classList.add("center");
      stage.append(holder);
    } else imageCard = card("Image", holder, h("p", { class: "mono muted topic-line" }, img.topic));
    // The panel draws on the main thread through the app's node: a second Worker WebGL context
    // delays and drops the panel's frames while the viewer's Worker redraws often.
    panel = await createImagePanel({
      canvas: imageCanvas,
      node,
      topic: img.topic,
      mode: "main",
      fit: img.fit ?? "contain",
      ...(img.compressed !== undefined ? { compressed: img.compressed } : {}),
      onError: (e) => fail(e.message),
    });
  }

  // A configuration file dropped anywhere on the page is loaded.
  const app = root.querySelector(".app");
  const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes("Files") ?? false;
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    app?.classList.add("dropping");
  });
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null) app?.classList.remove("dropping");
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    app?.classList.remove("dropping");
    const file = e.dataTransfer?.files[0];
    if (file) void loadFile(file);
  });

  layout();

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const refreshTopics = (n: Node): void => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      graphTopics = n.graph.topics();
      displays?.refresh();
    }, 250);
  };

  async function boot(): Promise<void> {
    node = await connection.start();
    registerNav2Definitions(node);
    const definitions = await loadDefinitions(config.interfaces, opts.base);
    registerDefinitions(node, definitions);
    const n = node;
    n.graph.onChange(() => refreshTopics(n));
    void n.graph.ready.then(() => refreshTopics(n));

    const mode = opts.mode ?? "worker";
    const created = await createViewer({
      canvas,
      url: opts.routerUrl,
      mode,
      worker: () => new Worker(new URL("./viewer-worker.ts", import.meta.url), { type: "module" }),
      fixedFrame: config.fixedFrame,
      background: BACKGROUND[opts.theme],
      view: {
        mode: config.view.mode ?? "topdown",
        // A quarter turn makes +x point right and +y up on screen in the top-down view.
        ...((config.view.mode ?? "topdown") === "topdown" ? { yaw: Math.PI / 2 } : {}),
        ...config.view,
      },
      onToolEvent: (e) => {
        toolEvents.push(e);
        tools.show(e);
        onToolEvent(e);
      },
      onFollowChange: (f) => view.setFollow(f !== null),
      onError: (e) => fail(String(e instanceof Error ? e.message : e)),
    });
    viewer = created;
    probe.viewerMode = created.mode;

    const packageUrls = Object.fromEntries(Object.entries(config.packageUrls).map(([k, v]) => [k, new URL(v, location.href).href]));
    list = new DisplayList(
      created,
      (type) => (type === "robot-model" || type === "effort" ? { packageUrls } : {}),
      fail,
    );
    displays = displaysCard(list, () => graphTopics);
    for (const d of config.displays) list.add(d);
    makePanels();
    layout();
    await setImage(config.image);
    layout();
    await created.renderNow();
    probe.ready = true;
  }

  boot().catch((e: unknown) => {
    probe.error = e instanceof Error ? e.message : String(e);
    fail(probe.error);
  });
  return probe;
}
