// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { explain, momentsOf, tag, typicalOf, type Finding, type Typical } from "./analysis";
import { Commands } from "./commands";
import { Cursor } from "./cursor";
import { ForceChart } from "./force-chart";
import { Link } from "./link";
import { STRIDE } from "./model";
import { PhaseStrip } from "./phase-strip";
import { CellScene, type Shot } from "./scene";
import { Store, type Cycle } from "./store";
import { readColors } from "./surface";
import { Tape } from "./tape";
import { TorqueCharts } from "./torque-charts";
import type { View } from "./view";

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector(selector) as T;
const canvas = (id: string): HTMLCanvasElement => $<HTMLCanvasElement>(`#${id}`);
const query = new URLSearchParams(location.search);
const root = document.documentElement;

const store = new Store();
const cursor = new Cursor(store);
const link = new Link(query.get("router") ?? "ws://127.0.0.1:7612", store);
const commands = new Commands(link);

const setTheme = (theme: string): void => {
  root.dataset["theme"] = theme;
  readColors();
};
setTheme(query.get("theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"));

let shown: Cycle | null = null;
const seek = (t: number): void => {
  if (shown) cursor.hold(shown.start + Math.min(shown.length, Math.max(0, t)));
};
const force = new ForceChart(canvas("force"));
const torques = new TorqueCharts(canvas("torques"), seek);
const strip = new PhaseStrip(canvas("strip"), seek);
const tape = new Tape(canvas("tape"), store, cursor);
const scene = new CellScene(canvas("cell"), $("#force-label"), $("#ghost-key"));
await Promise.all([document.fonts.load('500 semi-condensed 12px "Archivo Variable"'), scene.open()]);

// ---- controls ----

