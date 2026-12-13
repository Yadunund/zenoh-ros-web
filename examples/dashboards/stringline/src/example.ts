// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The diagram explained by an example, shown until the first real frame arrives.

import { SIGN, TEXT, type Inks, type Surface } from "./canvas.js";

const ROWS = ["Camera", "Detector", "Planner", "Wheels"];

export function paintExample({ g, w, h }: Surface, c: Inks): void {
  const narrow = w < 600;
  const left = narrow ? 62 : 120;
  const top = narrow ? 92 : 96;
  const floor = h - 70;
  const y = (row: number): number => Math.round(top + ((floor - top) * row) / (ROWS.length - 1)) + 0.5;
  const x = (share: number): number => left + (w - left) * share;

  g.textAlign = "left";
  g.textBaseline = "alphabetic";
  g.fillStyle = c.ink;
  g.font = `600 ${narrow ? 18 : 24}px "Barlow Condensed", sans-serif`;
  const idea = ["Each string is one sensor frame", "on its way to the wheels."];
  if (narrow) idea.forEach((t, i) => g.fillText(t, 0, 18 + i * 21));
  else g.fillText(idea.join(" "), 0, 26);
  g.font = TEXT;
  g.fillStyle = c.muted;
  g.fillText("An example, not data. Time runs to the right.", 0, narrow ? 60 : 48);

  ROWS.forEach((name, row) => {
    g.strokeStyle = c.rule;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(left, y(row));
    g.lineTo(w, y(row));
    g.stroke();
    g.font = SIGN;
    g.fillStyle = c.ink;
    g.fillText(name, 0, y(row) + 5);
  });

  const string = (at: number[], colour: string, width: number): void => {
    g.strokeStyle = g.fillStyle = colour;
    g.lineWidth = width;
    g.lineJoin = g.lineCap = "round";
    g.beginPath();
    at.forEach((s, row) => (row ? g.lineTo(x(s), y(row)) : g.moveTo(x(s), y(0))));
    g.stroke();
  };
  const note = (text: string[], share: number, row: number, dx = 12): void => {
    g.font = TEXT;
    g.fillStyle = c.muted;
    text.forEach((t, i) => g.fillText(t, x(share) + dx, (y(Math.floor(row)) + y(Math.ceil(row))) / 2 + (i - (text.length - 1) / 2) * 15 + 4));
  };

  string([0.02, 0.06, 0.08, 0.1], c.ink, 2);
  note(["Steep: fast"], 0.07, 1.5);
  string([0.25, 0.43, 0.45, 0.47], c.late, 2);
  note(narrow ? ["Slanted:", "slow here"] : ["Slanted: the detector was slow"], 0.36, 0.5, narrow ? 8 : 18);
  string([0.6, 0.64], c.stop, 2);
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(x(0.64) - 7, y(1) + 5);
  g.lineTo(x(0.64) + 7, y(1) + 5);
  g.stroke();
  note(narrow ? ["Stops:", "skipped"] : ["Stops: the planner skipped it"], 0.64, 1.5, -4);
  string([0.76, 0.8, 0.82, 0.84], c.accent, 3.5);
  g.fillStyle = c.accent;
  g.fillRect(x(0.84), y(3) - 2, x(0.97) - x(0.84), 4);
  g.beginPath();
  g.arc(x(0.84), y(3), 5, 0, 7);
  g.fill();
  g.font = TEXT;
  g.fillStyle = c.muted;
  g.textAlign = "right";
  g.fillText(narrow ? "Blue: in use at the wheels now" : "Blue: in use at the wheels now, until the next one arrives", w, y(3) + 24);
  g.textAlign = "left";
}
