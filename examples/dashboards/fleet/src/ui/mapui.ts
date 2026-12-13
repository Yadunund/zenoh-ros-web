// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The controls on the map: view buttons, the line that says what an armed tool does, station buttons, and what the last command led to.

import type { App } from "../app";
import { h, text } from "../dom";
import type { Ink } from "../map/ink";
import { covers, overlap } from "../map/place";
import type { Station } from "../map/places";

export function mapUi(root: HTMLElement, stationRoot: HTMLElement, app: App, ink: Ink): { paint(): void; setStations(s: Station[]): void } {
  const hint = h("div.hint", { role: "status" });
  const note = h("div.note", { role: "status" });
  const tilt = h("button", { type: "button", click: () => app.floor.tilt(!app.floor.tilted) });
  const whole = h("button", { type: "button", click: () => app.floor.fit() }, "Whole floor");
  const legend = h("p.legend");
  const cancel = h("button.quiet", { type: "button", click: () => app.arm(null) }, "Cancel");
  const hintText = h("span");
  hint.append(hintText, cancel);
  root.append(hint, note, h("div.views", {}, whole, tilt), legend);
  let stations: { s: Station; el: HTMLButtonElement }[] = [];
  return {
    setStations(list) {
      stations = list.map((s) => {
        const el = h("button.station", { type: "button", "aria-label": `Send to ${s.name}` }, s.name);
        el.addEventListener("click", () => {
          const r = app.fleet.robots.get(app.selected);
          if (!r || app.tool !== "goal") return;
          app.expect(r);
          app.commands.goto(r, s.x, s.y, s.yaw);
          app.arm(null);
        });
        return { s, el };
      });
      stationRoot.replaceChildren(...stations.map((q) => q.el));
    },
    paint() {
      const r = app.fleet.robots.get(app.selected);
      const sending = app.tool === "goal";
      hint.hidden = !app.tool;
      if (r && app.tool) text(hintText, sending ? `Send AMR ${r.no}: press a station, or press anywhere on the floor and drag to set its heading` : `Place AMR ${r.no}: press where it really is and drag towards its front, so the laser points fall on the racks`);
      const n = app.notice;
      note.hidden = !n || (n.tone !== "wait" && performance.now() - n.at > 6000);
      if (n) {
        text(note, n.text);
        note.dataset["tone"] = n.tone;
      }
      text(tilt, app.floor.tilted ? "Flat view" : "Tilted view");
      whole.hidden = !app.floor.moved;
      text(legend, r && innerWidth <= 760 ? `Blue: AMR ${r.no}, plan and laser. Amber arrows: who waits for whom.` : r ? `Blue: AMR ${r.no}, its plan and laser. One dot per second.${app.fleet.queues().length ? " Amber arrows: who waits for whom." : ""}` : "");
      ink.names.length = 0;
      for (const { s, el } of stations) {
        // The name stands beside the pad: robots wait in front of it and stand on it.
        const p = s.kind === "charger" ? ink.project(s.x - 1.45, s.y) : ink.project(s.x, s.y + 1.15);
        el.hidden = !p;
        if (!p) continue;
        const box = { x: p[0] - 10, y: p[1] - 8, w: 20, h: 16 };
        const blocked = !sending && ([...ink.bodies.values()].some((b) => covers(box, b)) || [...ink.plateBoxes.values()].some((q) => overlap(box, q) > 0));
        el.hidden = blocked;
        if (!blocked) ink.names.push(box);
        el.style.transform = `translate(${Math.round(p[0])}px, ${Math.round(p[1])}px) translate(-50%, -50%)`;
        el.classList.toggle("open", sending);
        el.disabled = !sending || [...app.fleet.robots.values()].some((q) => q !== r && q.goal === s.name);
        el.classList.toggle("goal", s.name === r?.goal);
        el.tabIndex = sending ? 0 : -1;
      }
    },
  };
}
