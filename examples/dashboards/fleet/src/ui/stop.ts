// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { attr, h, text } from "../dom";
import type { App } from "../app";

const HOLD_MS = 700;

/**
 * The fleet stop: held for 0.7 s by pointer, space or enter, so a brush against it does nothing and a decision is still fast.
 * Releasing the fleet takes the same hold, because that is what starts eight machines moving.
 */
export function stopButton(app: App): { element: HTMLElement; paint(): void } {
  const label = h("b");
  const hint = h("span");
  const button = h("button.stop", { type: "button" }, h("i", { "aria-hidden": "true" }), label, hint);
  let timer = 0;
  let busy = false;
  const cancel = (): void => {
    clearTimeout(timer);
    timer = 0;
    button.classList.remove("holding");
  };
  const begin = (e: Event): void => {
    e.preventDefault();
    if (timer || busy || button.disabled) return;
    button.classList.add("holding");
    timer = window.setTimeout(() => {
      cancel();
      busy = true;
      const on = !app.fleet.stopped;
      void app.stopFleet(on).finally(() => (busy = false));
    }, HOLD_MS);
  };
  button.style.setProperty("--hold", `${HOLD_MS}ms`);
  button.addEventListener("pointerdown", begin);
  for (const type of ["pointerup", "pointerleave", "pointercancel", "blur", "keyup"]) button.addEventListener(type, cancel);
  button.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (!e.repeat) begin(e);
  });
  button.addEventListener("contextmenu", (e) => e.preventDefault());
  return {
    element: button,
    paint() {
      const on = app.fleet.stopped;
      button.disabled = app.link.state !== "open" || app.fleet.robots.size === 0;
      button.classList.toggle("release", on);
      text(label, on ? "Release the fleet" : "Stop the fleet");
      text(hint, busy ? "Sending" : "Press and hold");
      attr(button, "title", "A software stop sent to every robot. It does not replace the emergency stops on the floor.");
    },
  };
}
