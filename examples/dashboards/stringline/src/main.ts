// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-condensed/latin-500.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "./style.css";
import { clockText, span } from "./canvas.js";
import { Card } from "./card.js";
import { pageNow } from "./clock.js";
import { BUDGET_MS, MOTION, ROUTER, ROUTES } from "./config.js";
import { Controls } from "./controls.js";
import { currentOf, Diagram, type Current } from "./diagram.js";
import { History } from "./history.js";
import { Robot } from "./link.js";
import { watchParams } from "./params.js";
import { partsBar, partsOf } from "./parts.js";
import { Past } from "./past.js";
import { Picture } from "./picture.js";
import { isOpen, unserved } from "./route.js";
import { Signs } from "./signs.js";
import { paintStop } from "./stopbar.js";
import { tell, type Story } from "./story.js";
import type { Line, Stay } from "./trace.js";
import { Usual } from "./usual.js";

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const set = (id: string, html: string): void => {
  const e = el(id);
  if (e.dataset.html !== html) {
    e.dataset.html = html;
    e.innerHTML = html;
  }
};

let route = ROUTES[0]!;
let speed = NaN;
const usual = new Usual();

const diagram = new Diagram(el("strings"), el("tip"));
const picture = new Picture(el("picture"));
const history = new History(BUDGET_MS);
const past = new Past(el("past"), el("pasttitle"), history);
const controls = new Controls();
const card = new Card(el("card"));
const signs = new Signs(el("signs"), (i, sign) => {
  const line = robot.lines.get(route.id);
  const s = line?.stations[i];
  if (!s || !robot.node) return;
  diagram.selected = i;
  void card.open(robot.node, s, robot.traffic.get(s.topic), sign);
});
el("card").addEventListener("close", () => (diagram.selected = -1));

const robot = new Robot(
  (node) => {
    picture.start(node);
    node.createSubscription(MOTION.odom, "nav_msgs/msg/Odometry", (m) => (speed = m.twist.twist.linear.x));
    watchParams(node, (target, name, value) => {
      controls.changed(target, name, value);
      card.changed(target, name, value);
    });
    void controls.start(node);
  },
  () => undefined,
);

const choices = ROUTES.map((r) => {
  const b = document.createElement("button");
  b.type = "button";
  b.setAttribute("role", "radio");
  b.innerHTML = `${r.label} <span></span>`;
  b.addEventListener("click", () => {
    route = r;
    history.clear();
    diagram.thaw();
    slowPaint();
  });
  el("routes").append(b);
  return { r, b, age: b.querySelector("span")! };
});

el("theme").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("stringline-theme", next);
  nameTheme();
});
const nameTheme = (): void => void (el("themename").textContent = document.documentElement.dataset.theme === "dark" ? "Use light theme" : "Use dark theme");
el("theme").setAttribute("aria-label", "Switch between the light and the dark theme");
nameTheme();

el("legend").innerHTML = `<span><i class="acted"></i>Acted on now</span><span><i></i>On time</span><span><i class="late"></i>Over ${BUDGET_MS} ms</span><span><i class="stopped"></i>Skipped or lost</span><span class="hint">Hover for times, click to freeze</span>`;

interface View {
  closed: boolean[];
  legs: number[];
  ended: number[];
  /** The stay behind the headline's number: the oldest the data got in the last two seconds. */
  worst: Stay | null;
  story: Story | null;
  current: Current | null;
}
let view: View = { closed: [], legs: [], ended: [], worst: null, story: null, current: null };
const WORST_OVER_MS = 2000;

function headline(line: Line | undefined, peak: number | undefined): string {
  const state = robot.state;
  if (state === "connecting") return "Looking for a robot.";
  if (state === "lost") return `No word from the robot for <em>${span(pageNow() - robot.heardAt)}</em>.`;
  if (state === "waiting" || !line) return robot.node?.graph.publishers(route.origin).length ? "The line to the wheels is broken." : "Connected. No sensor has reported yet.";
  if (peak === undefined) return `Waiting for the first ${route.frame} to reach the wheels.`;
  if (peak > 1500) return `The last ${route.frame} to reach the wheels is <em>${span(peak)}</em> old.`;
  return `The wheels are acting on a ${route.frame} up to <em>${span(peak)}</em> old.`;
}

function veil(line: Line | undefined): void {
  const s = robot.state;
  const broken = s === "live" && !line;
  el("veil").classList.toggle("on", s === "lost" || broken);
  if (s === "lost") {
    set("veiltitle", `Contact lost at ${clockText(robot.heardAt)}`);
    set("veiltext", `${robot.linkUp ? "The router answers, but the robot has stopped publishing." : "The router does not answer; trying again."} The strings here are from before that moment.`);
  } else if (broken) {
    set("veiltitle", "No line to the wheels yet");
    set("veiltext", `The graph has no chain of nodes from ${route.origin} to the wheel commands.`);
  }
}

/** What to say under the headline while there is no frame to explain. */
function waiting(): string {
  if (robot.state === "lost") return "Nothing on this page is live until contact returns.";
  if (robot.state === "connecting") return `Trying ${ROUTER}${robot.attempt ? `, ${robot.attempt} attempts so far` : ""}. Start the router with a ws/ endpoint and this page joins by itself.`;
  if (robot.state !== "waiting") return "Measuring.";
  const graph = robot.node?.graph;
  if (!graph?.publishers(route.origin).length) return "The router answers. Start the robot's nodes and their topics appear here.";
  const dry = unserved(graph);
  return `${route.origin} is published, but no chain of nodes leads from it to the wheels.${dry.length ? ` Nothing publishes ${dry.join(" or ")}.` : ""}`;
}

