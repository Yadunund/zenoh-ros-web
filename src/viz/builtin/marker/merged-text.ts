// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The TEXT_VIEW_FACING markers of one display drawn as one `GlyphText`: every character of every text
// marker is an instance of one quad sampling the shared glyph atlas, so any number of text markers costs
// one draw call. The labels are rebuilt as a whole when one of them changed; the label -> member table
// names the marker of a picked label.

import { Vector3, type Group, type Matrix4, type Ray } from "three";
import type { BoxTester } from "../../pick.js";
import { GlyphText } from "../glyph-text.js";
import type { MarkerOwner } from "./visuals.js";

/** One text marker: its text, its height in metres, its colour and where it is placed. */
export interface TextMember {
  /** The text; a line break starts a new line. */
  text: string;
  /** The height of a line in metres. */
  height: number;
  /** Red, green, blue and alpha from 0 to 1. */
  rgba: [number, number, number, number];
  /** The fixed frame from the marker's frame, times the marker pose; its translation is the anchor. Null hides the member. */
  base: Matrix4 | null;
  /** The marker, for picks. */
  owner: MarkerOwner | null;
}

/** A ray hit on a text marker. */
export interface TextHit {
  /** The member hit. */
  member: TextMember;
  /** The distance along the ray. */
  distance: number;
  /** The member's anchor in the display's frame. */
  point: Vector3;
}

const anchor = new Vector3();

/** The text markers of a display in one glyph batch. */
export class MergedText {
  private readonly text = new GlyphText();
  private readonly members = new Set<TextMember>();
  /** The member of each label drawn, by label index. */
  private readonly drawn: TextMember[] = [];
  private dirty = false;

  /** Creates the batch under `root`. */
  constructor(root: Group) {
    root.add(this.text.object);
  }

  /** Adds a member; it is drawn from the next `flush`. */
  add(m: TextMember): void {
    this.members.add(m);
    this.dirty = true;
  }

  /** Removes a member. */
  remove(m: TextMember): void {
    if (this.members.delete(m)) this.dirty = true;
  }

  /** Records that a member changed. */
  touch(): void {
    this.dirty = true;
  }

  /** The number of members. */
  get size(): number {
    return this.members.size;
  }

  /** The glyph batch, for tests and diagnostics. */
  get glyphs(): GlyphText {
    return this.text;
  }

  /** Rebuilds the labels when a member changed since the last call. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.text.begin();
    this.drawn.length = 0;
    for (const m of this.members) {
      const b = m.base;
      if (!b) continue;
      const e = b.elements;
      const i = this.text.add(m.text, e[12] as number, e[13] as number, e[14] as number, m.height, m.rgba[0], m.rgba[1], m.rgba[2], m.rgba[3]);
      if (i >= 0) this.drawn[i] = m;
    }
    this.text.commit();
  }

  /** The nearest label hit by `ray` (see `GlyphText.pickRay`). */
  pickRay(ray: Ray, threshold: number): TextHit | null {
    const hit = this.text.pickRay(ray, threshold);
    const member = hit ? this.drawn[hit.index] : undefined;
    if (!hit || !member) return null;
    return { member, distance: hit.distance, point: this.text.anchorOf(hit.index, new Vector3()) };
  }

  /** Calls `visit` for each member whose anchor lies inside the box of `tester`. */
  pickBox(tester: BoxTester, visit: (member: TextMember, x: number, y: number, z: number) => void): void {
    for (let i = 0; i < this.drawn.length; i++) {
      const m = this.drawn[i];
      if (!m) continue;
      this.text.anchorOf(i, anchor);
      if (tester.test(anchor.x, anchor.y, anchor.z)) visit(m, anchor.x, anchor.y, anchor.z);
    }
  }

  /** Removes the batch and releases its use of the glyph atlas. */
  dispose(): void {
    this.text.dispose();
    this.members.clear();
    this.drawn.length = 0;
  }
}
