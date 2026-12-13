// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Color, Group, Matrix4, OrthographicCamera, PerspectiveCamera, Plane, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Camera, type Ray } from "three";
import { createNode, type Node } from "../ros/index.js";
import { Session } from "../zenoh/index.js";
import { createTransform, LATEST, TfBuffer, TfListener, type TfListenerStats, type Transform } from "./tf/index.js";
import { ViewControls, type FollowTarget, type ViewOptions, type ViewState } from "./controls.js";
import { createDefaultRegistry } from "./builtin/index.js";
import type { CameraInfo, Display, DisplayHandle, DisplayInputContext } from "./display.js";
import { DisplayHost } from "./host.js";
import type { ViewInput } from "./input.js";
import type { ContextMenuHandler, ContextMenuRequest } from "./menu.js";
import type { BoxPickResult, PickHit } from "./pick.js";
import type { DisplayRegistry } from "./registry.js";
import type { DisplayStats } from "./stats.js";
import { ToolController, type ToolEvent, type ToolOptions } from "./tools.js";

/** The part of `WebGLRenderer` the viewer uses, so any renderer (or a stand-in under test) can be supplied. */
export interface RendererLike {
  /** Draws `scene` seen from `camera`. */
  render(scene: Scene, camera: Camera): void;
  /** Sets the size of the drawing buffer in CSS pixels; `updateStyle` also sets the canvas style. */
  setSize(width: number, height: number, updateStyle?: boolean): void;
  /** Sets the device pixel ratio. */
  setPixelRatio(ratio: number): void;
  /** Releases the renderer's resources. */
  dispose(): void;
  /** Releases the GL context, when the renderer owns one. */
  forceContextLoss?(): void;
  /** Counts of the GPU resources the renderer holds, when it keeps them (three's `WebGLRenderer.info`). */
  readonly info?: {
    /** Counts of the resources currently uploaded. */
    memory: {
      /** Geometries. */
      geometries: number;
      /** Textures. */
      textures: number;
    };
    /** The compiled shader programs, or null when the renderer does not list them. */
    programs?: readonly unknown[] | null;
  };
}

/** Calls back once for the next frame. The default is `requestAnimationFrame`. */
export interface FrameScheduler {
  /** Calls `callback` once with the timestamp of the next frame; returns a handle for `cancel`. */
  request(callback: (timestampMs: number) => void): number;
  /** Cancels a request made with `request`. */
  cancel(handle: number): void;
}

/** The scheduler that uses `requestAnimationFrame`, or a 16 ms timer where there is none. */
export function defaultScheduler(): FrameScheduler {
  const g = globalThis as { requestAnimationFrame?: (cb: (t: number) => void) => number; cancelAnimationFrame?: (h: number) => void };
  if (typeof g.requestAnimationFrame === "function" && typeof g.cancelAnimationFrame === "function") {
    return { request: (cb) => g.requestAnimationFrame!(cb), cancel: (h) => g.cancelAnimationFrame!(h) };
  }
  return {
    request: (cb) => setTimeout(() => cb(performance.now()), 16) as unknown as number,
    cancel: (h) => clearTimeout(h as unknown as ReturnType<typeof setTimeout>),
  };
}

