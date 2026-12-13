// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The headline's number taken apart: the legs one frame travelled, then its use at the wheels until the next frame came.

import { short } from "./names.js";
import { BUDGET_MS } from "./config.js";
import type { Line, Stay } from "./trace.js";

export interface Part {
  name: string;
  ms: number;
  kind: "way" | "slow" | "use";
}

/** A leg in whole ms, as the difference of two rounded running totals, so that legs and use add up to the rounded age. */
export const legMs = (stay: Stay, leg: number): number => Math.round(stay.frame.t[leg + 1]! - stay.frame.t[0]!) - Math.round(stay.frame.t[leg]! - stay.frame.t[0]!);
export const heldMs = (stay: Stay): number => Math.round(stay.age) - Math.round(stay.travel);

/** Whole ms that add up to the rounded age: each part is the difference of two rounded running totals. */
export function partsOf(line: Line, stay: Stay, slow: number): Part[] {
  const t0 = stay.frame.t[0]!;
  const parts: Part[] = [];
  let before = 0;
  const add = (name: string, until: number, kind: Part["kind"]): void => {
    if (Number.isNaN(until)) return;
    const total = Math.round(until - t0);
    parts.push({ name, ms: total - before, kind });
    before = total;
  };
  line.stations.forEach((s, i) => add(short(s.node), stay.frame.t[i + 1]!, i === slow ? "slow" : "way"));
  add("in use", stay.until, "use");
  return parts;
}

/** The parts as a bar to scale; the full width is a little over the budget, or the whole age when that is longer. */
export function partsBar(parts: Part[], age: number): string {
  const full = Math.max(BUDGET_MS * 1.1, age);
  const bars = parts
    .filter((p) => p.ms > 0)
    .map((p) => `<i class="${p.kind}" style="flex-basis:${(p.ms / full) * 100}%" title="${p.name} ${p.ms} ms"><span>${p.name} </span><b>${p.ms}</b></i>`)
    .join("");
  return `<div class="parts">${bars}<u data-label="budget ${BUDGET_MS} ms" style="left:${(BUDGET_MS / full) * 100}%"></u></div>`;
}
