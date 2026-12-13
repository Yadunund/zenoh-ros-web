// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BoxGeometry, Color, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, RingGeometry, type Material } from "three";
import { C, LAYOUT, slotXY } from "./model";
import type { Cycle } from "./store";
import { COLORS } from "./surface";

const { pegLength, pegRadius, trayFloor, housingTop, pitch } = LAYOUT;

const TABLE = { x0: -0.16, x1: 0.64, y0: -0.44, y1: 0.56 };

/** The corners of the table and the top of the arm's reach, which the camera keeps in view. */
export const CELL_BOUNDS = [
  [TABLE.x0, TABLE.y0, 0], [TABLE.x0, TABLE.y1, 0], [TABLE.x1, TABLE.y0, -0.03], [TABLE.x1, TABLE.y1, -0.03], [0.1, -0.1, 0.77], [0.1, 0.1, 0.77],
] as const;

/** The table, tray, housing, reject bin and the six parts of the pallet, placed for one moment of one cycle. */
export class Fixtures {
  readonly group = new Group();
  private readonly table = new MeshStandardMaterial({ roughness: 0.95 });
  private readonly body = new MeshStandardMaterial({ roughness: 0.8 });
  /** The housing is see-through, so the depth of a part in its bore shows. */
  private readonly housing = new MeshStandardMaterial({ roughness: 0.6, transparent: true, opacity: 0.5, depthWrite: false });
  private readonly rim = new MeshBasicMaterial({ side: DoubleSide });
  private readonly part = new MeshStandardMaterial({ roughness: 0.35, metalness: 0.3 });
  private readonly active = new MeshStandardMaterial({ roughness: 0.35, metalness: 0.2 });
  private readonly pegs: Mesh[] = [];

  constructor() {
    const box = (w: number, d: number, h: number, x: number, y: number, z: number, material: Material): void => {
      const mesh = new Mesh(new BoxGeometry(w, d, h), material);
      mesh.position.set(x, y, z);
      this.group.add(mesh);
    };
    box(TABLE.x1 - TABLE.x0, TABLE.y1 - TABLE.y0, 0.03, (TABLE.x0 + TABLE.x1) / 2, (TABLE.y0 + TABLE.y1) / 2, -0.0165, this.table);
    const [tx, ty] = LAYOUT.tray;
    const [hx, hy] = LAYOUT.housing;
    const [rx, ry] = LAYOUT.reject;
    box(3.1 * pitch, 2.1 * pitch, trayFloor + 0.012, tx, ty, (trayFloor + 0.012) / 2, this.body);
    box(3.1 * pitch, 2.1 * pitch, housingTop, hx, hy, housingTop / 2, this.housing);
    for (const [w, d, x, y] of [[0.18, 0.008, 0, 0.07], [0.18, 0.008, 0, -0.07], [0.008, 0.14, 0.09, 0], [0.008, 0.14, -0.09, 0]] as const) box(w, d, 0.06, rx + x, ry + y, 0.03, this.body);
    const ring = new RingGeometry(pegRadius * 1.02, pegRadius * 1.35, 32);
    const peg = new CylinderGeometry(pegRadius, pegRadius, pegLength, 28).rotateX(Math.PI / 2).translate(0, 0, pegLength / 2);
    for (let slot = 0; slot < 6; slot++) {
      const rim = new Mesh(ring, this.rim);
      rim.position.set(...slotXY(LAYOUT.housing, slot), housingTop + 0.0006);
      const mesh = new Mesh(peg, this.part);
      this.pegs.push(mesh);
      this.group.add(rim, mesh);
    }
  }

  recolor(): void {
    this.table.color = new Color(COLORS.ground).lerp(new Color(COLORS.ink), 0.06);
    this.body.color = new Color(COLORS.typical).lerp(new Color(COLORS.ink), 0.2);
    this.housing.color = new Color(COLORS.typical);
    this.rim.color = new Color(COLORS.ink);
    this.part.color = new Color(COLORS.soft);
    this.active.color = new Color(COLORS.blue);
  }

  place(cycle: Cycle, sample: Float32Array): void {
    this.pegs.forEach((mesh, slot) => {
      const own = slot === cycle.slot;
      mesh.material = own ? this.active : this.part;
      mesh.rotation.set(0, 0, 0);
      const done = cycle.pallet[slot];
      mesh.visible = own || done !== "x";
      if (own) {
        mesh.position.set(sample[C.px] ?? 0, sample[C.py] ?? 0, sample[C.pz] ?? 0);
        mesh.rotation.y = sample[C.tilt] ?? 0;
      } else if (done === "i") mesh.position.set(...slotXY(LAYOUT.housing, slot), housingTop - 0.03);
      else mesh.position.set(...slotXY(LAYOUT.tray, slot), trayFloor);
    });
  }
}
