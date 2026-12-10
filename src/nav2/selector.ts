// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The model of the Selector panel of nav2_rviz_plugins (selector.cpp): one choice per plugin kind
// (controller, planner, goal checker, smoother, progress checker, path handler). The choices are the
// plugin names in the servers' parameters, after `Default`; choosing one publishes its name as a
// std_msgs/String on the kind's selector topic (reliable, transient local, keep last 1), which the
// behaviour tree's selector nodes read. The lists are read again every 5 s until every one is filled.

import { QoS, type Node, type RosPublisher } from "../ros/index.js";
import { pluginChoices } from "./parameters.js";

/** One selector: where its choices come from and where the choice goes. */
export interface SelectorSpec {
  /** A key for the view, for example `controller`. */
  key: string;
  /** The label, for example `Controller`. */
  label: string;
  /** The topic the choice is published on. */
  topic: string;
  /** The server node whose parameter lists the plugins. */
  server: string;
  /** The string-array parameter. */
  param: string;
}

/** The six selectors of the panel. */
export const NAV2_SELECTORS: readonly SelectorSpec[] = [
  { key: "controller", label: "Controller", topic: "controller_selector", server: "controller_server", param: "controller_plugins" },
  { key: "planner", label: "Planner", topic: "planner_selector", server: "planner_server", param: "planner_plugins" },
  { key: "goal-checker", label: "Goal Checker", topic: "goal_checker_selector", server: "controller_server", param: "goal_checker_plugins" },
  { key: "smoother", label: "Smoother", topic: "smoother_selector", server: "smoother_server", param: "smoother_plugins" },
  { key: "progress-checker", label: "Progress Checker", topic: "progress_checker_selector", server: "controller_server", param: "progress_checker_plugins" },
  { key: "path-handler", label: "Path Handler", topic: "path_handler_selector", server: "controller_server", param: "path_handler_plugins" },
];

/** One selector as a view shows it. */
export interface SelectorEntry {
  /** The spec. */
  spec: SelectorSpec;
  /** The choices: `Default` and the plugin names, `Default` dropped once something was chosen; empty until the server answered. */
  choices: string[];
  /** The choice shown: `Default` at first, then the last one published. */
  current: string;
}

/** Options of `SelectorModel`. */
export interface SelectorModelOptions {
  /** The selectors; default `NAV2_SELECTORS`. */
  selectors?: readonly SelectorSpec[];
  /** Milliseconds between attempts to read the lists while some are empty. Default 5000, as the panel. */
  retryMs?: number;
}

/** The Selector panel's model. */
export class SelectorModel {
  private readonly specs: readonly SelectorSpec[];
  private readonly entries = new Map<string, SelectorEntry>();
  private readonly publishers = new Map<string, RosPublisher<{ data: string }>>();
  private readonly listeners = new Set<(entries: SelectorEntry[]) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  /** Creates one publisher per selector on `node`. */
  constructor(
    private readonly node: Node,
    private readonly options: SelectorModelOptions = {},
  ) {
    this.specs = options.selectors ?? NAV2_SELECTORS;
    for (const spec of this.specs) {
      this.entries.set(spec.key, { spec, choices: [], current: "Default" });
      this.publishers.set(spec.key, node.createPublisher(spec.topic, "std_msgs/msg/String", { qos: QoS.transientLocal }));
    }
  }

  /** Reads the plugin lists, and again every `retryMs` until all are filled. */
  start(): void {
    const load = async (): Promise<void> => {
      if (this.closed) return;
      await this.load();
      if (this.closed) return;
      if ([...this.entries.values()].some((e) => e.choices.length === 0)) this.timer = setTimeout(() => void load(), this.options.retryMs ?? 5000);
    };
    void load();
  }

  /** Reads the lists that are still empty. */
  async load(): Promise<void> {
    await Promise.all(
      [...this.entries.values()]
        .filter((e) => e.choices.length === 0)
        .map(async (e) => {
          const choices = await pluginChoices(this.node, e.spec.server, e.spec.param);
          if (choices.length > 0) e.choices = choices;
        }),
    );
    this.emit();
  }

  /** The selectors, in order. */
  list(): SelectorEntry[] {
    return this.specs.map((s) => {
      const e = this.entries.get(s.key) as SelectorEntry;
      return { spec: e.spec, choices: e.choices.slice(), current: e.current };
    });
  }

  /** Reports every change; returns a function that stops the reports. */
  onChange(listener: (entries: SelectorEntry[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    if (this.closed) return;
    const list = this.list();
    for (const l of this.listeners) l(list);
  }

  /**
   * Chooses a plugin and publishes it. Choosing drops `Default` from the choices, as the panel does; choosing
   * `Default` itself publishes the first plugin. Returns the name published, or null when there is none.
   */
  select(key: string, choice: string): string | null {
    const e = this.entries.get(key);
    const pub = this.publishers.get(key);
    if (!e || !pub) return null;
    e.choices = e.choices.filter((c) => c !== "Default");
    if (e.choices.length === 0) return null;
    const name = e.choices.includes(choice) ? choice : (e.choices[0] as string);
    e.current = name;
    pub.publish({ data: name });
    this.emit();
    return name;
  }

  /** Withdraws the publishers and stops reading. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const p of this.publishers.values()) p.close();
    this.listeners.clear();
  }
}
