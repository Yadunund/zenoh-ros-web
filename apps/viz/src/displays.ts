// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The model behind the display list: the displays of the viewer, each shown or hidden, with its topic.
// Hiding a display removes it from the viewer; showing it creates it again with the same options.

import type { DisplayHandle, ViewerApi } from "zenoh-ros-web/viz";
import { catalogEntry, hasTopic } from "./catalog.js";
import type { DisplayConfig } from "./config.js";

export interface DisplayEntry {
  /** Stable key of the entry (the viewer's own id changes when a display is shown again). */
  key: number;
  type: string;
  label: string;
  options: Record<string, unknown>;
  enabled: boolean;
  handle: DisplayHandle | null;
}

export class DisplayList {
  readonly entries: DisplayEntry[] = [];
  private nextKey = 1;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly viewer: ViewerApi,
    /** Options added to every display of a type (for example the package URLs of a robot model). */
    private readonly defaults: (type: string) => Record<string, unknown>,
    private readonly onError: (message: string) => void,
  ) {}

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }

  private show(entry: DisplayEntry): void {
    try {
      entry.handle = this.viewer.addDisplay(entry.type, { ...this.defaults(entry.type), ...entry.options });
    } catch (e) {
      entry.handle = null;
      entry.enabled = false;
      this.onError(`${entry.label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  add(config: DisplayConfig): DisplayEntry {
    const entry: DisplayEntry = {
      key: this.nextKey++,
      type: config.type,
      label: config.label ?? catalogEntry(config.type)?.label ?? config.type,
      options: { ...config.options },
      enabled: config.enabled ?? true,
      handle: null,
    };
    this.entries.push(entry);
    if (entry.enabled) this.show(entry);
    this.changed();
    return entry;
  }

  setEnabled(key: number, enabled: boolean): void {
    const entry = this.entries.find((e) => e.key === key);
    if (!entry || entry.enabled === enabled) return;
    entry.enabled = enabled;
    if (enabled) this.show(entry);
    else {
      entry.handle?.remove();
      entry.handle = null;
    }
    this.changed();
  }

  setTopic(key: number, topic: string): void {
    const entry = this.entries.find((e) => e.key === key);
    if (!entry || !hasTopic(entry.type)) return;
    entry.options = { ...entry.options, topic };
    entry.handle?.setTopic(topic);
    this.changed();
  }

  /** Removes every display. */
  clear(): void {
    for (const e of this.entries.splice(0)) e.handle?.remove();
    this.changed();
  }

  remove(key: number): void {
    const i = this.entries.findIndex((e) => e.key === key);
    const entry = this.entries[i];
    if (!entry) return;
    entry.handle?.remove();
    this.entries.splice(i, 1);
    this.changed();
  }

  /** What the list holds, for a test or a status line. */
  summary(): { key: number; type: string; topic: string | null; enabled: boolean }[] {
    return this.entries.map((e) => ({ key: e.key, type: e.type, topic: typeof e.options["topic"] === "string" ? e.options["topic"] : null, enabled: e.enabled }));
  }
}
