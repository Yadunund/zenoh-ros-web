// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The stopping distance drawn to scale on the floor in front of the robot.

import { begin, inks, SIGN, TEXT } from "./canvas.js";

const METRES = 4.5;

export function paintStop(canvas: HTMLCanvasElement, reaction: number, braking: number, person: number): void {
  const { g, w, h } = begin(canvas);
  const c = inks();
  const left = 34;
  const per = (w - left - 18) / METRES;
  const floor = h - 18;
  const x = (m: number): number => left + Math.min(m, METRES) * per;

  g.font = TEXT;
  g.textAlign = "center";
  g.textBaseline = "top";
  for (let m = 0; m <= METRES; m++) {
    g.fillStyle = c.rule;
    g.fillRect(Math.round(x(m)), floor, 1, 5);
    g.fillStyle = c.muted;
    g.fillText(m === 0 ? "0" : `${m} m`, x(m), floor + 5);
  }
  g.fillStyle = c.rule;
  g.fillRect(0, floor, w, 1);

  // The robot, its front at zero.
  g.fillStyle = c.ink;
  g.fillRect(left - 28, floor - 24, 26, 17);
  g.beginPath();
  g.arc(left - 22, floor - 4, 4, 0, 7);
  g.arc(left - 8, floor - 4, 4, 0, 7);
  g.fill();

  const a = x(reaction);
  const b = x(reaction + braking);
  g.fillStyle = c.accent;
  g.fillRect(left, floor - 12, Math.max(0, a - left - 1), 12);
  g.fillStyle = c.muted;
  g.fillRect(a + 1, floor - 12, Math.max(0, b - a - 1), 12);

  if (!Number.isNaN(person)) {
    const p = x(person);
    g.fillStyle = reaction + braking > person ? c.stop : c.ink;
    g.beginPath();
    g.arc(p, floor - 31, 4.5, 0, 7);
    g.fill();
    g.beginPath();
    g.roundRect(p - 4.5, floor - 25, 9, 25, 4);
    g.fill();
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.font = SIGN;
    const text = `${person.toFixed(1)} m`;
    const before = p + 12 + g.measureText(text).width > w;
    if (before) g.textAlign = "right";
    g.fillStyle = c.ink;
    g.fillText(text, before ? p - 11 : p + 11, floor - 18);
  }
}
