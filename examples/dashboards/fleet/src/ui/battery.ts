// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The battery of the selected robot: the last ten minutes as measured, and where the present drain leads.

import { fresh } from "../dom";
import type { Fleet, Robot } from "../fleet";
import { palette } from "../theme";

const RESERVE = 15;
const FULL = 92;
const BACK_S = 600;

export interface Forecast {
  text: string;
  minutes: number;
  to: number;
}

export function forecast(r: Robot): Forecast {
  if (Number.isNaN(r.battery)) return { text: "No battery reading yet", minutes: 0, to: 0 };
  if (r.state === "charging") {
    const m = Math.max(0, (FULL - r.battery) / Math.max(1, -r.drain));
    return { text: m < 1 ? "Back to work in under a minute" : `Back to work in ${Math.round(m)} min`, minutes: m, to: FULL };
  }
  if (r.battery <= RESERVE) {
    const m = r.battery / Math.max(0.3, r.drain);
    return { text: `Below reserve, empty in ${Math.max(0, Math.round(m))} min`, minutes: m, to: 0 };
  }
  const m = (r.battery - RESERVE) / Math.max(0.3, r.drain);
  return { text: m > 60 ? "Reaches its reserve in over an hour" : m < 1 ? "Reaches its reserve in under a minute" : `Reaches its reserve in ${Math.round(m)} min`, minutes: m, to: RESERVE };
}

/** The forecast in the width of a table cell. */
export function outlook(r: Robot): string {
  if (Number.isNaN(r.battery)) return "";
  const f = forecast(r);
  const m = f.minutes < 1 ? "under 1 min" : f.minutes > 60 ? "1 h or more" : `${Math.round(f.minutes)} min`;
  return r.state === "charging" ? `ready in ${m}` : r.battery <= RESERVE ? "below reserve" : `low in ${m}`;
}

export function drawBattery(canvas: HTMLCanvasElement, fleet: Fleet, r: Robot): void {
  const { g, w, h } = fresh(canvas);
  const f = forecast(r);
  const ahead = Math.max(600, Math.min(2400, f.minutes * 60 * 1.15));
  const now = fleet.now();
  const x = (t: number): number => ((t + BACK_S) / (BACK_S + ahead)) * w;
  const base = h - 16;
  const y = (p: number): number => 5 + (base - 5) * (1 - p / 100);
  g.font = "500 11px Barlow, sans-serif";
  g.textBaseline = "alphabetic";
  g.fillStyle = palette.line;
  g.fillRect(0, y(0), w, 1);
  g.fillRect(0, y(100), w, 1);
  g.strokeStyle = palette.quiet;
  g.lineWidth = 1.5;
  g.setLineDash([6, 4]);
  g.beginPath();
  g.moveTo(0, y(RESERVE));
  g.lineTo(w, y(RESERVE));
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = palette.quiet;
  g.textAlign = "left";
  g.fillText("Reserve 15%", 0, y(RESERVE) - 4);
  g.textAlign = "center";
  g.fillText("now", x(0), h - 2);
  g.textAlign = "left";
  g.fillText("-10 min", 0, h - 2);
  g.textAlign = "right";
  g.fillText(`+${Math.round(ahead / 60)} min`, w, h - 2);
  const past = r.levels.filter(([t]) => now - t < BACK_S);
  g.strokeStyle = palette.ink;
  g.lineWidth = 2;
  g.lineJoin = "round";
  g.beginPath();
  past.forEach(([t, p], i) => (i ? g.lineTo(x(t - now), y(p)) : g.moveTo(x(t - now), y(p))));
  if (Number.isNaN(r.battery)) return;
  g.lineTo(x(0), y(r.battery));
  g.stroke();
  // The forecast is a straight line at the present rate, drawn lighter than what was measured.
  const bad = r.state !== "charging" && f.minutes < 5;
  g.strokeStyle = bad ? palette.warn : palette["ink-3"];
  g.beginPath();
  g.moveTo(x(0), y(r.battery));
  const end = Math.min(ahead, f.minutes * 60);
  const reach = r.battery + (f.to - r.battery) * (f.minutes ? end / (f.minutes * 60) : 1);
  g.lineTo(x(end), y(reach));
  g.stroke();
  g.beginPath();
  g.arc(x(0), y(r.battery), 4, 0, 7);
  g.fillStyle = palette.ink;
  g.fill();
}

export function drawSpeed(canvas: HTMLCanvasElement, fleet: Fleet, r: Robot): void {
  const { g, w, h } = fresh(canvas);
  const now = fleet.now();
  g.fillStyle = palette.line;
  g.fillRect(0, h - 1, w, 1);
  g.strokeStyle = palette.ink;
  g.lineWidth = 2;
  g.lineJoin = "round";
  g.beginPath();
  r.speeds.filter(([t]) => now - t < BACK_S).forEach(([t, v], i) => {
    const px = w * (1 - (now - t) / BACK_S);
    const py = h - 2 - (Math.max(0, v) / 1.4) * (h - 5);
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  });
  g.stroke();
}
