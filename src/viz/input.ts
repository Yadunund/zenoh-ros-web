// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** A pointer, wheel or key event on the canvas, in canvas CSS pixels. Plain data, so it crosses to a Worker as is. */
export type ViewInput =
  | {
      /** A pointer press, move or release, or a double click. A move with `buttons` 0 is a hover, at most one per animation frame. */
      type: "pointerdown" | "pointermove" | "pointerup" | "dblclick";
      /** Horizontal position in CSS pixels from the left edge of the canvas. */
      x: number;
      /** Vertical position in CSS pixels from the top edge of the canvas. */
      y: number;
      /** The button that changed: 0 left, 1 middle, 2 right. */
      button: number;
      /** The buttons held, as the `buttons` bit mask of a pointer event. */
      buttons: number;
      /** The shift key is held. */
      shift: boolean;
      /** The control key is held. */
      ctrl: boolean;
      /** The alt (option) key is held. */
      alt?: boolean;
      /** The meta (command) key is held. */
      meta?: boolean;
      /** What made the event, as `PointerEvent.pointerType`; absent for a mouse. */
      pointerType?: "mouse" | "pen" | "touch";
    }
  | {
      /** A wheel turn, or a pinch gesture (see `pinch`). */
      type: "wheel";
      /** Horizontal position in CSS pixels from the left edge of the canvas. */
      x: number;
      /** Vertical position in CSS pixels from the top edge of the canvas. */
      y: number;
      /** The vertical wheel delta of the event, in the unit of `deltaMode` (pixels when absent). */
      deltaY: number;
      /** The horizontal wheel delta of the event, in the unit of `deltaMode`; 0 when absent. */
      deltaX?: number;
      /** The unit of the deltas, as `WheelEvent.deltaMode`: 0 pixels (default), 1 lines, 2 pages. */
      deltaMode?: number;
      /** The event is a pinch gesture on a trackpad: a browser reports it as a wheel event with the control key down while no control key is held. */
      pinch?: boolean;
      /** The shift key is held. */
      shift: boolean;
      /** The control key is held. */
      ctrl: boolean;
      /** The alt (option) key is held. */
      alt?: boolean;
      /** The meta (command) key is held. */
      meta?: boolean;
    }
  | {
      /** A key press or release while the canvas has focus. */
      type: "keydown" | "keyup";
      /** The physical key, as `KeyboardEvent.code` (`KeyW`). */
      code: string;
      /** The shift key is held. */
      shift: boolean;
      /** The control key is held. */
      ctrl: boolean;
      /** The alt (option) key is held. */
      alt: boolean;
      /** The meta (command) key is held. */
      meta: boolean;
    }
  | {
      /** The canvas lost focus: every key counts as released. */
      type: "blur";
    };

/** The listeners that `bindCanvas` registered. */
export interface CanvasBinding {
  /** Removes the listeners. */
  detach(): void;
}

/** Keys that the canvas consumes (the fly keys of the Rerun-style controls); their default action is suppressed. */
const HANDLED_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE"]);

/**
 * Listens for pointer, double-click, wheel and key events on an element and hands them to `sink`, and for size
 * changes of the element and hands those to `onResize` (CSS pixels and the device pixel ratio).
 * The element gets a `tabindex` when it has none, so that it can take keyboard focus, and takes focus on a press. Its
 * `touch-action` becomes `none` when unset, so that a touch drives the viewer instead of scrolling the page.
 * The context menu is suppressed, since the right button is a camera control. Moves without a button (hover) are
 * forwarded at most once per animation frame.
 */
