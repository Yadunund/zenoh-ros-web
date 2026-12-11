// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Chromium under Playwright: GPU launch flags, the WebGL renderer string, JS heap, and the
// DevTools screencast that every paint measurement goes through.

import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import jpeg from "jpeg-js";
import { readdirSync } from "node:fs";
import { readProc } from "./proc.js";
import { decodeFrameCounter } from "./frames.js";

export const VIEWPORT = { width: 1280, height: 720 };
export const SCREENCAST = { maxWidth: 640, maxHeight: 360, quality: 90 };

/**
 * Headless Chromium on the NVIDIA GPU through ANGLE's EGL backend. Without these flags headless
 * Chromium renders WebGL in software.
 */
export const GPU_ARGS = [
  "--use-angle=gl-egl",
  "--use-gl=angle",
  "--ignore-gpu-blocklist",
  "--enable-gpu",
  "--enable-gpu-rasterization",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
];

export const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software/i;

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  pid: number;
  version: string;
  renderer: string;
  software: boolean;
  close(): Promise<void>;
}

async function rendererOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") ?? c.getContext("webgl");
    if (!gl) return "no WebGL";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "unknown (no debug renderer info)";
  });
}

/** The browser process is the one without --type that carries this run's marker argument. */
function findBrowserPid(marker: string): number {
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const info = readProc(Number(name));
    if (info && info.cmdline.includes(`--bench-marker=${marker}`) && !info.cmdline.includes("--type=")) return info.pid;
  }
  throw new Error("could not find the Chromium browser process");
}

/** Launches Chromium; `headless: false` opens a window on the current display. */
export async function launchBrowser(extraArgs: string[] = [], options: { headless?: boolean } = {}): Promise<BrowserSession> {
  const marker = `bench-${process.pid}-${Date.now()}`;
  const browser = await chromium.launch({
    channel: "chromium",
    headless: options.headless ?? true,
    // The harness handles signals itself so its cleanup stops every process by PID.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: [...GPU_ARGS, `--bench-marker=${marker}`, ...extraArgs],
  });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const probe = await context.newPage();
  const renderer = await rendererOf(probe);
  await probe.close();
  const pid = findBrowserPid(marker);
  return {
    browser,
    context,
    pid,
    version: browser.version(),
    renderer,
    software: SOFTWARE_RENDERER.test(renderer),
    close: () => browser.close(),
  };
}

export interface RawFrame {
  /** metadata.timestamp in milliseconds. */
  tsMs: number;
  /** Harness wall clock when the frame event arrived, in milliseconds. */
  recvMs: number;
  data: string;
}

export class Screencast {
  readonly frames: RawFrame[] = [];
  private cdp: CDPSession | null = null;

  async start(page: Page): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    this.cdp = cdp;
    cdp.on("Page.screencastFrame", (ev) => {
      const recvMs = Date.now();
      this.frames.push({ tsMs: (ev.metadata.timestamp ?? Number.NaN) * 1000, recvMs, data: ev.data });
      void cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => undefined);
    });
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: SCREENCAST.quality,
      maxWidth: SCREENCAST.maxWidth,
      maxHeight: SCREENCAST.maxHeight,
      everyNthFrame: 1,
    });
  }

  async stop(): Promise<RawFrame[]> {
    if (this.cdp) {
      await this.cdp.send("Page.stopScreencast").catch(() => undefined);
      await this.cdp.detach().catch(() => undefined);
    }
    return this.frames;
  }
}

/** Decodes the counter shown in a JPEG frame; null when the centre is not a counter colour. */
export function frameCounter(dataBase64: string): number | null {
  const img = jpeg.decode(Buffer.from(dataBase64, "base64"), { useTArray: true, formatAsRGBA: true });
  return decodeFrameCounter(img.data, img.width, img.height);
}

/** JS heap in bytes from CDP Performance.getMetrics. */
export class HeapProbe {
  private cdp: CDPSession | null = null;

  async attach(page: Page): Promise<void> {
    this.cdp = await page.context().newCDPSession(page);
    await this.cdp.send("Performance.enable");
  }

  async heapBytes(): Promise<number | null> {
    if (!this.cdp) return null;
    const { metrics } = await this.cdp.send("Performance.getMetrics");
    return metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? null;
  }
}
