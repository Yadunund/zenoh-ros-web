// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { createRoot } from "react-dom/client";
import { App } from "./App.js";

const params = new URLSearchParams(location.search);
createRoot(document.getElementById("root") as HTMLElement).render(<App url={params.get("router") ?? "ws://127.0.0.1:7492"} />);