/** Text and medians, a few times a second so they can be read. */
function slowPaint(): void {
  const line = robot.lines.get(route.id);
  const now = robot.now();
  const live = robot.state === "live";
  document.body.dataset.link = robot.state;
  const links = { connecting: "Connecting", waiting: "Waiting for data", live: "Live", lost: robot.linkUp ? "Robot silent" : "Reconnecting" };
  const missed = live ? robot.missed(now) : 0;
  set("link", links[robot.state] + (missed ? `, page missed ${missed}` : ""));
  el("link").title = missed ? `${missed} messages did not reach this page in time. What it could not see is left blank, not blamed on a node.` : "";
  for (const { r, b, age } of choices) {
    const l = robot.lines.get(r.id);
    b.setAttribute("aria-checked", String(r === route));
    b.disabled = !l;
    const p = l && live ? l.worst(now - WORST_OVER_MS, now)?.age : undefined;
    age.textContent = p === undefined ? "" : span(p);
  }
  if (robot.node) controls.refresh(robot.node, robot.linkUp);
  veil(line);
  if (line && live) {
    const graph = robot.node!.graph;
    const closed = line.stations.map((s) => !isOpen(graph, s));
    const worst = line.worst(now - WORST_OVER_MS, now);
    view = {
      closed,
      legs: line.legs(now - 2500, now),
      ended: line.ended(now - 5000),
      worst,
      story: worst && tell(line, worst, closed, usual.of(line), BUDGET_MS, route.frame),
      current: currentOf(line.acted, now),
    };
    if (worst && worst.age <= BUDGET_MS) usual.learn(line, view.legs);
    signs.paint(line, robot.traffic, diagram.layout(line.rows), view.legs, view.story?.slow ?? -1, view.closed, view.ended, now);
  } else view = { ...view, worst: null, story: null, current: null };
  const peak = view.worst?.age;
  const over = peak !== undefined && peak > BUDGET_MS;
  set("why", view.story?.why ?? waiting());
  set("parts", line && view.worst ? partsBar(partsOf(line, view.worst, view.story?.blamed ?? -1), view.worst.age) : "");
  set("headline", headline(line, peak));
  document.body.classList.toggle("over", over);
  document.body.classList.toggle("gone", peak !== undefined && peak > 1500);

  const b = controls.braking;
  const known = !Number.isNaN(speed) && !Number.isNaN(b) && peak !== undefined;
  const v = Math.max(0, speed);
  const reaction = (v * (peak ?? 0)) / 1000;
  const braking = (v * v) / (2 * b);
  set("stoptext", !known ? "Stopping distance is not known." : v < 0.02 ? "The robot is standing still." : `If someone stepped out now, it would need <b>${(reaction + braking).toFixed(2)} m</b> to stop, <b class="react">${reaction.toFixed(2)} m</b> of it before braking.`);
  paintStop(el<HTMLCanvasElement>("stopbar"), known ? reaction : 0, known ? braking : 0, live ? picture.distance : NaN);
  set("caption", picture.problem || (diagram.hovered ? "Picture and box of the frame under the pointer." : "Picture: newest frame. Box: the person, as the wheels know them."));
  past.paint();
  set("incidents", history.incidents.length ? history.incidents.slice(0, 4).map((i) => `<li><time>${clockText(i.from)}</time> <b>${span(i.worst)}</b> ${i.cause}</li>`).join("") : "<li>Nothing over budget yet.</li>");
}

setInterval(slowPaint, 200);
setInterval(() => {
  const line = robot.lines.get(route.id);
  if (!line || !robot.clock.known || line.arrivals.length < 12) return;
  const now = robot.now();
  // A hidden tab paints nothing, so old frames are let go here as well.
  for (const l of robot.lines.values()) l.settle(now);
  const worst = robot.state === "live" ? line.worst(now - 1000, now) : null;
  const story = worst && tell(line, worst, view.closed, usual.of(line), BUDGET_MS, route.frame);
  history.add(now, worst?.age ?? null, story?.cause ?? "");
}, 1000);

function paint(): void {
  requestAnimationFrame(paint);
  const line = robot.lines.get(route.id);
  if (!line || !robot.clock.known) {
    picture.paint(null, NaN, null);
    diagram.example();
    return;
  }
  // With contact lost, this time stands still at the last sample, so the graph never looks live.
  const now = robot.now();
  if (robot.state === "live") for (const l of robot.lines.values()) l.settle(now);
  const live = robot.state === "live";
  const acted = line.acted;
  // The text is renewed a few times a second, and at once when another frame reaches the wheels, so it always speaks of the box drawn.
  if (live && view.current?.frame !== acted) view.current = currentOf(acted, now);
  diagram.paint(line, robot.traffic, view.closed, view.worst, view.current, now, live);
  picture.paint(acted?.key ?? null, view.current?.age ?? (acted ? robot.clock.now() - acted.t[0]! : NaN), diagram.hovered?.key ?? null);
  el("graph").classList.toggle("frozen", diagram.frozenAt !== null);
  el("graph").dataset.frozen = diagram.frozenAt === null ? "" : `Frozen at ${clockText(diagram.frozenAt)}. The robot is still running.`;
}
slowPaint();
paint();
void robot.connect();
