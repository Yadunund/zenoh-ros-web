// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Commands to the robot: top speed, hold, and the simulator's disturbances.

import { QoS, type Node } from "zenoh-ros-web/ros";
import { DISTURBANCES, MOTION } from "./config.js";
import { readParams, setBool, writeParam } from "./params.js";

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

export class Controls {
  speed = NaN;
  braking = NaN;
  /** What the robot says, or null until it has said it. */
  private held: boolean | null = null;
  private readonly slider = el<HTMLInputElement>("speed");
  private readonly out = el<HTMLOutputElement>("speedout");
  private readonly hold = el<HTMLButtonElement>("hold");
  private readonly buttons: HTMLButtonElement[] = [];
  private node: Node | null = null;

  constructor() {
    this.slider.addEventListener("input", () => (this.out.textContent = metres(this.slider.valueAsNumber)));
    this.slider.addEventListener("change", () => this.run(this.slider, (n) => writeParam(n, MOTION.speedNode, MOTION.speedParam, this.slider.valueAsNumber)));
    this.hold.addEventListener("click", () =>
      this.run(this.hold, async (n) => {
        if (this.held !== null) await setBool(n, MOTION.hold, !this.held);
      }),
    );
    for (const d of DISTURBANCES) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = d.label;
      b.disabled = true;
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () =>
        this.run(b, async (n) => {
          const on = b.getAttribute("aria-pressed") !== "true";
          if (d.service) await setBool(n, d.service, on);
          else await writeParam(n, d.node!, d.param!, on ? d.on! : d.off!);
          if (!d.gone) b.setAttribute("aria-pressed", String(on));
        }),
      );
      this.buttons.push(b);
      el("disturb").append(b);
    }
  }

  private async run(control: HTMLButtonElement | HTMLInputElement, act: (n: Node) => Promise<void>): Promise<void> {
    if (!this.node) return;
    control.classList.add("busy");
    try {
      await act(this.node);
      control.removeAttribute("title");
      control.classList.remove("failed");
    } catch (e) {
      control.title = e instanceof Error ? e.message : String(e);
      control.classList.add("failed");
    } finally {
      control.classList.remove("busy");
    }
  }

  async start(node: Node): Promise<void> {
    this.node = node;
    // The robot's own latched word: right after a reload too, and when another operator holds it.
    node.createSubscription(MOTION.held, "std_msgs/msg/Bool", (m) => {
      this.held = m.data;
      this.hold.setAttribute("aria-pressed", String(m.data));
      this.hold.textContent = m.data ? "Release robot" : "Hold robot";
    }, { qos: QoS.transientLocal });
    for (const target of new Set([MOTION.speedNode, MOTION.brakeNode, ...DISTURBANCES.flatMap((d) => d.node ?? [])]))
      readParams(node, target)
        .then((params) => params.forEach((p) => this.changed(target, p.name, p.value)))
        .catch(() => undefined);
  }

  /** Takes a parameter value from a node, whoever set it. */
  changed(target: string, name: string, value: number): void {
    if (target === MOTION.speedNode && name === MOTION.speedParam) {
      this.speed = value;
      this.slider.value = String(value);
      this.out.textContent = metres(value);
    }
    if (target === MOTION.brakeNode && name === MOTION.brakeParam) this.braking = value;
    DISTURBANCES.forEach((d, i) => {
      if (d.node === target && d.param === name) this.buttons[i]!.setAttribute("aria-pressed", String(value > (d.on! + d.off!) / 2));
    });
  }

  /** Enables what the graph offers now. */
  refresh(node: Node, live: boolean): void {
    const has = (service: string): boolean => live && node.graph.servers(service).length > 0;
    this.slider.disabled = !has(`${MOTION.speedNode}/set_parameters`);
    this.hold.disabled = this.held === null || !has(MOTION.hold);
    DISTURBANCES.forEach((d, i) => {
      this.buttons[i]!.disabled = !has(d.service ?? `${d.node}/set_parameters`);
      if (live && d.gone) this.buttons[i]!.setAttribute("aria-pressed", String(!node.graph.nodes().some((n) => n.fullName === d.gone)));
    });
  }
}

const metres = (v: number): string => `${v.toFixed(1)} m/s`;
