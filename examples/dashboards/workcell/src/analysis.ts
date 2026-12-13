// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BORE, C, depthOf, HELD, INSERT, NORMAL_PHASES, PART_WEIGHT, PHASES, SEARCH_LIMIT, STOPPED } from "./model";
import { Reference } from "./reference";
import type { Cycle, Store } from "./store";

const BINS = 61;

/** The good cycles behind the torque ranges: those of one slot when there are enough, else those of every slot. */
export interface TorqueBasis {
  reference: Reference;
  count: number;
  slot: number | null;
}

/** What undisturbed cycles look like. */
export interface Typical {
  /** Good cycles behind the numbers. */
  count: number;
  /** Median seconds per phase, by phase number. */
  durations: number[];
  total: number;
  /** Axial force at evenly spaced depths from 0 to the bore's depth: 5th, 50th and 95th percentile. Null below three good cycles. */
  band: { low: Float32Array; mid: Float32Array; high: Float32Array } | null;
  /** What the torques of a cycle in this slot of the pallet are compared with. Null below three good cycles. */
  torques: (slot: number) => TorqueBasis | null;
}

const quantile = (sorted: number[], p: number): number => {
  const x = (sorted.length - 1) * p;
  const i = Math.floor(x);
  const a = sorted[i] ?? 0;
  return a + ((sorted[i + 1] ?? a) - a) * (x - i);
};
const median = (v: number[]): number => quantile([...v].sort((a, b) => a - b), 0.5);

export function durations(cycle: Cycle): number[] {
  const out = PHASES.map(() => 0);
  for (const s of cycle.segments) out[s.phase] = (out[s.phase] ?? 0) + s.to - s.from;
  return out;
}

/** The lowest speed override the cycle ran at while it moved for at least half a second. */
export function speedOf(cycle: Cycle): number {
  const rates: number[] = [];
  for (let i = 0; i < cycle.count; i += 5) if (cycle.at(i, C.phase) < HELD) rates.push(cycle.at(i, C.rate));
  return rates.length ? quantile(rates.sort((a, b) => a - b), 0.1) : 1;
}

/**
 * The axial force the sensor reads before contact, newtons: the median over the align phase. It is about zero with a part in the
 * hand. Charts and limits of contact subtract it, because an offset is not contact.
 */
export function levelOf(cycle: Cycle): number {
  const v: number[] = [];
  for (let i = 0; i < cycle.count; i++) if (cycle.at(i, C.phase) === INSERT - 1) v.push(cycle.at(i, C.fz));
  return v.length > 10 ? median(v) : 0;
}

/** The highest contact force in the bore, with the level before contact removed. */
export function contactPeak(cycle: Cycle): number {
  const level = levelOf(cycle);
  let peak = 0;
  for (let i = 0; i < cycle.count; i++) if (cycle.at(i, C.phase) === INSERT) peak = Math.max(peak, cycle.at(i, C.fz) - level);
  return peak;
}

export const depthBin = (i: number): number => (i / (BINS - 1)) * BORE;

function curve(cycle: Cycle): Float32Array {
  const out = new Float32Array(BINS).fill(NaN);
  const level = levelOf(cycle);
  let bin = 0;
  for (let i = 0; i < cycle.count && bin < BINS; i++) {
    if (cycle.at(i, C.phase) !== INSERT) continue;
    const d = depthOf(cycle.at(i, C.tz));
    while (bin < BINS && d >= depthBin(bin) - 0.02) out[bin++] = cycle.at(i, C.fz) - level;
  }
  // The seating push happens at full depth: the last bin holds its peak.
  for (let i = 0; i < cycle.count; i++) if (cycle.at(i, C.phase) === INSERT && depthOf(cycle.at(i, C.tz)) > BORE - 0.3) out[BINS - 1] = Math.max(out[BINS - 1] || 0, cycle.at(i, C.fz) - level);
  return out;
}

/** The good cycles behind "typical": the newest ones, so that it follows the cell and stays cheap to compute. */
const REFERENCE_CYCLES = 24;
/** The posture of the arm, and with it the torques, depend on the slot: at most this many of its good cycles are compared. */
const SLOT_CYCLES = 12;