/** Counters of a viewer. */
export interface ViewerStats {
  /** Where the viewer renders. */
  mode: "main" | "worker";
  /** Frames drawn. */
  renders: number;
  /** Calls to `requestRender`, from displays, TF and the camera. */
  renderRequests: number;
  /** The number of displays. */
  displays: number;
  /** Message counts of the displays that subscribe to topics, with each display's id, type and topic. */
  displayStats: {
    /** The id the host gave the display. */
    id: number;
    /** The registered type name. */
    type: string;
    /** The topic the display is subscribed to. */
    topic: string | null;
    /** Counts of its messages. */
    stats: DisplayStats;
    /** Counts of its second stream (the updates of a map), when it has one. */
    updates?: DisplayStats;
  }[];
  /** Counts of the `/tf` messages received; null without a node. */
  tf: TfListenerStats | null;
  /** Worker mode in Chromium: the JS heap in use inside the Worker, bytes. */
  heapBytes?: number | null;
  /** The GPU resources the renderer holds; null when the renderer does not report them. */
  gpu: {
    /** Geometries currently uploaded. */
    geometries: number;
    /** Textures currently uploaded. */
    textures: number;
    /** Compiled shader programs. */
    programs: number;
  } | null;
  /** How many times the canvas lost its GL context. */
  contextLosses: number;
  /** CPU time of drawn frames (display updates and the render call) and, where the GPU timer extension exists, GPU time. */
  frame?: {
    /** Frames drawn. */
    frames: number;
    /** Total milliseconds spent in display updates. */
    updateMs: number;
    /** Total milliseconds spent in the render call. */
    renderMs: number;
    /** Longest single frame, updates and render, in milliseconds. */
    maxMs: number;
    /** Total GPU milliseconds over the frames the GPU timer measured. */
    gpuMs: number;
    /** Frames the GPU timer measured. */
    gpuFrames: number;
    /** Whether the GPU timer extension exists. */
    gpuTimer: boolean;
  };
}

/** What both viewer modes offer. The code that drives a viewer does not depend on where it renders. */
export interface ViewerApi {
  /** Where the viewer renders. */
  readonly mode: "main" | "worker";
  /** The frame the scene is drawn in. */
  readonly fixedFrame: string;
  /** Creates a display of a registered type. In Worker mode the registry is the one of the worker's entry module. */
  addDisplay(type: string, options?: Record<string, unknown>, transfer?: Transferable[]): DisplayHandle;
  /** Sets the frame the scene is drawn in. */
  setFixedFrame(frame: string): void;
  /** Changes the camera view: the mode, the focal point, the distance and angles, the control scheme (`controls`) and the followed frame (`follow`). */
  setView(view: ViewOptions): void;
  /** The current camera view. */
  getView(): ViewState;
  /** The size of the canvas in CSS pixels, and the device pixel ratio. */
  resize(width: number, height: number, pixelRatio?: number): void;
  /** Marks the scene dirty; one frame is drawn on the next animation frame however often this is called. */
  requestRender(): void;
  /** Draws a frame now and resolves when it has been drawn. */
  renderNow(): Promise<void>;
  /** The transform that maps points of `source` into `target` at `time` seconds (0 for the latest common time). */
  lookupTransform(target: string, source: string, time?: number): Promise<Transform>;
  /** Selects the interaction tool the left mouse button drives (2D Pose Estimate, 2D Goal Pose, Publish Point, select, measure), or none. See `ToolOptions`; results arrive through `onToolEvent`. With none, displays that take the pointer (interactive markers) get it before the camera controls. */
  setTool(tool: ToolOptions | null): void;
  /** Reports the choice in a context menu a display asked for (`ContextMenuRequest.menuId`): the entry's id, or null when it was dismissed. */
  selectMenuEntry(menuId: number, entryId: number | null): void;
  /** Counts of renders and of the displays' messages. */
  getStats(): Promise<ViewerStats>;
  /** Stops rendering, disposes the displays and releases the GPU context, the subscriptions and the connection the viewer opened. */
  dispose(): void;
}

