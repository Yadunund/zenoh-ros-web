// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { FIX, fix, type App } from "../app";
import { clockSpan, h, text } from "../dom";
import { drawBattery, drawSpeed, forecast } from "./battery";

const at = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/** The selected robot: what it is doing, what it can be told to do, and how long it will last. */
export function detail(root: HTMLElement, app: App): { paint(now: number): void } {
  const no = h("h2");
  const state = h("b.state");
  const why = h("p.why");
  const mend = h("button.fix", { type: "button" });
  const place = h("button", { type: "button", title: "Press where the robot really is and drag towards its front, until its laser points lie on the racks" }, "Place by hand");
  const go = h("button", { type: "button" }, "Send to a place");
  const pause = h("button", { type: "button" });
  const charge = h("button", { type: "button" }, "Charge");
  const order = h("span.order");
  const route = h("ol.route");
  const speed = h("b.num");
  const speedLine = h("canvas.speed");
  const pct = h("b.num");
  const says = h("span");
  const battery = h("canvas.battery");
  const log = h("ul.log");
  const robot = () => app.fleet.robots.get(app.selected);
  const on = (b: HTMLElement, act: () => void): void => b.addEventListener("click", act);
  on(mend, () => {
    const r = robot();
    if (r) fix(app, r);
  });
  on(place, () => app.arm(app.tool === "pose" ? null : "pose"));
  on(go, () => app.arm(app.tool === "goal" ? null : "goal"));
  on(pause, () => {
    const r = robot();
    if (r) void app.run(`AMR ${r.no}`, r.state === "paused" ? "resuming" : "pausing", app.commands.pause(r, r.state !== "paused"));
  });
  on(charge, () => {
    const r = robot();
    if (r) void app.run(`AMR ${r.no}`, "sending to charge", app.commands.charge(r));
  });
  root.append(
    h("div.who", {}, no, h("div", {}, state, why)),
    h("div.acts", {}, mend, place),
    h("div.acts", {}, go, pause, charge),
    h("div.task", {}, h("h3", {}, "Task"), order, route),
    h("div.meter", {}, h("h3", {}, "Speed"), speed, speedLine, h("small", {}, "last 10 min")),
    h("div.power", {}, h("h3", {}, "Battery"), pct, says, battery),
    h("div.said", {}, h("h3", {}, "Last messages"), log),
  );
  let drawn = 0;
  return {
    paint(now) {
      if (now - drawn < 200) return;
      drawn = now;
      const { fleet } = app;
      const r = robot();
      root.classList.toggle("none", !r);
      if (!r) return;
      const quiet = fleet.silent(r);
      const linked = app.link.state === "open";
      const now3 = fleet.stateOf(r);
      root.dataset["need"] = String(fleet.need(r));
      root.dataset["state"] = now3;
      root.classList.toggle("headlined", fleet.ranked()[0] === r);
      text(no, r.no);
      text(state, linked ? `${fleet.word(r)} ${clockSpan(fleet.age(r))}` : `Was ${fleet.word(r).toLowerCase()}`);
      text(why, fleet.say(r));
      const can = linked && !quiet;
      mend.hidden = !r.action || quiet;
      text(mend, r.action ? FIX[r.action] : "");
      place.hidden = r.action !== "relocalise" || quiet;
      mend.disabled = place.disabled = !can || fleet.stopped;
      go.disabled = !can || r.state === "fault" || fleet.stopped;
      pause.disabled = !can || fleet.stopped;
      charge.hidden = r.action === "charge";
      charge.disabled = !can || fleet.stopped || r.state === "charging" || r.state === "fault" || /^C\d/.test(r.goal);
      text(pause, r.state === "paused" ? "Resume" : "Pause");
      go.classList.toggle("armed", app.tool === "goal");
      place.classList.toggle("armed", app.tool === "pose");
      text(order, r.order || (r.state === "charging" ? "Charging" : "No order"));
      const stops = [r.goal && `${r.goal}${r.distance !== null && r.distance > 0.3 ? `, ${Math.round(r.distance)} m` : ", here"}`, r.then].filter(Boolean) as string[];
      if (route.textContent !== stops.join("")) route.replaceChildren(...stops.map((s) => h("li", {}, s)));
      text(speed, quiet || !linked ? "unknown" : `${Math.abs(r.speed).toFixed(1)} m/s`);
      text(pct, Number.isNaN(r.battery) ? "" : `${Math.round(r.battery)}%`);
      text(says, quiet || !linked ? "Last known level" : forecast(r).text);
      drawSpeed(speedLine, fleet, r);
      drawBattery(battery, fleet, r);
      const lines = r.log.slice(0, 3);
      const sig = lines.map((l) => l.t + l.text).join();
      if (log.dataset["sig"] !== sig) {
        log.dataset["sig"] = sig;
        log.replaceChildren(...(lines.length ? lines.map((l) => h("li", {}, h("time", {}, at.format(l.t * 1000)), l.text)) : [h("li.nil", {}, "Nothing since this page opened")]));
      }
    },
  };
}
