// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Changes a full-page canvas colour at known times. The harness measures the same changes through
// the screencast path to find the method's own offset. Draws run from timers, at arbitrary phase
// against the display refresh, as the arms' draws do; the draw time is taken right after the fill.

import { counterToRgb } from "../src/color.js";
import { nowMs } from "./common.js";

interface Draw {
  counter: number;
  tMs: number;
}

const params = new URLSearchParams(location.search);
const seconds = Number(params.get("seconds") ?? "15");
const canvas = document.getElementById("c") as HTMLCanvasElement;
const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
const draws: Draw[] = [];
let done = false;
let counter = 0;
const endAt = performance.now() + seconds * 1000;

function step(): void {
  if (performance.now() > endAt) {
    done = true;
    return;
  }
  const [r, g, b] = counterToRgb(counter);
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  draws.push({ counter, tMs: nowMs() });
  counter = (counter + 1) % 512;
  setTimeout(step, 60 + Math.random() * 80);
}

declare global {
  interface Window {
    __calibration?: { done: boolean; draws: Draw[] };
  }
}
window.__calibration = {
  get done() {
    return done;
  },
  draws,
};
step();
