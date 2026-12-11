// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The page of the layer-overhead scenario. The harness drives it through window.__layers: it lists
// the cases (layer-cases.ts), times one, and spins one for allocation sampling.

import { pageInfo, type PageInfo } from "./common.js";
import { alignedCopy, defs, fixedCosts, fixtures, hex, type CaseDef, type CaseInfo, type CaseResult, type PreparedCase } from "./layer-cases.js";
import { hold, summarizeNs, time } from "./timing.js";

export type { CaseInfo, CaseResult, FixedCosts, LayerName, TokenCost } from "./layer-cases.js";

const prepared = new Map<string, PreparedCase>();
let cases: CaseDef[] = [];

async function load(): Promise<void> {
  const res = await fetch("/payloads/bench/manifest.json");
  if (!res.ok) throw new Error("no benchmark payloads served; run: pixi run -e bench capture-fixtures --set bench");
  const manifest = (await res.json()) as { fixtures: { name: string; type: string; keyexpr?: string; attachment?: string; file: string }[] };
  for (const f of manifest.fixtures) {
    if (!f.keyexpr || !f.attachment) continue;
    const bytes = new Uint8Array(await (await fetch(`/payloads/bench/${f.file}`)).arrayBuffer());
    fixtures.set(f.name, { name: f.name, type: f.type, keyexpr: f.keyexpr, attachment: hex(f.attachment), cdr: alignedCopy(bytes) });
  }
}

async function prepare(id: string): Promise<{ def: CaseDef; prep: PreparedCase }> {
  const def = cases.find((c) => c.id === id);
  if (!def) throw new Error(`unknown case ${id}`);
  let prep = prepared.get(id);
  if (!prep) {
    prep = await def.setup();
    prepared.set(id, prep);
  }
  return { def, prep };
}

function info(c: CaseInfo): CaseInfo {
  return { id: c.id, layer: c.layer, op: c.op, payload: c.payload, bytes: c.bytes };
}

async function measure(id: string, budgetMs: number): Promise<CaseResult> {
  const base = cases.find((c) => c.id === id);
  if (!base) throw new Error(`unknown case ${id}`);
  try {
    const { def, prep } = await prepare(id);
    const t = time(prep.run, budgetMs);
    return { ...info(def), batch: t.batch, batches: t.samples.length, ns: summarizeNs(t.samples), detail: prep.detail ?? {} };
  } catch (e) {
    return { ...info(base), batch: 0, batches: 0, ns: { min: 0, p50: 0, p99: 0, mean: 0 }, detail: {}, error: String(e) };
  }
}

/** Runs a prepared case `n` times without timing, for the harness's allocation sampling. */
async function spin(id: string, n: number): Promise<number> {
  const { prep } = await prepare(id);
  for (let i = 0; i < n; i++) hold(prep.run());
  return n;
}

const api = {
  ready: false,
  error: null as string | null,
  info: null as PageInfo | null,
  cases: (): CaseInfo[] => cases.map(info),
  measure,
  spin,
  fixedCosts,
};

declare global {
  interface Window {
    __layers: typeof api;
  }
}
window.__layers = api;
load().then(
  () => {
    api.info = pageInfo();
    cases = defs();
    api.ready = true;
  },
  (e: unknown) => {
    api.error = String(e);
  },
);
