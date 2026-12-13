// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Says in one sentence why the data at the wheels got as old as it did. It speaks of one frame: the one behind the headline's number.

import { short } from "./names.js";
import { heldMs, legMs } from "./parts.js";
import type { Line, Stay } from "./trace.js";

export interface Story {
  why: string;
  /** A few words for the incident log. */
  cause: string;
  /** The leg to mark at the stations, or -1. */
  slow: number;
  /** The leg whose time made the age, or -1; a node that is gone has no such leg. */
  blamed: number;
}

export function tell(line: Line, stay: Stay, closed: boolean[], usual: number[] | null, budgetMs: number, frame: string): Story {
  const gone = closed.indexOf(true);
  if (gone >= 0) {
    const s = line.stations[gone]!;
    return { why: `The ${short(s.node)} has left the graph, so nothing publishes ${s.topic}.`, cause: `${short(s.node)} gone`, slow: gone, blamed: -1 };
  }
  const over = stay.age > budgetMs;
  const verdict = over ? `Over the ${budgetMs} ms budget.` : `Within the ${budgetMs} ms budget.`;
  const legs = line.stations.map((_, i) => legMs(stay, i));

  if (over && !usual) return { why: `${verdict} No node is named yet: the page is still learning what is usual here.`, cause: "still learning", slow: -1, blamed: -1 };
  if (over && usual) {
    let worst = -1;
    legs.forEach((ms, i) => {
      if (!Number.isNaN(ms) && (worst < 0 || ms - usual[i]! > legs[worst]! - usual[worst]!)) worst = i;
    });
    // A leg is blamed only when its extra time accounts for a good part of the excess.
    if (worst >= 0 && legs[worst]! > usual[worst]! * 1.3 && legs[worst]! - usual[worst]! > (stay.age - budgetMs) / 3) {
      const name = short(line.stations[worst]!.node);
      const skipped = stay.missed.filter((m) => m.row === worst).length;
      const also = skipped ? `, and skipped ${count(skipped, frame)}, which kept this one in use for ${heldMs(stay)} ms` : "";
      return { why: `${verdict} The ${name} took ${legs[worst]!} ms, usually ${Math.round(usual[worst]!)} ms${also}.`, cause: `${name} slow`, slow: worst, blamed: worst };
    }
  }
  const held = heldMs(stay);
  if (stay.missed.length) {
    const by = line.stations[stay.missed[0]!.row];
    const n = stay.missed.length;
    const name = by ? short(by.node) : "chain";
    return { why: `${verdict} The ${name} skipped ${n === 1 ? "the next one" : count(n, frame)}, so this one stayed in use for ${held} ms.`, cause: `${name} skipped ${n}`, slow: -1, blamed: -1 };
  }
  const top = legs.reduce((m, ms, i) => (ms > (legs[m] || 0) ? i : m), 0);
  if (held > (legs[top] || 0)) return { why: `${verdict} The longest part is not a node: the wheels used it for ${held} ms until the next ${frame} came.`, cause: "long wait", slow: -1, blamed: -1 };
  return { why: `${verdict} The longest part is the ${short(line.stations[top]!.node)}, ${legs[top]!} ms.`, cause: `${short(line.stations[top]!.node)} slow`, slow: -1, blamed: -1 };
}

const count = (n: number, frame: string): string => `${n} ${frame}${n === 1 ? "" : "s"}`;
