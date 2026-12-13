// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The colours live in tokens.css as custom properties. The HTML reads them through var(); the viewer takes them as
// numbers (`hex`) and the canvases drawn by hand as strings (`palette`), both re-read when the theme changes.

import { tokenColor, watchTheme } from "zenoh-ros-web/viz";

const NAMES = ["canvas", "surface", "quiet", "line", "ink", "accent", "warn", "bad", "rack", "wall", "ink-3", "body", "deck", "calm"] as const;
export type Token = (typeof NAMES)[number];
export type Palette = Record<Token, string>;

export const palette = {} as Palette;
const listeners = new Set<() => void>();

export const hex = (token: Token): number => tokenColor(token);

/** Calls `listener` now and whenever the theme changes. */
export function onTheme(listener: () => void): void {
  listeners.add(listener);
  listener();
}

export const theme = (): "dark" | "light" => (document.documentElement.dataset["theme"] === "light" ? "light" : "dark");

export function setTheme(theme: "dark" | "light"): void {
  document.documentElement.dataset["theme"] = theme;
  try {
    localStorage.setItem("theme", theme);
  } catch {
    // storage can be blocked; the choice then lasts for this visit
  }
}

export function initTheme(): void {
  const asked = new URLSearchParams(location.search).get("theme") ?? localStorage.getItem("theme");
  const dark = asked ? asked === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset["theme"] = dark ? "dark" : "light";
  watchTheme(() => {
    for (const n of NAMES) palette[n] = `#${hex(n).toString(16).padStart(6, "0")}`;
    for (const l of listeners) l();
  });
}