export function typicalOf(store: Store): Typical {
  const clean = store.cycles.filter((c) => c.outcome === "ok" && c.recorded && speedOf(c) > 0.95 && !c.segments.some((s) => s.phase >= HELD));
  // A cycle that repeated a step ends well but is not typical.
  const usual = clean.length ? median(clean.map((c) => c.length)) : 0;
  const steady = clean.filter((c) => Math.abs(c.length - usual) < 1);
  const good = steady.slice(-REFERENCE_CYCLES);
  const all = good.map(durations);
  const phases = PHASES.map((_, p) => (all.length ? median(all.map((d) => d[p] ?? 0)) : 0));
  let band: Typical["band"] = null;
  if (good.length >= 3) {
    const curves = good.map(curve);
    band = { low: new Float32Array(BINS), mid: new Float32Array(BINS), high: new Float32Array(BINS) };
    for (let b = 0; b < BINS; b++) {
      const v = curves.map((c) => c[b] ?? NaN).filter(Number.isFinite).sort((x, y) => x - y);
      band.low[b] = quantile(v, 0.05);
      band.mid[b] = quantile(v, 0.5);
      band.high[b] = quantile(v, 0.95);
    }
  }
  const bases = new Map<number, TorqueBasis | null>();
  const torques = (slot: number): TorqueBasis | null => {
    let basis = bases.get(slot);
    if (basis === undefined) {
      const same = steady.filter((c) => c.slot === slot).slice(-SLOT_CYCLES);
      const own = same.length >= 3;
      const used = own ? same : good;
      basis = used.length >= 3 ? { reference: new Reference(used, phases), count: used.length, slot: own ? slot : null } : null;
      bases.set(slot, basis);
    }
    return basis;
  };
  return { count: good.length, torques, durations: phases, total: phases.reduce((a, b) => a + b, 0), band };
}

/** A moment worth looking at: a force limit passed, or the part gone from the gripper. */
export interface Moment {
  t: number;
  kind: "force" | "lost";
  value: number;
}

const cache = new WeakMap<Cycle, { count: number; revision: number; moments: Moment[] }>();

/** The moments of a cycle, in seconds from its start. Each push above the search limit counts once, at its peak. */
export function momentsOf(cycle: Cycle): Moment[] {
  const hit = cache.get(cycle);
  if (hit && hit.count === cycle.count && hit.revision === cycle.revision) return hit.moments;
  const out: Moment[] = [];
  let over: Moment | null = null;
  let lost = false;
  for (let i = 0; i < cycle.count; i++) {
    const phase = cycle.at(i, C.phase);
    const t = cycle.at(i, C.t);
    const f = cycle.at(i, C.fz);
    if (phase === INSERT && f > SEARCH_LIMIT) {
      if (!over) out.push((over = { t, kind: "force", value: f }));
      else if (f > over.value) Object.assign(over, { t, value: f });
    } else if (f < SEARCH_LIMIT * 0.6 || phase !== INSERT) over = null;
    if (!lost && phase >= 2 && phase <= INSERT && cycle.at(i, C.finger) < 0.0112) {
      lost = true;
      out.push({ t, kind: "lost", value: 0 });
    }
  }
  cache.set(cycle, { count: cycle.count, revision: cycle.revision, moments: out });
  return out;
}

export interface Finding {
  tone: "plain" | "slow" | "failed";
  title: string;
  detail: string;
}

const s1 = (v: number): string => v.toFixed(1);

function rangeAt(typical: Typical, depth: number): string {
  if (!typical.band) return "";
  const b = Math.round((Math.min(BORE, Math.max(0, depth)) / BORE) * (BINS - 1));
  const [low, high] = [(typical.band.low[b] ?? 0).toFixed(0), (typical.band.high[b] ?? 0).toFixed(0)];
  return `Good cycles pass that depth at ${low === high ? `about ${low}` : `${low} to ${high}`} N.`;
}

function sideLoad(cycle: Cycle, row: number): string {
  const fx = cycle.at(row, C.fx);
  const fy = cycle.at(row, C.fy);
  const f = Math.hypot(fx, fy);
  if (f < 5) return "";
  const axis = Math.abs(fx) > Math.abs(fy) ? (fx > 0 ? "+x" : "−x") : fy > 0 ? "+y" : "−y";
  return ` Side load ${f.toFixed(0)} N, mostly ${axis}.`;
}

/** What the insertion of a lost part shows, once it is over. */
function emptyBore(cycle: Cycle, typical: Typical): string {
  if (cycle.end === null || !typical.band) return "";
  const seat = typical.band.mid[BINS - 1] ?? 0;
  return ` In the bore, force never passed ${contactPeak(cycle).toFixed(1)} N; a part seats at ${seat.toFixed(0)} N.`;
}

/** What an offset before contact means, for the force chart. */
export function levelNote(level: number): string {
  const weight = Math.abs(level - PART_WEIGHT) < 1 ? ", the weight of the missing part" : "";
  return `${level.toFixed(1)} N removed: read before any contact${weight}`;
}

/** Where a running cycle has lost time so far, from its finished phases. */
function pace(cycle: Cycle, typical: Typical): string {
  if (typical.count < 3 || (cycle.segments[0]?.from ?? 0) > 0.2) return "No limit reached.";
  const done = cycle.segments.slice(0, -1);
  const own = durations(cycle);
  let worst = -1;
  let lateBy = 0.6;
  for (const s of done) {
    const extra = (own[s.phase] ?? 0) - (typical.durations[s.phase] ?? 0);
    if (extra > lateBy) {
      worst = s.phase;
      lateBy = extra;
    }
  }
  return worst < 0 ? "On pace, no limit reached." : `${s1(lateBy)} s lost in the ${(PHASES[worst] ?? "").toLowerCase()}, no limit reached.`;
}

