// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The one sentence an operator reads first, and the button that answers it.

import { FIX, fix, type App } from "../app";
import type { Robot } from "../fleet";
import { clockSpan, h, text } from "../dom";
import { setTheme, theme } from "../theme";
import { stopButton } from "./stop";

const count = (n: number): string => ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"][n] ?? String(n);

const list = (names: string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
const sentence = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

export function headline(root: HTMLElement, app: App): { paint(): void } {
  const line = h("h1", { "aria-live": "polite" });
  const sub = h("p");
  const act = h("button.fix", { type: "button" });
  const show = h("button.show", { type: "button" }, "Show");
  const link = h("span.link");
  const swap = h("button", { type: "button", click: () => setTheme(theme() === "dark" ? "light" : "dark") });
  const stop = stopButton(app);
  let lead = 0;
  act.addEventListener("click", () => {
    if (app.stopFailed) {
      app.stopFailed = null;
      return;
    }
    const r = app.fleet.robots.get(lead);
    if (!r) return;
    app.select(r.id);
    fix(app, r);
  });
  show.addEventListener("click", () => app.select(lead));
  root.append(h("div.say", {}, h("div.words", {}, line, sub), h("div.do", {}, act, show)), h("div.status", {}, h("span.sim", { title: "Robots, batteries and faults come from sim/ on this machine. Battery time runs about ten times fast." }, "Simulated fleet"), link, swap), stop.element);

  const behind = (r: Robot): string => {
    const n = [...app.fleet.robots.values()].filter((q) => app.fleet.stateOf(q) === "waiting" && app.fleet.rootOf(q) === r).map((q) => q.no);
    return n.length ? ` ${list(n)} ${n.length > 1 ? "wait" : "waits"} behind it.` : "";
  };

  return {
    paint() {
      const { fleet } = app;
      const linked = app.link.state === "open";
      text(link, linked ? "ROS 2 live" : "Not connected");
      link.classList.toggle("off", !linked);
      text(swap, theme() === "dark" ? "Light theme" : "Dark theme");
      stop.paint();
      const ranked = fleet.ranked();
      const trouble = ranked.filter((r) => fleet.need(r) >= 2);
      const first = trouble[0];
      const others = trouble.slice(1).map((r) => r.no);
      let tone = "calm";
      let button = "";
      lead = 0;
      if (!linked) {
        tone = "lost";
        text(line, "Connection lost");
        text(sub, `Everything below is ${clockSpan((performance.now() - app.link.at) / 1000)} old. Reconnecting to ${app.link.url}, attempt ${Math.max(1, app.link.attempt)}.`);
      } else if (fleet.stopped) {
        // Only what a robot itself confirms counts: a silent one may still be moving.
        const open = ranked.filter((r) => !fleet.standsStill(r));
        const names = list(open.map((r) => r.no));
        const still = ranked.length - open.length;
        if (!open.length) {
          tone = "yours";
          text(line, "The fleet is stopped");
          text(sub, `All ${still} robots report standing still.`);
        } else if (performance.now() - app.stopSentAt < 4000 && !open.some((r) => fleet.silent(r))) {
          tone = "yours";
          text(line, "Stopping the fleet");
          text(sub, `${still} of ${ranked.length} robots report standing still. Waiting for ${names}.`);
        } else {
          tone = "help";
          text(line, `Not confirmed stopped: ${names}`);
          text(sub, `${still} of ${ranked.length} robots report standing still. Treat AMR ${names} as moving until ${open.length > 1 ? "they report" : "it reports"}.`);
          lead = open[0]?.id ?? 0;
        }
      } else if (app.stopFailed) {
        tone = "help";
        text(line, app.stopFailed.on ? "The stop did not get through" : "The release did not get through");
        text(sub, `${sentence(app.stopFailed.why)} ${app.stopFailed.on ? "Use the emergency stops on the floor." : ""}`);
        button = "Dismiss";
      } else if (first) {
        tone = fleet.need(first) === 3 ? "help" : "held";
        lead = first.id;
        text(line, fleet.silent(first) ? `AMR ${first.no} went quiet` : first.state === "fault" && first.battery > 0.5 && !first.action ? `AMR ${first.no} is relocalising` : `AMR ${first.no} needs you`);
        text(sub, `${fleet.say(first)}, ${clockSpan(fleet.age(first))}.${others.length ? ` Also ${list(others)}.` : ""}${behind(first)}`);
        button = first.action && !fleet.silent(first) ? FIX[first.action] : "";
      } else {
        const [jam, line3] = fleet.queues()[0] ?? ["", []];
        const root = line3[0] && fleet.rootOf(line3[0]);
        // Three in one line, or four anywhere, is worth a glance although nobody has to act.
        const jammed = line3.length >= 3 || (line3.length > 1 && ranked.filter((r) => r.state === "waiting").length >= 4);
        const n = (s: string[]): number => ranked.filter((r) => s.includes(r.state)).length;
        const held = n(["waiting"]);
        text(line, jammed ? `Queue at aisle ${jam}` : `${count(ranked.length)} robots, none need you`);
        if (jammed) {
          tone = "held";
          lead = root?.id ?? 0;
          text(sub, `${list(line3.map((r) => r.no))} wait${root ? `. AMR ${root.no} is ahead of them, ${lower(fleet.say(root))}` : ""}. No one needs help.`);
        } else text(sub, `${n(["driving", "handling"])} working, ${n(["charging"])} charging${held ? `, ${held} waiting for a free aisle` : ""}.`);
      }
      root.dataset["tone"] = tone;
      act.hidden = !button;
      text(act, button);
      show.hidden = !lead || app.selected === lead;
    },
  };
}
