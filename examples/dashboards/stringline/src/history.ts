// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The last five minutes, one value a second, and the stretches that were over budget. No DOM, so it also runs in Node.

const SECONDS = 300;
/** Over-budget seconds closer together than this are one incident. */
const JOIN_S = 3;
const INCIDENTS = 30;

export interface Incident {
  from: number;
  to: number;
  worst: number;
  cause: string;
}

/** One second: the oldest the data at the wheels got, or null when the page could not know. */
export interface Second {
  at: number;
  age: number | null;
}

export class History {
  readonly seconds: Second[] = [];
  readonly incidents: Incident[] = [];

  constructor(private readonly budgetMs: number) {}

  clear(): void {
    this.seconds.length = this.incidents.length = 0;
  }

  add(at: number, age: number | null, cause: string): void {
    this.seconds.push({ at, age });
    if (this.seconds.length > SECONDS) this.seconds.shift();
    if (age === null || age <= this.budgetMs) return;
    const last = this.incidents[0];
    if (last && at - last.to <= JOIN_S * 1000) {
      last.to = at;
      // A node that was missing stays the cause: the age is at its worst just as the node returns.
      if (age > last.worst) {
        last.worst = age;
        if (!last.cause.endsWith("gone")) last.cause = cause;
      }
    } else {
      this.incidents.unshift({ from: at, to: at, worst: age, cause });
      this.incidents.length = Math.min(this.incidents.length, INCIDENTS);
    }
  }
}

export const HISTORY_SECONDS = SECONDS;
