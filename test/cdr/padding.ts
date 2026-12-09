// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Finds the alignment padding bytes of a CDR payload. rmw_zenoh's serializer leaves padding as
// whatever the buffer held, so two valid encodings of one message can differ there.

import { NUMERIC, Planner, type Plan, type PlanField } from "../../src/cdr/plan.js";
import type { Registry } from "../../src/cdr/registry.js";

export function paddingOffsets(registry: Registry, type: string, payload: Uint8Array): Set<number> {
  const plan = new Planner(registry).plan(type);
  const dv = new DataView(payload.buffer, payload.byteOffset + 4, payload.length - 4);
  const pad = new Set<number>();
  let p = 0;
  const align = (n: number): void => {
    while (p % n !== 0) pad.add(4 + p++);
  };
  const scalar = (f: PlanField): void => {
    switch (f.kind) {
      case "num": {
        const size = NUMERIC[f.num as keyof typeof NUMERIC].size;
        align(size);
        p += size;
        return;
      }
      case "bool":
        p += 1;
        return;
      case "string": {
        align(4);
        const n = dv.getUint32(p, true);
        p += 4 + (f.wide ? n * 4 : n);
        return;
      }
      case "msg":
        message(f.msg as Plan);
    }
  };
  const field = (f: PlanField): void => {
    if (f.array === null) return scalar(f);
    let n: number;
    if (f.array.kind === "seq") {
      align(4);
      n = dv.getUint32(p, true);
      p += 4;
    } else n = f.array.size;
    if (f.kind === "num") {
      const size = NUMERIC[f.num as keyof typeof NUMERIC].size;
      if (n > 0) align(size);
      p += n * size;
      return;
    }
    for (let i = 0; i < n; i++) scalar(f);
  };
  const message = (m: Plan): void => m.fields.forEach(field);
  message(plan);
  return pad;
}
