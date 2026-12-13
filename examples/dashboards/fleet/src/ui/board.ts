// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The board: one row per robot, those that need a person on top, each with its last minutes on a shared time axis.

import { FIX, fix, type App } from "../app";
import { attr, clockSpan, h, text } from "../dom";
import { WORDS, type Robot } from "../fleet";
import { outlook } from "./battery";
import { drawHeld, drawLane, heldAt, spans } from "./lane";

interface Row {
  el: HTMLElement;
  state: HTMLElement;
  why: HTMLElement;
  lane: HTMLCanvasElement;
  battery: HTMLElement;
  level: HTMLElement;
  act: HTMLButtonElement;
  ahead: HTMLElement;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

export function board(root: HTMLElement, tip: HTMLElement, app: App): { paint(now: number): void } {
  const heldLane = h("canvas.held", { tabindex: 0, role: "img", "aria-label": "Robots held up over time. Arrow keys move through it." });
  const peak = h("button.peak", { type: "button", title: "Show who was held up then" });
  const cross = h("div.cross", { hidden: true });
  const scale = h("div.scale", {}, h("span"), h("span"));
  const heldNow = h("b");
  const axis = h("div.axis");
  const rows = h("div.rows", { role: "list" });
  const map = new Map<number, Row>();
  root.append(h("div.top", {}, h("div.lead", {}, h("span", {}, "Held up now"), heldNow, peak), heldLane, scale), cross, rows, h("div.foot", {}, h("span.key", {}, ...key()), axis));
  let drawn = 0;
  let order = "";
  let peakAt = 0;
  /** The moment the operator pinned, in robot time. */
  let pinned: number | null = null;

  const seconds = (): number => (root.clientWidth < 700 ? 240 : 540);

  const make = (r: Robot): Row => {
    const state = h("span.state");
    const why = h("span.why");
    const lane = h("canvas.lane", { pointermove: (e: PointerEvent) => hover(e, r, lane), pointerleave: () => (tip.hidden = true) });
    const battery = h("span.pct");
    const level = h("i");
    const act = h("button.fix", { type: "button", click: () => (app.select(r.id), fix(app, r)) });
    const pick = h("button.pick", { type: "button", click: () => app.select(r.id) }, h("b", {}, r.no), state, why);
    const ahead = h("span.ahead");
    const el = h("div.row", { role: "listitem" }, pick, lane, h("span.batt", {}, h("span.cell", {}, level), battery), h("span.end", {}, ahead, act));
    rows.append(el);
    return { el, state, why, lane, battery, level, act, ahead };
  };

  const hover = (e: PointerEvent, r: Robot, lane: HTMLCanvasElement): void => {
    const t = app.fleet.now() - seconds() * (1 - e.offsetX / lane.clientWidth);
    const s = spans(app.fleet, r, t - 1e4).find((q) => t >= q.from && t <= q.to);
    tip.hidden = !s;
    if (!s) return;
    tip.replaceChildren(h("b", {}, WORDS[s.state] + (s.place ? ` for aisle ${s.place}` : "")), ` AMR ${r.no}, ${clockSpan(s.to - s.from)} from ${clock.format(s.from * 1000)}`);
    tip.style.transform = `translate(${Math.min(e.clientX + 12, innerWidth - 240)}px, ${e.clientY - 38}px)`;
  };

  /** Draws a line through every lane at robot time `t` and says who was held up then, and by what. */
  const look = (t: number | null): void => {
    const now = app.fleet.now();
    if (t !== null && t < now - seconds()) t = null;
    if (t === null) pinned = null;
    cross.hidden = tip.hidden = t === null;
    if (t === null) return;
    const at = heldLane.offsetLeft + heldLane.clientWidth * (1 - (now - t) / seconds());
    cross.style.transform = `translateX(${at}px)`;
    const groups = new Map<string, string[]>();
    for (const { r, s } of heldAt(app.fleet, t)) {
      const why = s.state === "waiting" ? (s.place ? `waiting for aisle ${s.place}` : "waiting") : WORDS[s.state].toLowerCase();
      groups.set(why, [...(groups.get(why) ?? []), r.no]);
    }
    const n = [...groups.values()].flat().length;
    tip.replaceChildren(h("b", {}, `${n} held up`), ` at ${clock.format(t * 1000)}`, ...[...groups].map(([why, who]) => h("div", {}, `${who.join(", ")} ${why}`)));
    const box = root.getBoundingClientRect();
    tip.style.transform = `translate(${Math.min(box.left + at + 10, innerWidth - 230)}px, calc(${Math.max(box.top + 4, 60)}px - 100%))`;
  };
  const timeAt = (e: PointerEvent): number => app.fleet.now() - seconds() * (1 - e.offsetX / heldLane.clientWidth);
  heldLane.addEventListener("pointermove", (e) => pinned === null && look(timeAt(e)));
  heldLane.addEventListener("pointerleave", () => pinned === null && look(null));
  heldLane.addEventListener("click", (e) => look((pinned = pinned === null ? timeAt(e as PointerEvent) : null)));
  heldLane.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
    if (!step) return;
    e.preventDefault();
    look((pinned = Math.min(app.fleet.now(), (pinned ?? app.fleet.now()) + step)));
  });
  peak.addEventListener("click", () => look((pinned = pinned === null ? peakAt : null)));
  window.addEventListener("keydown", (e) => e.key === "Escape" && look(null));

  return {
    paint(now) {
      if (now - drawn < 400) return;
      drawn = now;
      const { fleet } = app;
      const linked = app.link.state === "open";
      const ranked = fleet.ranked();
      const span = seconds();
      for (const r of ranked) {
        let row = map.get(r.id);
        if (!row) map.set(r.id, (row = make(r)));
        const state = fleet.stateOf(r);
        row.el.dataset["need"] = linked ? String(fleet.need(r)) : "0";
        row.el.dataset["state"] = state;
        row.el.classList.toggle("mine", r.id === app.selected);
        text(row.state, fleet.need(r) >= 1 && linked ? `${fleet.word(r)} ${clockSpan(fleet.age(r))}` : linked ? fleet.word(r) : `Was ${fleet.word(r).toLowerCase()}`);
        text(row.why, fleet.say(r));
        text(row.battery, Number.isNaN(r.battery) ? "" : `${Math.round(r.battery)}%`);
        row.level.style.width = `${r.battery || 0}%`;
        row.level.classList.toggle("low", r.battery < 15);
        const doable = linked && r.action && !fleet.silent(r) && !fleet.stopped;
        text(row.act, r.action ? FIX[r.action] : "");
        // The headline already offers the fix of the first robot.
        row.act.hidden = !doable || r === ranked[0];
        text(row.ahead, row.act.hidden && linked && !fleet.silent(r) ? outlook(r) : "");
        attr(row.el.firstElementChild as Element, "aria-label", `AMR ${r.no}, ${WORDS[state]}, ${fleet.say(r)}, battery ${Math.round(r.battery)} percent`);
        drawLane(row.lane, fleet, r, span);
      }
      const next = ranked.map((r) => r.id).join();
      if (next !== order) {
        order = next;
        reorder(ranked.map((r) => (map.get(r.id) as Row).el));
      }
      const held = drawHeld(heldLane, fleet, span);
      text(heldNow, linked ? `${held.now} of ${ranked.length}` : "unknown");
      peakAt = held.peakAt;
      peak.hidden = held.peak < 2;
      text(peak, `Most: ${held.peak} at ${clock.format(held.peakAt * 1000)}`);
      text(scale.firstElementChild as Element, String(ranked.length));
      text(scale.lastElementChild as Element, String(ranked.length / 2));
      if (pinned !== null) look(pinned);
      const ticks = Array.from({ length: span > 300 ? 9 : 4 }, (_, i) => i);
      if (axis.childElementCount !== ticks.length) axis.replaceChildren(...ticks.map((i) => h("span", { style: `right:${(i * 6000) / span}%` }, i ? `${i} min` : "now")));
    },
  };

  /** Moves rows to their new places and lets them slide, so the eye can follow a robot that climbs the list. */
  function reorder(els: HTMLElement[]): void {
    const before = new Map(els.map((e) => [e, e.offsetTop]));
    els.forEach((e, i) => rows.children[i] !== e && rows.insertBefore(e, rows.children[i] ?? null));
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const e of els) {
      const d = (before.get(e) ?? e.offsetTop) - e.offsetTop;
      if (d) e.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2,.7,.2,1)" });
    }
  }
}

function key(): HTMLElement[] {
  return (["driving", "charging", "waiting", "blocked", "fault", "silent"] as const).map((s) => h("span", {}, h("i", { "data-key": s }), WORDS[s]));
}
