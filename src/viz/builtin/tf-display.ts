// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Group, type Intersection } from "three";
import type { DisplayContext, FrameInfo } from "../display.js";
import { ObjectDisplay } from "../object-display.js";
import type { PickDetails } from "../pick.js";
import { createTransform, LATEST } from "../tf/index.js";
import { GlyphText } from "./glyph-text.js";
import { PoseGlyphs } from "./pose-glyphs.js";
import { ThickLines } from "./thick-lines.js";

/** Options of the `tf` display. */
export interface TfOptions {
  /** Draw the axes of each frame. Default true. */
  showAxes?: boolean;
  /** Draw the name of each frame. Default true. */
  showNames?: boolean;
  /** Draw a line from each frame to its parent. Default true. */
  showLinks?: boolean;
  /** Length of the axes in metres. Default 0.3. */
  axesLength?: number;
  /** Height of the names in metres. Default 0.1. */
  nameSize?: number;
  /** Colour of the parent links as 0xRRGGBB. Default 0xffff00. */
  linkColor?: number;
  /** Colour of the names as 0xRRGGBB. Default 0xffffff. */
  nameColor?: number;
  /** Opacity of the axes, the links and the names from 0 to 1. Default 1. */
  alpha?: number;
  /** Only these frames; every frame the TF buffer knows by default. */
  frames?: string[] | null;
}

/**
 * RViz's TF display: the axes of every frame of the TF buffer in the fixed frame, the name of each
 * and a line to its parent. It reads the buffer rather than a topic, so it shows what the viewer's
 * TF listener (or the caller) has fed into it, and it is redrawn when transforms or options change.
 * The names are drawn over the scene from the shared glyph atlas, all of them in one draw call.
 * Each frame's pose is a `LATEST` lookup, which the buffer answers from the latest-time pose cache
 * it shares with every display of the fixed frame.
 */
export class TfDisplay extends ObjectDisplay {
  /** True: the display depends on the whole TF buffer. */
  readonly followsTf = true;
  private options: Required<Omit<TfOptions, "frames">> & { frames: string[] | null };
  private readonly root = new Group();
  private readonly glyphs: PoseGlyphs;
  private readonly links = new ThickLines({ width: 0.01, color: 0xffff00 });
  private readonly labels = new GlyphText({ depthTest: false, renderOrder: 10 });
  private readonly transform = createTransform();
  private seenVersion = -1;
  private seenFixed = "";
  private dirty = true;
  /** The frames of the buffer and the parent of each (null for a root), as of `seenStructure`. */
  private names: string[] = [];
  private parents: (string | null)[] = [];
  private seenStructure = -1;
  /** The names of the frames drawn, in drawing order. */
  private readonly drawnNames: string[] = [];
  /** Frames drawn at the last update, for tests and diagnostics. */
  drawn = 0;

  /** Creates a TF display. */
  constructor(options: TfOptions = {}) {
    super("tf");
    this.options = { showAxes: true, showNames: true, showLinks: true, axesLength: 0.3, nameSize: 0.1, linkColor: 0xffff00, nameColor: 0xffffff, alpha: 1, frames: null, ...stripUndefined(options) };
    this.glyphs = new PoseGlyphs({ shape: "axes", axesLength: this.options.axesLength, axesDiameter: this.options.axesLength * 0.06, alpha: this.options.alpha });
    this.links.setStyle({ color: this.options.linkColor, alpha: this.options.alpha });
    this.root.add(this.glyphs.root, this.links.object, this.labels.object);
    this.setObject(this.root);
  }

  /** The content is expressed in the fixed frame already; placement is by each frame's own lookup. */
  override get frame(): string | null {
    return null;
  }

  protected override onAttach(context: DisplayContext): void {
    void context;
    this.dirty = true;
  }

  /** Applies new options and redraws. */
  setOptions(options: Record<string, unknown>): void {
    this.options = { ...this.options, ...stripUndefined(options as TfOptions) };
    this.glyphs.setOptions({ axesLength: this.options.axesLength, axesDiameter: this.options.axesLength * 0.06, alpha: this.options.alpha });
    this.links.setStyle({ color: this.options.linkColor, alpha: this.options.alpha });
    this.dirty = true;
    this.context?.requestRender();
  }

  override update(frame: FrameInfo): void {
    const context = this.context;
    if (!context) return;
    if (!this.dirty && frame.tfVersion === this.seenVersion && frame.fixedFrame === this.seenFixed) return;
    this.dirty = false;
    this.seenVersion = frame.tfVersion;
    this.seenFixed = frame.fixedFrame;
    const tf = context.tf;
    const fixed = frame.fixedFrame;
    const o = this.options;
    if (tf.structureVersion !== this.seenStructure) {
      this.seenStructure = tf.structureVersion;
      this.names = tf.frames();
      this.parents = this.names.map((name) => tf.parentOf(name));
    }
    const names = this.names;
    const parents = this.parents;
    let n = 0;
    const lines = o.showLinks ? this.links.begin(names.length * 2) : null;
    let linkPoints = 0;
    this.glyphs.ensure(names.length);
    this.drawnNames.length = 0;
    const wanted = o.frames ? new Set(o.frames) : null;
    const labels = this.labels;
    labels.begin();
    const nc = o.nameColor;
    const nr = ((nc >> 16) & 255) / 255;
    const ng = ((nc >> 8) & 255) / 255;
    const nb = (nc & 255) / 255;
    const t = this.transform;
    for (let i = 0; i < names.length; i++) {
      const name = names[i] as string;
      if (wanted && !wanted.has(name)) continue;
      const found = name === fixed ? this.setIdentity() : tf.tryLookup(fixed, name, LATEST, t);
      if (!found) continue;
      const x = t.translation.x;
      const y = t.translation.y;
      const z = t.translation.z;
      this.glyphs.set(n, x, y, z, t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w);
      this.drawnNames.push(name);
      n++;
      if (lines) {
        const parent = parents[i] ?? null;
        if (parent !== null && (!wanted || wanted.has(parent))) {
          const found = parent === fixed ? this.setIdentity() : tf.tryLookup(fixed, parent, LATEST, t);
          if (found) {
            const a = linkPoints * 7;
            lines[a] = x;
            lines[a + 1] = y;
            lines[a + 2] = z;
            const b = a + 7;
            lines[b] = t.translation.x;
            lines[b + 1] = t.translation.y;
            lines[b + 2] = t.translation.z;
            linkPoints += 2;
          }
        }
      }
      if (o.showNames) labels.add(name, x, y, z + o.nameSize * 0.7, o.nameSize, nr, ng, nb, o.alpha);
    }
    this.drawn = n;
    labels.commit();
    this.glyphs.commit(o.showAxes ? n : 0);
    if (lines) this.links.commit(linkPoints, "list", false);
    else this.links.commit(0, "list", false);
  }

  /** Names the frame whose axes were hit. */
  describePick(hit: Intersection): PickDetails | null {
    const i = hit.instanceId === undefined ? -1 : this.glyphs.poseIndex(hit.object, hit.instanceId);
    const frame = this.drawnNames[i];
    return frame === undefined ? null : { kind: "tf-frame", frame };
  }

  private setIdentity(): boolean {
    const t = this.transform;
    t.translation.x = t.translation.y = t.translation.z = 0;
    t.rotation.x = t.rotation.y = t.rotation.z = 0;
    t.rotation.w = 1;
    return true;
  }

  protected override onDispose(): void {
    this.labels.dispose();
    this.glyphs.dispose();
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] !== undefined) out[k] = o[k];
  return out;
}
