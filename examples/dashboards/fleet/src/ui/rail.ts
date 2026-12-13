// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The fleet in attention order as a column of numbers beside the map, for screens where the board is below it.

import type { App } from "../app";
import { attr, h, text } from "../dom";
import type { State } from "../fleet";

const SHORT: Record<State, string> = { driving: "drives", handling: "loads", waiting: "waits", charging: "charges", blocked: "blocked", fault: "lost", paused: "paused", stopped: "stopped", silent: "silent" };

export function rail(root: HTMLElement, app: App): { paint(now: number): void } {
  const chips = new Map<number, { el: HTMLButtonElement; word: HTMLElement }>();
  let drawn = 0;
  return {
    paint(now) {
      if (now - drawn < 400 || !root.offsetParent) return;
      drawn = now;
      app.fleet.ranked().forEach((r, i) => {
        let c = chips.get(r.id);
        if (!c) {
          const word = h("span");
          c = { el: h("button", { type: "button", click: () => app.select(r.id) }, h("b", {}, r.no), word), word };
          chips.set(r.id, c);
        }
        if (root.children[i] !== c.el) root.insertBefore(c.el, root.children[i] ?? null);
        const need = app.fleet.need(r);
        c.el.dataset["need"] = String(need);
        c.el.classList.toggle("mine", r.id === app.selected);
        attr(c.el, "aria-pressed", String(r.id === app.selected));
        text(c.word, need === 2 ? "low" : SHORT[app.fleet.stateOf(r)]);
      });
    },
  };
}