const jumpCycle = (by: number): void => {
  if (!shown) return;
  const next = store.cycles[store.cycles.indexOf(shown) + by];
  if (next) goTo(next);
};
/** Shows a cycle at the moment that matters: its worst push or the loss of the part, else the middle of its insertion. */
const goTo = (c: Cycle): void => {
  const moments = momentsOf(c);
  const moment = moments.reduce((a, b) => (b.value >= a.value ? b : a), moments[0] ?? { t: -1, kind: "force" as const, value: 0 });
  const insertion = c.segments.find((s) => s.phase === 4);
  cursor.jump(c.start + (moment.t >= 0 ? moment.t : insertion ? (insertion.from + insertion.to) / 2 : c.length / 2));
};
const lastProblem = (): void => {
  const before = cursor.live ? Infinity : (shown?.start ?? Infinity);
  const problems = store.cycles.filter((c) => c.end !== null && tag(c) !== "");
  const found = problems.filter((c) => c.start < before).pop() ?? problems.pop();
  if (found) goTo(found);
};
const on = (id: string, fn: () => void): void => $(`#${id}`).addEventListener("click", fn);
on("previous", () => jumpCycle(-1));
on("next", () => jumpCycle(1));
on("problem", lastProblem);
on("play", () => cursor.togglePlay());
on("live", () => cursor.goLive());
on("theme", () => {
  setTheme(root.dataset["theme"] === "dark" ? "light" : "dark");
  scene.recolor();
});
const shots = document.querySelectorAll<HTMLButtonElement>("[data-shot]");
for (const b of shots) b.addEventListener("click", () => scene.setShot(b.dataset["shot"] as Shot));
scene.onShot = (shot) => shots.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset["shot"] === shot)));
window.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  if (target.matches("input, button") && [" ", "Enter", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
  const size = e.shiftKey ? 1 : 0.1;
  const actions: Record<string, () => void> = {
    ArrowLeft: () => cursor.step(-size), ArrowRight: () => cursor.step(size), "[": () => jumpCycle(-1), "]": () => jumpCycle(1),
    " ": () => cursor.togglePlay(), Escape: () => cursor.goLive(), End: () => cursor.goLive(),
  };
  const action = actions[e.key];
  if (!action || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  action();
});

// ---- painting ----

const put = (el: HTMLElement, value: string): void => {
  if (el.textContent !== value) el.textContent = value;
};
const els = { state: $("#state"), stateText: $("#state-text"), title: $("#title"), detail: $("#detail"), note: $("#note"), noteTitle: $("#note-title"), noteText: $("#note-text"), behind: $("#behind"), live: $("#live"), play: $("#play"), when: $("#when"), finding: $("#finding"), basis: $("#basis") };
const sample = new Float32Array(STRIDE);
const ghost = new Float32Array(STRIDE);
let typical: Typical = typicalOf(store);
let typicalVersion = -1;
let last = performance.now();

function paintState(stale: boolean): void {
  const s = link.status;
  let key = "wait";
  let label = "Connecting";
  if (link.state === "reconnecting") label = "Link lost";
  else if (link.state === "open" && stale) label = s ? "No data" : "Waiting for the workcell";
  else if (s) {
    key = s.state;
    label = s.state === "stopped" ? `Protective stop in cycle ${s.cycle}, waiting for a reset` : s.state === "paused" ? "Paused" : s.speed < 0.995 ? `Running at ${Math.round(s.rate * 100)}%` : "Running";
    if (s.state !== "stopped") label += `, cycle ${s.cycle}`;
  }
  els.state.dataset["state"] = key;
  put(els.stateText, label);
}

function paintNote(stale: boolean): void {
  let title = "";
  let body = "";
  const buffered = store.cycles.length > 0 ? " The cycles already received can still be scrubbed." : "";
  if (link.state === "connecting") {
    title = "Looking for the router";
    body = `${link.url}${link.attempts > 1 ? `, attempt ${link.attempts}` : ""}. Start it with run.sh workcell.`;
  } else if (link.state === "reconnecting") {
    title = "Link to the router lost";
    body = `Reconnecting.${buffered}`;
  } else if (store.newest === 0) {
    title = "Router reached, no workcell yet";
    body = "Waiting for /joint_states and /workcell/status.";
  } else if (stale) {
    title = `No data for ${link.silence.toFixed(0)} s`;
    body = cursor.live ? `The last known pose is shown.${buffered}` : "You are looking at received data from before that.";
  } else if (scene.errors.length > 0) {
    title = "Part of the robot did not load";
    body = scene.errors[0] ?? "";
  }
  els.note.hidden = title === "";
  els.note.classList.toggle("full", store.cycles.length === 0);
  put(els.noteTitle, title);
  put(els.noteText, body);
}

function paintCursor(): void {
  root.classList.toggle("past", !cursor.live);
  els.live.hidden = cursor.live;
  const behind = store.newest - cursor.t;
  put(els.behind, behind < 100 ? `${behind.toFixed(0)} s behind` : `${Math.floor(behind / 60)}:${String(Math.floor(behind % 60)).padStart(2, "0")} behind`);
  put(els.play, cursor.mode === "replay" ? "Hold" : cursor.live ? "Hold here" : "Replay");
}

function paintFinding(f: Finding, c: Cycle, t: number, stale: boolean): void {
  els.finding.dataset["tone"] = f.tone;
  put(els.title, f.title);
  const old = stale && cursor.live;
  put(els.detail, old && c.end === null ? "Where it stood when the data stopped." : f.detail);
  put(els.when, old ? `Not live: last sample ${link.silence.toFixed(0)} s ago` : cursor.live ? "Live" : `${t.toFixed(2)} s into cycle ${c.id}`);
}

function frame(nowMs: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(1, (nowMs - last) / 1000);
  last = nowMs;
  if (store.version !== typicalVersion) {
    typicalVersion = store.version;
    typical = typicalOf(store);
  }
  if (link.description) scene.describe(link.description);
  const stale = link.silence > 0.8;
  store.pinned = cursor.live ? null : shown;
  tape.slide(dt);
  cursor.advance(stale ? store.newest : Date.now() / 1000 + link.skew, dt);
  paintState(stale);
  paintNote(stale);
  commands.update(link.state === "open" && !stale);
  const cycle = store.newest > 0 ? store.cycleAt(cursor.t) : null;
  root.classList.toggle("empty", cycle === null);
  if (!cycle) return;
  shown = cycle;
  const t = cursor.t - cycle.start;
  if (!cycle.sample(t, sample)) return;
  const previous = store.cycles.filter((c) => c.end !== null && c.count > 0 && c.start < cycle.start).pop() ?? null;
  const view: View = { cycle, t, sample, typical, live: cursor.live, previous };
  const running = store.cycles[store.cycles.length - 1];
  const ghostly = !cursor.live && !stale && running !== undefined && running.sample(Infinity, ghost);
  scene.show(cycle, t, sample, ghostly ? ghost : null, stale && cursor.live);
  paintCursor();
  const basis = typical.torques(cycle.slot);
  put(els.basis, !basis ? "no good cycles to compare with yet" : `grey: ${basis.count} good cycles ${basis.slot === null ? "of all slots" : `of slot ${basis.slot + 1}`}`);
  paintFinding(explain(cycle, typical), cycle, t, stale);
  force.draw(view);
  torques.draw(view);
  strip.draw(view);
  tape.draw(cycle);
}

void link.open();
requestAnimationFrame(frame);