/** Options of `Viewer`. */
export interface ViewerOptions {
  /** The canvas to draw on when no renderer is given. */
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  /** A renderer to draw with; the viewer does not dispose it. */
  renderer?: RendererLike;
  /** A scene to draw: the viewer adds one group to it and removes it on dispose. */
  scene?: Scene;
  /** A camera. The viewer then drives only this one (perspective: orbit view; orthographic: top-down view). */
  camera?: PerspectiveCamera | OrthographicCamera;
  /** Leave the camera to the caller: no controls, no input handling. */
  controls?: boolean;
  /** The ROS node displays subscribe through; default none. */
  node?: Node | null;
  /** The TF buffer; default a new one. */
  tf?: TfBuffer;
  /** Seconds of history of each dynamic transform when the viewer creates the buffer. */
  tfCacheS?: number;
  /** Subscribe `/tf` and `/tf_static` through the node. Default true when there is a node. */
  listenTf?: boolean;
  /** The display types; default `createDefaultRegistry()`. */
  registry?: DisplayRegistry;
  /** The frame the scene is drawn in; default `map`. */
  fixedFrame?: string;
  /** Background colour as 0xRRGGBB, or null for a transparent canvas. Default 0x202020. */
  background?: number | null;
  /** Multisample antialiasing of the canvas; default true. False draws jagged edges but works around graphics drivers that lose objects from single frames. Not used with `renderer`. */
  antialias?: boolean;
  /** The initial camera view. */
  view?: ViewOptions;
  /** Initial canvas width in CSS pixels. */
  width?: number;
  /** Initial canvas height in CSS pixels. */
  height?: number;
  /** Device pixel ratio. */
  pixelRatio?: number;
  /** The frame scheduler; default `defaultScheduler()`. */
  scheduler?: FrameScheduler;
  /** Receives errors raised by displays and handlers. */
  onError?: (error: unknown, display?: Display) => void;
  /** Called after each frame has been drawn. */
  onRender?: () => void;
  /** Called when the user's input drops the followed frame (`ViewOptions.follow`): a pan, a fly key or a double click that refocuses. It receives null. */
  onFollowChange?: (follow: FollowTarget | null) => void;
  /** Called when a tool has published. */
  onToolEvent?: (event: ToolEvent) => void;
  /** Shows a context menu a display asks for (an interactive marker's menu). Without it a request is answered as dismissed. */
  onContextMenu?: ContextMenuHandler;
  /** Called when the cursor a display wants over the canvas changes (a CSS cursor; empty for the default). */
  onCursor?: (cursor: string) => void;
}

/**
 * The viewer on the thread it is created on. It owns a renderer, a camera with controls, the fixed
 * frame and a TF buffer, unless it is given its own scene, camera, renderer or buffer. It draws only
 * when a display, TF or the camera asked for it, at most once per animation frame.
 */
export class Viewer implements ViewerApi {
  /** Always `main`: this viewer renders on the thread it was created on. */
  readonly mode = "main" as const;
  /** The scene the viewer draws. */
  readonly scene: Scene;
  /** The renderer the viewer draws with. */
  readonly renderer: RendererLike;
  /** The TF buffer the displays place their content with. */
  readonly tf: TfBuffer;
  /** The host of the viewer's displays. */
  readonly host: DisplayHost;
  /** The ROS node displays subscribe through; null without a connection. */
  readonly node: Node | null;
  /** The camera controls; null when the caller owns the camera. */
  readonly controls: ViewControls | null;
  private readonly fixedCamera: Camera | null;
  private readonly scheduler: FrameScheduler;
  private readonly ownsRenderer: boolean;
  private readonly ownsScene: boolean;
  private readonly tfListener: TfListener | null;
  private readonly onRender: (() => void) | undefined;
  private readonly disposers: (() => void)[] = [];
  private handle = 0;
  private dirty = false;
  private disposed = false;
  private renders = 0;
  private requests = 0;
  private width = 1;
  private height = 1;
  private readonly tools: ToolController;
  private readonly raycaster = new Raycaster();
  private readonly plane = new Plane(new Vector3(0, 0, 1), 0);
  private readonly ndc = new Vector2();
  private readonly hit = new Vector3();
  private readonly followScratch = createTransform();
  private lastDrawMs = 0;
  private animating = false;
  private contextLosses = 0;
  private readonly frameStats = { frames: 0, updateMs: 0, renderMs: 0, maxMs: 0, gpuMs: 0, gpuFrames: 0, gpuTimer: false };
  private gl: WebGL2RenderingContext | null = null;
  private timerExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private readonly gpuQueries: WebGLQuery[] = [];
  private readonly cameraInfo: CameraInfo = { position: new Vector3(), direction: new Vector3(), up: new Vector3(), right: new Vector3(), orthographic: false };
  private readonly frameExtra: { camera: CameraInfo; interactive: boolean } = { camera: this.cameraInfo, interactive: true };
  private readonly onContextMenu: ContextMenuHandler | undefined;
  private readonly onCursor: ((cursor: string) => void) | undefined;
  private nextMenuId = 1;
  private readonly menus = new Map<number, number>();
  private cursor = "";
  private wantedCursor = "";
  private readonly inputContexts = new Map<number, DisplayInputContext>();