export function bindCanvas(element: HTMLElement, sink: (event: ViewInput) => void, onResize: (width: number, height: number, pixelRatio: number) => void): CanvasBinding {
  if (!element.hasAttribute("tabindex")) element.tabIndex = 0;
  if (element.style && !element.style.touchAction) element.style.touchAction = "none";
  const local = (e: MouseEvent): { x: number; y: number } => {
    const r = element.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pointer = (type: "pointerdown" | "pointermove" | "pointerup" | "dblclick", e: MouseEvent): ViewInput => {
    const p = local(e);
    const kind = (e as PointerEvent).pointerType;
    const pointerType: { pointerType?: "touch" | "pen" } = kind === "touch" || kind === "pen" ? { pointerType: kind } : {};
    return { type, x: p.x, y: p.y, button: e.button, buttons: e.buttons, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, ...pointerType };
  };
  let hover: PointerEvent | null = null;
  let hoverFrame = 0;
  const flushHover = (): void => {
    hoverFrame = 0;
    const e = hover;
    hover = null;
    if (e) sink(pointer("pointermove", e));
  };
  const down = (e: PointerEvent): void => {
    element.setPointerCapture(e.pointerId);
    element.focus({ preventScroll: true });
    sink(pointer("pointerdown", e));
  };
  const move = (e: PointerEvent): void => {
    if (e.buttons === 0) {
      if (e.pointerType === "touch") return;
      hover = e;
      if (hoverFrame === 0) hoverFrame = requestAnimationFrame(flushHover);
      return;
    }
    hover = null;
    sink(pointer("pointermove", e));
  };
  const up = (e: PointerEvent): void => sink(pointer("pointerup", e));
  const dbl = (e: MouseEvent): void => sink(pointer("dblclick", e));
  // A pinch gesture arrives as a wheel event with ctrlKey set although no control key is down.
  let controlHeld = false;
  const track = (e: KeyboardEvent): void => {
    if (e.key === "Control") controlHeld = e.type === "keydown";
  };
  const release = (): void => {
    controlHeld = false;
  };
  const wheel = (e: WheelEvent): void => {
    e.preventDefault();
    const p = local(e);
    sink({ type: "wheel", x: p.x, y: p.y, deltaY: e.deltaY, deltaX: e.deltaX, deltaMode: e.deltaMode, pinch: e.ctrlKey && !controlHeld, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey });
  };
  const key = (e: KeyboardEvent): void => {
    if (HANDLED_KEYS.has(e.code) && !e.ctrlKey && !e.metaKey) e.preventDefault();
    sink({ type: e.type === "keydown" ? "keydown" : "keyup", code: e.code, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey });
  };
  const blur = (): void => sink({ type: "blur" });
  const menu = (e: Event): void => e.preventDefault();
  element.addEventListener("pointerdown", down);
  element.addEventListener("pointermove", move);
  element.addEventListener("pointerup", up);
  element.addEventListener("pointercancel", up);
  element.addEventListener("dblclick", dbl);
  element.addEventListener("wheel", wheel, { passive: false });
  element.addEventListener("keydown", key);
  element.addEventListener("keyup", key);
  element.addEventListener("blur", blur);
  element.addEventListener("contextmenu", menu);
  window.addEventListener("keydown", track);
  window.addEventListener("keyup", track);
  window.addEventListener("blur", release);
  const size = (): void => onResize(element.clientWidth, element.clientHeight, window.devicePixelRatio || 1);
  const observer = new ResizeObserver(size);
  observer.observe(element);
  // Changes of the device pixel ratio (zoom, moving between displays) do not resize the element.
  const media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  media.addEventListener("change", size, { once: true });
  return {
    detach() {
      if (hoverFrame !== 0) cancelAnimationFrame(hoverFrame);
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", up);
      element.removeEventListener("dblclick", dbl);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("keydown", key);
      element.removeEventListener("keyup", key);
      element.removeEventListener("blur", blur);
      element.removeEventListener("contextmenu", menu);
      window.removeEventListener("keydown", track);
      window.removeEventListener("keyup", track);
      window.removeEventListener("blur", release);
      observer.disconnect();
      media.removeEventListener("change", size);
    },
  };
}
