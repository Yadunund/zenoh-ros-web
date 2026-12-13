// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Typical } from "./analysis";
import type { Cycle } from "./store";

/** What every chart draws: one cycle, one moment in it, and what is typical. */
export interface View {
  cycle: Cycle;
  /** Seconds from the start of the cycle. */
  t: number;
  sample: Float32Array;
  typical: Typical;
  live: boolean;
  /** The newest finished cycle before this one. */
  previous: Cycle | null;
}
