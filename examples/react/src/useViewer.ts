// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState, type RefObject } from "react";
import { createViewer, type CreatedViewer, type CreateViewerOptions } from "zenoh-ros-web/viz";

/**
 * A viewer on the canvas the ref points to. It is created when the canvas mounts and disposed when
 * the component unmounts; `viewer` is null until it is ready.
 */
export function useViewer(canvas: RefObject<HTMLCanvasElement | null>, options: Omit<CreateViewerOptions, "canvas">): CreatedViewer | null {
  const [viewer, setViewer] = useState<CreatedViewer | null>(null);
  const initial = useRef(options);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let disposed = false;
    let created: CreatedViewer | null = null;
    createViewer({ ...initial.current, canvas: el, worker: () => new Worker(new URL("./viewer-worker.ts", import.meta.url), { type: "module" }) })
      .then((v) => {
        if (disposed) v.dispose();
        else {
          created = v;
          setViewer(v);
        }
      })
      .catch((e: unknown) => console.error(e));
    return () => {
      disposed = true;
      created?.dispose();
      setViewer(null);
    };
  }, [canvas]);
  return viewer;
}