  /** Creates a viewer on the thread it is called on; `createViewer` is the usual way. */
  constructor(opts: ViewerOptions) {
    this.scheduler = opts.scheduler ?? defaultScheduler();
    this.onRender = opts.onRender;
    this.onContextMenu = opts.onContextMenu;
    this.onCursor = opts.onCursor;
    this.scene = opts.scene ?? new Scene();
    this.ownsScene = opts.scene === undefined;
    if (opts.background !== undefined && opts.background !== null && this.ownsScene) this.scene.background = new Color(opts.background);
    else if (opts.background === undefined && this.ownsScene) this.scene.background = new Color(0x202020);
    if (opts.renderer) {
      this.renderer = opts.renderer;
      this.ownsRenderer = false;
    } else {
      if (!opts.canvas) throw new Error("a viewer needs a canvas or a renderer");
      this.renderer = new WebGLRenderer({ canvas: opts.canvas as HTMLCanvasElement, antialias: opts.antialias ?? true, alpha: opts.background === null, powerPreference: "high-performance" });
      this.ownsRenderer = true;
      try {
        const gl = (this.renderer as WebGLRenderer).getContext() as WebGL2RenderingContext;
        const ext = typeof gl?.getExtension === "function" && typeof gl.createQuery === "function" ? (gl.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null) : null;
        if (ext) {
          this.gl = gl;
          this.timerExt = ext;
          this.frameStats.gpuTimer = true;
        }
      } catch {
        // a renderer without a WebGL2 context has no GPU timer
      }
      const canvas = opts.canvas as EventTarget;
      const lost = (): void => {
        this.contextLosses++;
      };
      canvas.addEventListener("webglcontextlost", lost);
      this.disposers.push(() => canvas.removeEventListener("webglcontextlost", lost));
    }
    const width = opts.width ?? 1;
    const height = opts.height ?? 1;
    if (opts.controls === false) {
      this.controls = null;
      this.fixedCamera = opts.camera ?? new PerspectiveCamera(60, width / height, 0.05, 2000);
    } else {
      const given = opts.camera;
      this.controls = new ViewControls({
        perspective: given ? (given instanceof PerspectiveCamera ? given : null) : new PerspectiveCamera(60, width / height, 0.05, 2000),
        orthographic: given ? (given instanceof OrthographicCamera ? given : null) : new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000),
        ...(opts.view ? { view: opts.view } : {}),
        ...(opts.onFollowChange ? { onFollowChange: opts.onFollowChange } : {}),
        pick: (x, y) => this.pick(x, y),
      });
      this.fixedCamera = null;
    }
    this.node = opts.node ?? null;
    this.tf = opts.tf ?? new TfBuffer(opts.tfCacheS !== undefined ? { cacheDurationS: opts.tfCacheS } : {});
    this.tfListener = this.node && opts.listenTf !== false ? new TfListener(this.node, this.tf) : null;
    this.host = new DisplayHost({
      parent: new Group(),
      tf: this.tf,
      node: this.node,
      registry: opts.registry ?? createDefaultRegistry(),
      fixedFrame: opts.fixedFrame ?? "map",
      requestRender: () => this.requestRender(),
      ...(opts.onError ? { onError: opts.onError } : {}),
    });
    this.scene.add(this.host.parent);
    this.disposers.push(
      this.tf.onUpdate(() => {
        if (this.controls?.followFrame) this.requestRender();
      }),
    );
    this.tools = new ToolController({
      node: this.node,
      fixedFrame: () => this.host.fixedFrame,
      project: (x, y, z) => this.project(x, y, z),
      pick: (x, y) => this.pick(x, y),
      pickBox: (x0, y0, x1, y1, limit) => this.pickBox(x0, y0, x1, y1, limit),
      parent: this.host.parent,
      requestRender: () => this.requestRender(),
      ...(opts.onToolEvent ? { onEvent: opts.onToolEvent } : {}),
      onError: (e) => (opts.onError ?? ((err: unknown) => console.error(err)))(e),
    });
    this.resize(width, height, opts.pixelRatio ?? 1);
  }

  /** The frame the scene is drawn in. */
  get fixedFrame(): string {
    return this.host.fixedFrame;
  }

  /** The camera that draws. */
  get camera(): Camera {
    return (this.controls ? this.controls.camera : this.fixedCamera) as Camera;
  }

  addDisplay(type: string, options: Record<string, unknown> = {}): DisplayHandle {
    return this.host.addDisplay(type, options);
  }

  /** Attaches a display built by the caller (main-thread mode only). */
  add(display: Display): DisplayHandle {
    return this.host.add(display);
  }

  /** Sets the frame the scene is drawn in. */
  setFixedFrame(frame: string): void {
    this.host.setFixedFrame(frame);
  }

  /** Changes the camera view. */
  setView(view: ViewOptions): void {
    this.controls?.setView(view);
    this.applyFollow();
    this.requestRender();
  }

  /** The current camera view. Throws when the caller owns the camera. */
  getView(): ViewState {
    if (!this.controls) throw new Error("the viewer has no controls: the camera belongs to the caller");
    return this.controls.getView();
  }

  /**
   * Forwards a pointer, wheel or key event to the active tool, which consumes the left button; with no tool selected, to the displays that take
   * the pointer (interactive markers), which consume what they grab; and otherwise to the camera controls.
   */
  input(event: ViewInput): void {
    if (this.tools.input(event)) return;
    if (!this.tools.selected) {
      this.updateCameraInfo();
      this.wantedCursor = this.cursor;
      const consumed = this.host.input(event, (id) => this.inputContext(id));
      if (this.wantedCursor !== this.cursor) {
        this.cursor = this.wantedCursor;
        this.onCursor?.(this.cursor);
      }
      if (consumed) return;
    }
    if (this.controls?.input(event)) this.requestRender();
  }

  setTool(tool: ToolOptions | null): void {
    this.tools.setTool(tool);
    if (tool && this.cursor !== "") {
      this.cursor = "";
      this.onCursor?.("");
    }
    this.requestRender();
  }

  selectMenuEntry(menuId: number, entryId: number | null): void {
    const displayId = this.menus.get(menuId);
    if (displayId === undefined) return;
    this.menus.delete(menuId);
    const display = this.host.display(displayId);
    try {
      display?.menuSelect?.(menuId, entryId);
    } catch (e) {
      this.host.reportError(e, display);
    }
  }

  /** The context a display sees while it handles an input event; one per display, reused. */
  private inputContext(displayId: number): DisplayInputContext {
    let ctx = this.inputContexts.get(displayId);
    if (ctx) return ctx;
    this.updateCameraInfo();
    ctx = {
      displayId,
      camera: this.cameraInfo,
      pick: (x, y) => this.pick(x, y),
      ray: (x, y, out) => {
        this.updateCameraInfo();
        const camera = this.camera;
        this.ndc.set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2);
        this.raycaster.setFromCamera(this.ndc, camera);
        return out.copy(this.raycaster.ray as Ray);
      },
      toScreen: (point, out) => {
        const camera = this.camera;
        camera.updateMatrixWorld();
        const v = this.hit.copy(point).applyMatrix4(camera.matrixWorldInverse);
        if (!(camera as OrthographicCamera).isOrthographicCamera && v.z >= 0) return null;
        v.applyMatrix4(camera.projectionMatrix);
        return out.set(((v.x + 1) / 2) * this.width, ((1 - v.y) / 2) * this.height);
      },
      showMenu: (request) => {
        const menuId = this.nextMenuId++;
        const full: ContextMenuRequest = { ...request, menuId, displayId };
        if (!this.onContextMenu) {
          queueMicrotask(() => this.host.display(displayId)?.menuSelect?.(menuId, null));
          return menuId;
        }
        this.menus.set(menuId, displayId);
        this.onContextMenu(full, (entryId) => this.selectMenuEntry(menuId, entryId));
        return menuId;
      },
      setCursor: (cursor) => {
        this.wantedCursor = cursor;
      },
    };
    this.inputContexts.set(displayId, ctx);
    return ctx;
  }

  /** Brings `cameraInfo` up to date with the camera that draws. */
  private updateCameraInfo(): void {
    const camera = this.camera;
    camera.updateMatrixWorld();
    const info = this.cameraInfo;
    const e = camera.matrixWorld.elements;
    info.position.set(e[12] as number, e[13] as number, e[14] as number);
    info.right.set(e[0] as number, e[1] as number, e[2] as number).normalize();
    info.up.set(e[4] as number, e[5] as number, e[6] as number).normalize();
    info.direction.set(-(e[8] as number), -(e[9] as number), -(e[10] as number)).normalize();
    info.orthographic = (camera as OrthographicCamera).isOrthographicCamera === true;
  }

  /**
   * What is under a pixel of the canvas (CSS pixels): the nearest visible mesh, instanced solid, or point of a point cloud or laser scan,
   * with the position in the fixed frame, the display it belongs to (id, type, topic, frame) and what was hit (`PickHit.details`).
   * Null where there is nothing.
   */
  pick(x: number, y: number): PickHit | null {
    return this.host.pick(this.aim(x, y));
  }

  /** What lies in a box of the canvas (CSS pixels): at most `limit` hits and the number of things in the box. */
  pickBox(x0: number, y0: number, x1: number, y1: number, limit = 100): BoxPickResult {
    const camera = this.camera;
    camera.updateMatrixWorld();
    this.host.parent.updateMatrixWorld(true);
    const viewProjection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    return this.host.pickBox({ viewProjection, width: this.width, height: this.height, x0, y0, x1, y1, limit }, (x, y) => this.aim(x, y));
  }

  /** Points the raycaster through a pixel, with the point threshold for the current view, and brings the world matrices up to date. */
  private aim(x: number, y: number): Raycaster {
    const camera = this.camera;
    this.ndc.set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2);
    camera.updateMatrixWorld();
    this.host.parent.updateMatrixWorld(true);
    this.raycaster.setFromCamera(this.ndc, camera);
    const ortho = camera as OrthographicCamera;
    if (ortho.isOrthographicCamera) {
      // Six pixels, in metres.
      this.raycaster.params.Points.threshold = (6 * (ortho.top - ortho.bottom)) / ortho.zoom / this.height;
    } else {
      const distance = this.controls ? this.controls.getView().distance : 10;
      this.raycaster.params.Points.threshold = Math.max(0.02, distance * 0.01);
    }
    return this.raycaster;
  }

  /** The point of the plane `z = groundZ` of the fixed frame under a pixel of the canvas (CSS pixels), or null where the ray misses it. */
  project(
    x: number,
    y: number,
    groundZ = 0,
  ): {
    /** Metres, in the fixed frame. */
    x: number;
    /** Metres, in the fixed frame. */
    y: number;
    /** Metres, in the fixed frame; `groundZ`. */
    z: number;
  } | null {
    const camera = this.camera;
    this.ndc.set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2);
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc, camera);
    this.plane.constant = -groundZ;
    const hit = this.raycaster.ray.intersectPlane(this.plane, this.hit);
    return hit ? { x: hit.x, y: hit.y, z: hit.z } : null;
  }

  resize(width: number, height: number, pixelRatio = 1): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.controls?.setSize(width, height);
    const cam = this.fixedCamera as PerspectiveCamera | null;
    if (cam && cam.isPerspectiveCamera) {
      cam.aspect = width / Math.max(1, height);
      cam.updateProjectionMatrix();
    }
    this.requestRender();
  }

  requestRender(): void {
    if (this.disposed) return;
    this.requests++;
    this.dirty = true;
    if (this.handle === 0) this.handle = this.scheduler.request(this.frame);
  }

  async renderNow(): Promise<void> {
    if (this.disposed) return;
    this.draw(performance.now());
  }

  /** The transform that maps points of `source` into `target` at `time` seconds (0 for the latest common time). */
  async lookupTransform(target: string, source: string, time = 0): Promise<Transform> {
    return this.tf.lookup(target, source, time);
  }

  /** Counts of renders and of the displays' messages. */
  async getStats(): Promise<ViewerStats> {
    const info = this.renderer.info;
    const gpu = info ? { geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs?.length ?? 0 } : null;
    return { mode: "main", renders: this.renders, renderRequests: this.requests, displays: this.host.displayCount, displayStats: this.host.displayStats(), tf: this.tfListener?.stats() ?? null, gpu, contextLosses: this.contextLosses, frame: { ...this.frameStats } };
  }

  /** Runs `fn` when the viewer is disposed (resources the caller opened for it). */
  onDispose(fn: () => void): void {
    this.disposers.push(fn);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.handle !== 0) this.scheduler.cancel(this.handle);
    this.handle = 0;
    this.tools.dispose();
    this.host.dispose();
    this.menus.clear();
    this.inputContexts.clear();
    this.tfListener?.close();
    if (this.ownsScene) this.scene.clear();
    for (const fn of this.disposers.splice(0)) fn();
    if (this.ownsRenderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss?.();
    }
  }

  private readonly frame = (timestampMs: number): void => {
    this.handle = 0;
    if (!this.dirty || this.disposed) return;
    this.draw(timestampMs);
  };

  /** Puts the focal point on the origin of the followed frame, when there is one and the TF tree has it. */
  private applyFollow(): void {
    const frame = this.controls?.followFrame;
    if (!frame) return;
    const t = this.followScratch;
    if (this.tf.tryLookup(this.host.fixedFrame, frame, LATEST, t)) this.controls?.setFollowTarget(t.translation.x, t.translation.y, t.translation.z);
  }

  private pollGpu(): void {
    const gl = this.gl;
    const ext = this.timerExt;
    if (!gl || !ext) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.gpuQueries.length > 0) {
      const q = this.gpuQueries[0] as WebGLQuery;
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.gpuQueries.shift();
      if (!disjoint) {
        this.frameStats.gpuMs += (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6;
        this.frameStats.gpuFrames++;
      }
      gl.deleteQuery(q);
    }
  }

  private draw(timestampMs: number): void {
    this.dirty = false;
    if (this.controls) {
      const dt = this.animating ? Math.min(0.1, Math.max(0, (timestampMs - this.lastDrawMs) / 1000)) : 1 / 60;
      this.animating = this.controls.update(dt);
      this.applyFollow();
    }
    this.lastDrawMs = timestampMs;
    const t0 = performance.now();
    this.updateCameraInfo();
    this.frameExtra.interactive = !this.tools.selected;
    this.host.update(timestampMs, this.frameExtra);
    const t1 = performance.now();
    const gl = this.gl;
    const ext = this.timerExt;
    let query: WebGLQuery | null = null;
    if (gl && ext) {
      this.pollGpu();
      if (this.gpuQueries.length < 8) {
        query = gl.createQuery();
        if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      }
    }
    this.renderer.render(this.scene, this.camera);
    if (gl && ext && query) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      this.gpuQueries.push(query);
    }
    const t2 = performance.now();
    const f = this.frameStats;
    f.frames++;
    f.updateMs += t1 - t0;
    f.renderMs += t2 - t1;
    if (t2 - t0 > f.maxMs) f.maxMs = t2 - t0;
    this.renders++;
    this.onRender?.();
    if (this.animating) this.requestRender();
  }
}

/** Opens a node on a Zenoh router for a viewer, on the given ROS domain (default 0); closing the viewer closes the session. */
export async function connectNode(url: string, nodeName = "zenoh_ros_web_viz", onWarning?: (message: string) => void, domainId = 0): Promise<{
  /** The node, on a session of its own. */
  node: Node;
  /** Closes the session. */
  close(): void;
}> {
  const session = await Session.open(url, onWarning ? { onWarning } : {});
  const node = createNode(session, { name: nodeName, domainId });
  return { node, close: () => session.close() };
}