/** Says in words why a cycle was slow or failed, from its samples against the typical cycle. */
export function explain(cycle: Cycle, typical: Typical): Finding {
  const name = `Cycle ${cycle.id}`;
  const moments = momentsOf(cycle);
  const pushes = moments.filter((m) => m.kind === "force");
  const worst = pushes.reduce<Moment | null>((a, b) => (a && a.value > b.value ? a : b), null);
  const lost = moments.find((m) => m.kind === "lost");
  const stopped = cycle.segments.some((s) => s.phase === STOPPED);
  if (cycle.count === 0) return { tone: "plain", title: name, detail: "Its recording has not arrived." };

  if (stopped && worst) {
    const row = cycle.rowAt(worst.t);
    const depth = depthOf(cycle.at(row, C.tz));
    return { tone: "failed", title: `${name} jammed at ${depth.toFixed(0)} mm`, detail: `${worst.value.toFixed(0)} N tripped the protective stop on push ${pushes.length}. ${rangeAt(typical, depth)}${sideLoad(cycle, row)}` };
  }
  if (stopped && cycle.end === null) return { tone: "failed", title: `${name} is in a protective stop`, detail: cycle.reason ? `${cycle.reason}.` : "The cause has not arrived." };
  if (lost) {
    const segment = cycle.segments.find((s) => lost.t >= s.from && lost.t <= s.to);
    return { tone: "failed", title: `${name} lost its part`, detail: `The gripper closed past the part ${s1(lost.t - (segment?.from ?? 0))} s into the ${(PHASES[segment?.phase ?? 2] ?? "").toLowerCase()}.${emptyBore(cycle, typical)}` };
  }
  if (cycle.outcome === "failed") return { tone: "failed", title: `${name} failed`, detail: `${cycle.reason}.` };

  const own = durations(cycle);
  const late = cycle.length - typical.total;
  if (pushes.length > 0 && worst) {
    const depth = depthOf(cycle.at(cycle.rowAt(worst.t), C.tz));
    const passes = pushes.length === 1 ? "one search pass" : `${pushes.length} search passes`;
    const title = cycle.end === null ? `${name} is searching for the bore` : `${name} was ${s1(late)} s slow: ${passes}`;
    return { tone: "slow", title, detail: `A push hit ${worst.value.toFixed(0)} N at ${depth.toFixed(0)} mm, so the arm backed out and circled. ${rangeAt(typical, depth)}` };
  }
  if (cycle.end === null) {
    const phase = cycle.segments[cycle.segments.length - 1]?.phase ?? 0;
    const speed = cycle.at(cycle.count - 1, C.rate);
    const detail = phase === HELD ? "The arm holds its position." : speed < 0.95 ? `Moving at ${(speed * 100).toFixed(0)}% speed.` : pace(cycle, typical);
    return { tone: "plain", title: `${name}: ${(PHASES[phase] ?? "").toLowerCase()}`, detail };
  }
  if (typical.count >= 3 && late > 0.6) {
    const held = own[HELD] ?? 0;
    const speed = speedOf(cycle);
    if (held > late * 0.5) return { tone: "slow", title: `${name} was paused for ${s1(held)} s`, detail: "The rest of it ran at the usual pace." };
    if (speed < 0.95) return { tone: "slow", title: `${name} ran at ${(speed * 100).toFixed(0)}% speed`, detail: `It took ${s1(cycle.length)} s, ${s1(late)} s more than typical. Forces were normal.` };
    const p = NORMAL_PHASES.reduce<number>((a, b) => ((own[b] ?? 0) - (typical.durations[b] ?? 0) > (own[a] ?? 0) - (typical.durations[a] ?? 0) ? b : a), 0);
    return { tone: "slow", title: `${name} was ${s1(late)} s slow in the ${(PHASES[p] ?? "").toLowerCase()}`, detail: cycle.reason ? `${cycle.reason}.` : `${PHASES[p]} took ${s1(own[p] ?? 0)} s, typically ${s1(typical.durations[p] ?? 0)} s.` };
  }
  let peak = 0;
  for (let i = 0; i < cycle.count; i++) peak = Math.max(peak, cycle.at(i, C.fz));
  return { tone: "plain", title: `${name} was normal`, detail: `${s1(cycle.length)} s, typical ${s1(typical.total)} s. Seated at ${peak.toFixed(0)} N.` };
}

/** One or two words for the tape. */
export function tag(cycle: Cycle): string {
  if (cycle.segments.some((s) => s.phase === STOPPED)) return "Jammed";
  const m = momentsOf(cycle);
  if (m.some((x) => x.kind === "lost")) return "Part lost";
  if (cycle.outcome === "failed") return "Failed";
  return m.length > 0 ? "Searched" : "";
}
