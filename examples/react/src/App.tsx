// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A viewer, a list of displays that are shown and hidden by checkbox, and the three interaction tools.

import { useEffect, useRef, useState } from "react";
import type { DisplayHandle, ToolType } from "zenoh-ros-web/viz";
import { useViewer } from "./useViewer.js";

interface DisplaySpec {
  label: string;
  type: string;
  options: Record<string, unknown>;
}

const DISPLAYS: DisplaySpec[] = [
  { label: "Grid", type: "grid", options: { cells: 20, cellSize: 1 } },
  { label: "TF", type: "tf", options: {} },
  { label: "Map", type: "map", options: { topic: "/map" } },
  { label: "Laser scan", type: "laser-scan", options: { topic: "/scan" } },
  { label: "Path", type: "path", options: { topic: "/plan" } },
];

const TOOLS: { tool: ToolType; label: string }[] = [
  { tool: "pose-estimate", label: "2D Pose Estimate" },
  { tool: "goal-pose", label: "2D Goal Pose" },
  { tool: "publish-point", label: "Publish Point" },
];

export function App({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useViewer(canvas, { url, fixedFrame: "map", view: { mode: "topdown", scale: 40 } });
  const [shown, setShown] = useState<Record<string, boolean>>({ Grid: true, TF: true });
  const [tool, setTool] = useState<ToolType | null>(null);
  const handles = useRef(new Map<string, DisplayHandle>());
  const owner = useRef<unknown>(null);

  // The displays follow the checkboxes; the handles are the viewer's, the same in either thread mode.
  useEffect(() => {
    if (!viewer) return;
    const live = handles.current;
    if (owner.current !== viewer) {
      owner.current = viewer;
      live.clear();
    }
    for (const spec of DISPLAYS) {
      const on = shown[spec.label] === true;
      const handle = live.get(spec.label);
      if (on && !handle) live.set(spec.label, viewer.addDisplay(spec.type, spec.options));
      if (!on && handle) {
        handle.remove();
        live.delete(spec.label);
      }
    }
  }, [viewer, shown]);

  useEffect(() => {
    viewer?.setTool(tool ? { type: tool } : null);
  }, [viewer, tool]);

  return (
    <div className="layout">
      <canvas ref={canvas} />
      <aside>
        <h3>Displays</h3>
        {DISPLAYS.map((d) => (
          <label key={d.label}>
            <input type="checkbox" checked={shown[d.label] === true} onChange={(e) => setShown({ ...shown, [d.label]: e.target.checked })} /> {d.label}
          </label>
        ))}
        <h3>Tool</h3>
        <button type="button" aria-pressed={tool === null} onClick={() => setTool(null)}>
          Camera
        </button>
        {TOOLS.map((t) => (
          <button key={t.tool} type="button" aria-pressed={tool === t.tool} onClick={() => setTool(t.tool)}>
            {t.label}
          </button>
        ))}
      </aside>
    </div>
  );
}
