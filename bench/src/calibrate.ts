// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { BrowserSession } from "./browser.js";
import { Screencast } from "./browser.js";
import type { Published } from "./frames.js";
import { sleep } from "./proc.js";
import type { CalibrationResult } from "./record.js";
import { analyzeFrames, calibrationResult } from "./screen.js";

interface Draw {
  counter: number;
  tMs: number;
}

/** Runs the calibration page through the screencast path and returns the method's own offset. */
export async function calibrate(session: BrowserSession, pagesOrigin: string, seconds = 15): Promise<CalibrationResult> {
  const page = await session.context.newPage();
  try {
    await page.goto(`${pagesOrigin}/calibration.html?seconds=${seconds}`);
    const cast = new Screencast();
    await cast.start(page);
    await page.waitForFunction(() => (window as unknown as { __calibration?: { done: boolean } }).__calibration?.done === true, undefined, {
      timeout: (seconds + 20) * 1000,
    });
    await sleep(500);
    const frames = await cast.stop();
    const draws = await page.evaluate(() => (window as unknown as { __calibration: { draws: Draw[] } }).__calibration.draws);
    const published: Published[] = draws.map((d, i) => ({ counter: d.counter, seq: i, tMs: d.tMs }));
    const analysis = analyzeFrames(frames, published, 2000);
    const median = [...analysis.receiveDelaysMs].sort((a, b) => a - b)[Math.floor(analysis.receiveDelaysMs.length / 2)] ?? 0;
    if (Math.abs(median) > 1000) {
      throw new Error(
        `screencast timestamps are not on the epoch clock (receive delay median ${median.toFixed(0)} ms); the method needs a clock conversion`,
      );
    }
    return calibrationResult(analysis);
  } finally {
    await page.close();
  }
}
