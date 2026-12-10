// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The display contract. A display owns a piece of a three.js scene (and usually a topic
// subscription) and keeps it up to date; the context it is attached to says where it goes, how to
// place it through TF, and how to ask for a render. A display is usable without a Viewer: anything
// that implements DisplayContext (see DisplayHost) can host it.

import type { Intersection, Object3D, Ray, Vector2, Vector3 } from "three";
import type { Node } from "../ros/index.js";
import type { ViewInput } from "./input.js";
import type { ContextMenuRequest } from "./menu.js";
import type { BoxQuery, DisplayBoxPick, DisplayPick, PickDetails, PickHit } from "./pick.js";
import type { DisplayStats } from "./stats.js";
import type { TfBuffer } from "./tf/index.js";

/** What a display sees of its host. */
export interface DisplayContext {
  /** Where a display adds its objects; the host owns it. */
  readonly parent: Object3D;
  /** The TF buffer displays place their content with. */
  readonly tf: TfBuffer;
  /** The ROS node displays subscribe through; null when the host has no connection. */
  readonly node: Node | null;
  /** The frame the scene is drawn in. Displays place their content in it through `tf`. */
  readonly fixedFrame: string;
  /** Marks the scene dirty: the host renders once on its next frame. Cheap to call repeatedly. */
  requestRender(): void;
  /** Reports an error from a handler or an update; the host decides what to do with it. */
  reportError(error: unknown, display?: Display): void;
}

/** The camera that draws, in the fixed frame. The vectors are updated in place before each frame. */
export interface CameraInfo {
  /** The camera's position, metres. */
  readonly position: Vector3;
  /** The direction it looks in, a unit vector. */
  readonly direction: Vector3;
  /** Its up axis, a unit vector. */
  readonly up: Vector3;
  /** Its right axis, a unit vector. */
  readonly right: Vector3;
  /** Whether the projection is orthographic (the top-down view). */
  orthographic: boolean;
}

/** What the host tells a display when it is about to render. */
export interface FrameInfo {
  /** The frame callback's timestamp in milliseconds. */
  nowMs: number;
  /** `TfBuffer.version`: compare with the value seen last to know whether transforms changed. */
  tfVersion: number;
  /** The frame the scene is drawn in. */
  fixedFrame: string;
  /** The camera, when the host has one (a `Viewer` does; a bare `DisplayHost` reports none). */
  camera?: CameraInfo | null;
  /** False while an interaction tool is selected (`ViewerApi.setTool`): displays that react to the pointer show only what stays visible then. Default true. */
  interactive?: boolean;
}

/** What a display that takes pointer input (`Display.input`) can ask of the viewer while it handles an event. */
export interface DisplayInputContext {
  /** The id the host gave the display. */
  readonly displayId: number;
  /** The camera, in the fixed frame. */
  readonly camera: CameraInfo;
  /** What is under a pixel of the canvas, across all displays (`Viewer.pick`). */
  pick(x: number, y: number): PickHit | null;
  /** The ray from the camera through a pixel of the canvas (CSS pixels), in the fixed frame. */
  ray(x: number, y: number, out: Ray): Ray | null;
  /** The pixel (CSS pixels from the canvas's top left) a point of the fixed frame projects to; null behind the camera. */
  toScreen(point: Vector3, out: Vector2): Vector2 | null;
  /** Asks the page to show a context menu; returns its `menuId`. The choice arrives through `Display.menuSelect`. */
  showMenu(request: Omit<ContextMenuRequest, "menuId" | "displayId">): number;
  /** Sets the pointer's cursor over the canvas (a CSS cursor; empty for the default). */
  setCursor(cursor: string): void;
}

/**
 * The lifecycle of a display: `attach` once, `update` before every rendered frame, `setTopic`,
 * `setFrame` and `setOptions` at any time while attached, `dispose` once. A display that is disposed
 * has removed its objects from the scene and released its GPU resources and subscriptions.
 */
export interface Display {
  /** The registered type name. */
  readonly type: string;
  /** The topic the display is subscribed to, null when it has none. */
  readonly topic: string | null;
  /** The frame its content is expressed in; null when it is placed in the fixed frame already. The host re-renders when TF changes under a display that has one. */
  readonly frame: string | null;
  /** True for a display whose content depends on the TF buffer as a whole (not on one frame): the host re-renders on every TF change. */
  readonly followsTf?: boolean;
  /** Attaches the display to its host; called once. */
  attach(context: DisplayContext): void;
  /** Applies what changed since the last frame: placement through TF, pending data. Called with the display's host's frame info. */
  update(frame: FrameInfo): void;
  /** Counts of the messages handled, when the display subscribes to topics. */
  stats?(): DisplayStats;
  /** Counts of a second stream the display handles (the updates of a map). */
  updateStats?(): DisplayStats;
  /** Subscribes to another topic, or to none for null. */
  setTopic?(topic: string | null): void;
  /** Overrides the frame of the content (null to follow the data's own frame, or the fixed frame). */
  setFrame?(frame: string | null): void;
  /** Applies new options while the display runs. */
  setOptions?(options: Record<string, unknown>): void;
  /** The object the display adds to the scene; the picker attributes the hits below it to this display. Null or absent for a display without one. */
  readonly pickRoot?: Object3D | null;
  /** Describes an intersection of the raycaster with an object below `pickRoot`; null where there is nothing to say. */
  describePick?(hit: Intersection): PickDetails | null;
  /** Tests the display's own data (points the raycaster cannot read) against a ray in the fixed frame; `threshold` is the distance in metres within which a point counts as hit. Returns the nearest hit along the ray. */
  pickRay?(ray: Ray, threshold: number): DisplayPick | null;
  /** Tests the display's own data against a screen-space box. */
  pickBox?(query: BoxQuery): DisplayBoxPick | null;
  /**
   * Takes a pointer, wheel or key event before the camera controls, while no interaction tool is selected. A display that returns true
   * for a `pointerdown` holds the pointer: it receives every pointer and wheel event until all buttons are released, and the camera
   * controls see none of them. Moves without a button (hover) go to every such display and are never consumed.
   */
  input?(event: ViewInput, context: DisplayInputContext): boolean;
  /** The choice in a context menu the display asked for with `DisplayInputContext.showMenu`: the entry's id, or null when it was dismissed. */
  menuSelect?(menuId: number, entryId: number | null): void;
  /** Removes the display's objects from the scene and releases its GPU resources and subscriptions. */
  dispose(): void;
}

/** What a caller keeps of a display it added to a host or a viewer. The same in main-thread and Worker mode. */
export interface DisplayHandle {
  /** The id the host gave the display. */
  readonly id: number;
  /** The registered type name. */
  readonly type: string;
  /** Subscribes the display to another topic, or to none for null. */
  setTopic(topic: string | null): void;
  /** Overrides the frame of the display's content; null follows the data. */
  setFrame(frame: string | null): void;
  /** Options that hold large typed arrays can name their buffers in `transfer`: in Worker mode they are moved, not copied (and are empty on the calling side afterwards). */
  setOptions(options: Record<string, unknown>, transfer?: Transferable[]): void;
  /** Removes the display and releases what it holds. */
  remove(): void;
}
