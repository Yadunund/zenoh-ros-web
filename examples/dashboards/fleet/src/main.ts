// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-condensed/latin-500.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "./tokens.css";
import "./styles.css";
import "./panels.css";
import type { App } from "./app";
import { Commands } from "./commands";
import { Fleet } from "./fleet";
import { connect, type Link } from "./link";
import { Floor } from "./map/floor";
import { Ink } from "./map/ink";
import { readPlaces } from "./map/places";
import { initTheme } from "./theme";
import { board } from "./ui/board";
import { cover } from "./ui/cover";
import { detail } from "./ui/detail";
import { headline } from "./ui/headline";
import { mapUi } from "./ui/mapui";
import { rail } from "./ui/rail";
import { Callout } from "./map/callout";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

async function start(): Promise<void> {
  initTheme();
  const intro = cover($("cover"));
  let link = {} as Link;
  let robots = 0;
  const node = await connect((l) => {
    link = l;
    intro.paint(l, robots);
  });

  const fleet = new Fleet(node);
  const gl = $<HTMLCanvasElement>("gl");
  const app: App = {
    fleet,
    link,
    commands: new Commands(node),
    floor: await Floor.create(gl, node, (e) => {
      if (e.tool !== "goal-pose" && e.tool !== "pose-estimate") return;
      const r = fleet.robots.get(app.selected);
      if (r) app.expect(r);
      app.arm(null);
    }),
    selected: 0,
    tool: null,
    notice: null,
    stopFailed: null,
    stopSentAt: 0,
    async stopFleet(on) {
      app.stopSentAt = performance.now();
      const out = await app.run("Fleet", on ? "stopping every robot" : "releasing every robot", app.commands.stopFleet(on));
      app.stopFailed = out.ok ? null : { on, why: out.text };
    },
    select(id) {
      if (id !== app.selected) app.arm(null);
      app.selected = id;
    },
    arm(tool) {
      app.tool = tool;
      const r = fleet.robots.get(app.selected);
      // The library's own tools publish straight to the robot's topics.
      app.floor.setTool(!tool || !r ? null : tool === "goal" ? { type: "goal-pose", topic: `/${r.name}/goal_pose` } : { type: "pose-estimate", topic: `/${r.name}/initialpose` });
    },
    async run(subject, what, command) {
      app.notice = { text: `${subject}: ${what}`, tone: "wait", at: performance.now() };
      const out = await command;
      app.notice = { text: `${subject}: ${out.ok ? "" : "not done, "}${out.text}`, tone: out.ok ? "ok" : "bad", at: performance.now() };
      return out;
    },
    expect(r) {
      const asked = performance.now();
      app.notice = { text: `AMR ${r.no}: sent, waiting for its answer`, tone: "wait", at: asked };
      fleet.onLog = (from, level, said) => {
        if (from !== r) return;
        fleet.onLog = null;
        app.notice = { text: `AMR ${r.no}: ${said}`, tone: level >= 30 ? "bad" : "ok", at: performance.now() };
      };
      setTimeout(() => {
        if (app.notice?.at === asked) app.notice = { text: `AMR ${r.no}: no answer, it may not have arrived`, tone: "bad", at: performance.now() };
      }, 3000);
    },
  };

  const ink = new Ink(app.floor, fleet, $<HTMLCanvasElement>("ink"), $("plates"), (id) => app.select(id));
  const head = headline($("headline"), app);
  const side = detail($("detail"), app);
  const list = board($("board"), $("tip"), app);
  const ui = mapUi($("map-ui"), $("stations"), app, ink);
  const order = rail($("rail"), app);
  const callout = new Callout($("callout"), app, ink);
  readPlaces(node, (s) => ui.setStations(s));

  // A press without a drag selects: the viewer's pick first, then the nearest robot within a fingertip.
  let down: [number, number] | null = null;
  gl.addEventListener("pointerdown", (e) => (down = [e.offsetX, e.offsetY]));
  gl.addEventListener("pointerup", (e) => {
    if (!down || app.tool || Math.hypot(e.offsetX - down[0], e.offsetY - down[1]) > 5) return;
    const id = app.floor.robotAt(e.offsetX, e.offsetY) ?? ink.nearest(e.offsetX, e.offsetY, 24);
    if (id !== null) app.select(id);
  });
  window.addEventListener("keydown", (e) => e.key === "Escape" && app.arm(null));

  const frame = (now: number): void => {
    robots = fleet.robots.size;
    intro.paint(link, robots);
    // The first robot to need attention opens the page; after that only the operator changes the selection, so a button never changes
    // its robot under the pointer.
    if (!app.selected && [...fleet.robots.values()].some((r) => r.heard > 0)) app.selected = fleet.ranked()[0]?.id ?? 0;
    fleet.setLinked(link.state === "open");
    document.body.classList.toggle("stale", link.state !== "open");
    app.floor.sync(fleet, app.selected, link.state === "open");
    callout.place();
    ink.paint(now, app.selected);
    order.paint(now);
    ui.paint();
    head.paint();
    side.paint(now);
    list.paint(now);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start().catch((e: unknown) => {
  console.error(e);
  const root = $("cover");
  root.hidden = false;
  root.textContent = `This page could not start: ${e instanceof Error ? e.message : String(e)}`;
});
