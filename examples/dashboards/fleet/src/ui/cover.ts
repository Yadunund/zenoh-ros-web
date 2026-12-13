// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The whole-page states before there is a fleet to show.

import { h, text } from "../dom";
import type { Link } from "../link";

export function cover(root: HTMLElement): { paint(link: Link, robots: number): void } {
  const title = h("h1");
  const body = h("p");
  const code = h("code");
  root.append(h("div", {}, h("div.bot", { "aria-hidden": "true" }), title, body, code));
  return {
    paint(link, robots) {
      const show = robots === 0;
      root.hidden = !show;
      if (!show) return;
      const waited = (performance.now() - link.at) / 1000;
      if (link.state === "open") {
        text(title, waited < 3 ? "Connected" : "Connected, no robots yet");
        text(body, waited < 3 ? "Waiting for the fleet to report." : "The router answers, but nobody publishes /diagnostics. Is the simulator running?");
        text(code, waited < 3 ? "" : "./run.sh fleet");
      } else if (link.attempt === 0) {
        text(title, "Connecting");
        text(body, `Joining ROS 2 at ${link.url}`);
        text(code, "");
      } else {
        text(title, "No answer from the router");
        text(body, `Nothing answers at ${link.url}. Trying again, attempt ${link.attempt + 1}. Start the router and the simulator with`);
        text(code, "./run.sh fleet");
      }
    },
  };
}
