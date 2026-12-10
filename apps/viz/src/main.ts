// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Entry: reads the query parameters, loads the configuration and starts the app.
//   config   name or URL of the configuration (default `nav2`)
//   router   WebSocket endpoint of the router, overriding the configuration's
//   mode     `worker` (default), `main` or `auto`
//   theme    `light` or `dark`, overriding the system setting

import "@fontsource-variable/inter";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { startApp, type AppProbe, type ViewerMode } from "./app.js";
import { loadConfig } from "./config.js";

const params = new URLSearchParams(location.search);
const root = document.getElementById("root") as HTMLElement;

function theme(): "light" | "dark" {
  const wanted = params.get("theme");
  const dark = wanted === "dark" || (wanted !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset["theme"] = dark ? "dark" : "light";
  return dark ? "dark" : "light";
}

async function main(): Promise<void> {
  const chosen = theme();
  const base = new URL(".", location.href).href;
  const config = await loadConfig(params.get("config") ?? "nav2", base);
  document.title = config.title;
  const mode = params.get("mode");
  startApp({
    config,
    routerUrl: params.get("router") ?? config.router,
    theme: chosen,
    base,
    root,
    ...(mode === "main" || mode === "worker" || mode === "auto" ? { mode: mode as ViewerMode } : {}),
  });
}

main().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  root.textContent = message;
  window.__vizApp = { ready: false, error: message } as unknown as AppProbe;
});
