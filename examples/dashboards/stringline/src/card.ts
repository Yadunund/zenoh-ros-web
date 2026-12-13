// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The card of a station: what its publisher declared, and the live parameters of its node.

import type { Node } from "zenoh-ros-web/ros";
import { readParams, writeParam } from "./params.js";
import type { Station } from "./route.js";
import type { Traffic } from "./trace.js";

export class Card {
  private inputs = new Map<string, { input: HTMLInputElement; out: HTMLOutputElement }>();
  private target = "";

  constructor(private readonly root: HTMLDialogElement) {
    addEventListener("pointerdown", (e) => {
      if (root.open && !root.contains(e.target as globalThis.Node) && !(e.target as HTMLElement).closest(".sign")) root.close();
    });
    addEventListener("keydown", (e) => e.key === "Escape" && root.close());
  }

  async open(node: Node, s: Station, traffic: Traffic | undefined, sign: HTMLElement): Promise<void> {
    this.target = s.node;
    this.inputs.clear();
    const pub = node.graph.publishers(s.topic).find((p) => !p.local);
    const type = s.type.replace("/msg/", "/<wbr>");
    this.root.innerHTML = `<header><h2></h2><p>${type}<br>from ${s.node}, ${pub?.qos.reliability ?? "gone"}, ${traffic?.unseen ?? 0} not seen here</p></header>
      <div class="params"><p>Asking the node for its parameters.</p></div><button type="button">Close</button>`;
    this.root.querySelector("h2")!.textContent = s.topic;
    this.root.querySelector("button")!.addEventListener("click", () => this.root.close());
    if (!this.root.open) this.root.show();
    // The card takes the place of the footer, so the strings and the station it is about stay in view.
    this.root.style.setProperty("--y", `${document.querySelector(".foot")!.getBoundingClientRect().top}px`);
    if (innerWidth <= 700) scrollTo({ top: scrollY + sign.getBoundingClientRect().top - 170 });
    const list = this.root.querySelector<HTMLElement>(".params")!;
    try {
      const params = await readParams(node, s.node);
      if (this.target !== s.node) return;
      list.replaceChildren(...(params.length ? [] : [para("It has no numeric parameters with a range.")]));
      for (const p of params) {
        const row = document.createElement("label");
        row.innerHTML = `<b>${p.name}</b><output></output><input type="range" min="${p.min}" max="${p.max}" step="${(p.max - p.min) / 200}"><small></small>`;
        const input = row.querySelector("input")!;
        const out = row.querySelector("output")!;
        row.querySelector("small")!.textContent = p.text;
        input.value = String(p.value);
        out.textContent = text(p.value);
        input.addEventListener("input", () => (out.textContent = text(input.valueAsNumber)));
        input.addEventListener("change", () => {
          writeParam(node, s.node, p.name, input.valueAsNumber).catch((e: Error) => {
            input.value = String(p.value);
            out.textContent = e.message;
          });
        });
        this.inputs.set(p.name, { input, out });
        list.append(row);
      }
    } catch {
      if (this.target === s.node) list.replaceChildren(para("The node does not answer. It may have left the graph."));
    }
  }

  /** Shows a value somebody set, this page or another tool. */
  changed(target: string, name: string, value: number): void {
    const row = target === this.target ? this.inputs.get(name) : undefined;
    if (!row) return;
    row.input.value = String(value);
    row.out.textContent = text(value);
  }
}

const text = (v: number): string => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2));

function para(t: string): HTMLElement {
  const p = document.createElement("p");
  p.textContent = t;
  return p;
}
