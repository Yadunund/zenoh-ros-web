// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { palette } from "../theme";

function material(name: string, hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => (v / 255).toFixed(3)).join(" ");
  return `<material name="${name}"><color rgba="${c} 1"/></material>`;
}

const box = (size: string, xyz: string, name: string): string => `<visual><origin xyz="${xyz}"/><geometry><box size="${size}"/></geometry><material name="${name}"/></visual>`;

/** The URDF of a warehouse robot whose body has the colour `body`: a flat carrier with a dark deck and a light bar at the front. */
export function amr(body: string): string {
  return `<robot name="amr">${material("body", body)}${material("deck", palette.deck)}${material("bar", palette.surface)}<link name="base_link">
${box("1.15 0.8 0.26", "0 0 0.18", "body")}${box("0.62 0.56 0.06", "-0.14 0 0.33", "deck")}${box("0.1 0.56 0.06", "0.42 0 0.33", "bar")}</link></robot>`;
}
