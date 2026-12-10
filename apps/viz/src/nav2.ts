// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The panels and tools of nav2_rviz_plugins in the app: the library's models and views
// (`zenoh-ros-web/nav2`) on the app's node, each panel in a card. The Nav2 Goal tool hands its pose to the
// Nav2 panel; the Costmap Cost tool asks both costmaps for the cost of the clicked point.

import {
  CostmapCostClient,
  createDockingPanel,
  createNav2Panel,
  createRouteToolPanel,
  createSelectorPanel,
  DockingController,
  formatCosts,
  Nav2Navigator,
  RouteToolModel,
  SelectorModel,
  yawOf,
  type PanelView,
  type PlanarPose,
} from "zenoh-ros-web/nav2";
import type { Node } from "zenoh-ros-web/ros";
import type { PublishToolEvent, Transform } from "zenoh-ros-web/viz";
import type { PanelConfig, PanelType } from "./config.js";
import { card } from "./ui.js";

export const PANEL_TITLES: Record<PanelType, string> = { nav2: "Navigation 2", docking: "Docking", selector: "Selector", "route-tool": "Route Tool" };

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined);

/** The robot's pose in a frame from a TF lookup of `baseFrame`; null when TF has no answer. */
export function poseFromTransform(frame: string, t: Transform | null): PlanarPose | null {
  return t ? { frameId: frame, x: t.translation.x, y: t.translation.y, yaw: yawOf(t.rotation) } : null;
}

/** The panels of a configuration, built on a node. */
export class Nav2Panels {
  readonly cards: HTMLElement[] = [];
  /** The Nav2 panel's model, when the configuration has the panel. */
  readonly navigator: Nav2Navigator | null = null;
  readonly docking: DockingController | null = null;
  private readonly closers: (() => void)[] = [];

  constructor(
    node: Node,
    panels: readonly PanelConfig[],
    lookup: (target: string, source: string) => Promise<Transform | null>,
  ) {
    for (const p of panels) {
      const o = p.options ?? {};
      let view: PanelView;
      if (p.type === "nav2") {
        const baseFrame = typeof o["baseFrame"] === "string" ? o["baseFrame"] : "base_footprint";
        const managers = strings(o["lifecycleManagers"]);
        const nav = new Nav2Navigator(node, { ...(managers ? { lifecycleManagers: managers } : {}), robotPose: async (frame) => poseFromTransform(frame, await lookup(frame, baseFrame)) });
        (this as { navigator: Nav2Navigator | null }).navigator ??= nav;
        nav.start();
        view = createNav2Panel(nav);
        this.closers.push(() => nav.close());
      } else if (p.type === "docking") {
        const dock = new DockingController(node, typeof o["server"] === "string" ? { server: o["server"] } : {});
        (this as { docking: DockingController | null }).docking ??= dock;
        dock.start();
        view = createDockingPanel(dock);
        this.closers.push(() => dock.close());
      } else if (p.type === "selector") {
        const model = new SelectorModel(node);
        model.start();
        view = createSelectorPanel(model);
        this.closers.push(() => model.close());
      } else {
        const model = new RouteToolModel(node, typeof o["topic"] === "string" ? { topic: o["topic"] } : {});
        view = createRouteToolPanel(model);
        this.closers.push(() => model.close());
      }
      this.closers.push(() => view.dispose());
      const c = card(p.label ?? PANEL_TITLES[p.type], view.element);
      c.dataset["panel"] = p.type;
      this.cards.push(c);
    }
  }

  /** A pose of the Nav2 Goal tool: the Nav2 panel sends it, or adds it to its waypoints. False without the panel. */
  goal(e: PublishToolEvent): boolean {
    if (!this.navigator) return false;
    void this.navigator.addGoal({ frameId: e.frameId, x: e.x, y: e.y, yaw: e.yaw });
    return true;
  }

  dispose(): void {
    for (const c of this.closers.splice(0)) c();
    for (const c of this.cards) c.remove();
  }
}

/** The Costmap Cost tool's queries: one line per click. */
export class CostTool {
  private client: CostmapCostClient | null = null;

  constructor(private readonly node: () => Node | null) {}

  async query(e: PublishToolEvent): Promise<string> {
    const node = this.node();
    if (!node) return "not connected";
    this.client ??= new CostmapCostClient(node);
    return formatCosts(await this.client.costs(e.frameId, e.x, e.y));
  }

  dispose(): void {
    this.client?.close();
    this.client = null;
  }
}
