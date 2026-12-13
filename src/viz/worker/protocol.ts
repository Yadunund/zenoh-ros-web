// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Messages between the main thread and the Worker that runs a viewer. Everything is plain data;
// the canvas and any buffers named as transferable move to the Worker without a copy.

import type { FollowTarget, ViewOptions, ViewState } from "../controls.js";
import type { ViewInput } from "../input.js";
import type { ContextMenuRequest } from "../menu.js";
import type { ToolEvent, ToolOptions } from "../tools.js";

export interface InitMessage {
  type: "init";
  canvas: OffscreenCanvas;
  width: number;
  height: number;
  pixelRatio: number;
  /** Router WebSocket endpoint the Worker connects to; null for a viewer with no ROS connection. */
  url: string | null;
  nodeName: string;
  /** ROS domain id of the Worker's session. */
  domainId: number;
  fixedFrame: string;
  view: ViewOptions;
  background: number | null;
  antialias: boolean;
  tfCacheS: number | null;
}

/** A message from the main thread to the Worker. */
export type ToWorker =
  | InitMessage
  | {
      /** The canvas changed size. */
      type: "resize";
      /** Width in CSS pixels. */
      width: number;
      /** Height in CSS pixels. */
      height: number;
      /** Device pixel ratio. */
      pixelRatio: number;
    }
  | {
      /** A pointer, double-click, wheel or key event on the canvas. */
      type: "input";
      /** The event, in canvas CSS pixels. */
      event: ViewInput;
    }
  | {
      /** Create a display. */
      type: "addDisplay";
      /** The id the main thread gave the display. */
      id: number;
      /** The registered display type name. */
      displayType: string;
      /** The display's options. */
      options: Record<string, unknown>;
    }
  | {
      /** An operation on a display. */
      type: "display";
      /** The id of the display. */
      id: number;
      /** The operation. */
      op: "setTopic" | "setFrame" | "setOptions" | "remove";
      /** The operation's argument. */
      arg: unknown;
    }
  | {
      /** Change the fixed frame. */
      type: "setFixedFrame";
      /** The new fixed frame. */
      frame: string;
    }
  | {
      /** Change the camera view. */
      type: "setView";
      /** The view fields to change. */
      view: ViewOptions;
    }
  | {
      /** Select the interaction tool, or none. */
      type: "setTool";
      /** The tool, or null for none. */
      tool: ToolOptions | null;
    }
  | {
      /** The choice in a context menu the Worker asked for. */
      type: "menuSelect";
      /** The menu's number. */
      menuId: number;
      /** The chosen entry's id; null when the menu was dismissed. */
      entryId: number | null;
    }
  | {
      /** Mark the scene dirty. */
      type: "requestRender";
    }
  | {
      /** A request that the Worker answers with a `response`. */
      type: "request";
      /** The request number the response repeats. */
      req: number;
      /** What is asked: a transform lookup, the statistics, or a frame drawn now. */
      op: "lookup" | "stats" | "render";
      /** The arguments of the operation. */
      args: unknown[];
    }
  | {
      /** Stop the viewer and release everything. */
      type: "dispose";
    };

/** A message from the Worker to the main thread. */
export type FromWorker =
  | {
      /** The viewer is created and accepts messages. */
      type: "ready";
    }
  | {
      /** An error raised in the Worker. */
      type: "error";
      /** The error's name. */
      name: string;
      /** The error's message. */
      message: string;
      /** The id of the display it came from; null when none. */
      displayId: number | null;
    }
  | {
      /** The camera view changed. */
      type: "view";
      /** The current view. */
      view: ViewState;
    }
  | {
      /** The user's input dropped the followed frame. */
      type: "follow";
      /** What is followed after the drop: null. */
      follow: FollowTarget | null;
    }
  | {
      /** An interaction tool published. */
      type: "tool";
      /** What it published. */
      event: ToolEvent;
    }
  | {
      /** A display asks for a context menu. */
      type: "menu";
      /** The menu. */
      request: ContextMenuRequest;
    }
  | {
      /** The cursor a display wants over the canvas changed. */
      type: "cursor";
      /** A CSS cursor; empty for the default. */
      cursor: string;
    }
  | {
      /** The answer to a request that succeeded. */
      type: "response";
      /** The number of the request. */
      req: number;
      /** True. */
      ok: true;
      /** The result of the operation. */
      value: unknown;
    }
  | {
      /** The answer to a request that failed. */
      type: "response";
      /** The number of the request. */
      req: number;
      /** False. */
      ok: false;
      /** The failure. */
      error: {
        /** The error's name. */
        name: string;
        /** The error's message. */
        message: string;
      };
    }
  | {
      /** The viewer is disposed. */
      type: "disposed";
    };
