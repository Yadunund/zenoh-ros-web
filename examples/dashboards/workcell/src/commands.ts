// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Node, ServiceClient } from "zenoh-ros-web/ros";
import type { Link } from "./link";

const PARAMETER_DOUBLE = 3;
const WAIT = { timeoutMs: 4000 };

interface Reply {
  success: boolean;
  message: string;
}

const pick = <T extends HTMLElement>(selector: string): T => document.querySelector(selector) as T;

/** The buttons that change the workcell. Each calls a service and shows the answer of the node. */
export class Commands {
  private readonly run = pick<HTMLButtonElement>("#run");
  private readonly speed = pick<HTMLInputElement>("#speed");
  private readonly speedText = pick("#speed-text");
  private readonly misalign = pick<HTMLButtonElement>("#misalign");
  private readonly slip = pick<HTMLButtonElement>("#slip");
  private readonly reset = pick<HTMLButtonElement>("#reset");
  private readonly answers = [pick("#answer"), pick("#disturb-answer")] as const;
  private answerUntil = 0;
  private editing = false;

  constructor(private readonly link: Link) {
    link.onReady((node) => this.connect(node));
  }

  private connect(node: Node): void {
    const run = node.createClient("/workcell/run", "example_interfaces/srv/SetBool");
    const parameters = node.createClient("/workcell/set_parameters", "rcl_interfaces/srv/SetParameters");
    const trigger = (button: HTMLButtonElement, name: string): void => {
      const client: ServiceClient<object, Reply> = node.createClient(`/workcell/${name}`, "example_interfaces/srv/Trigger");
      button.addEventListener("click", () => void this.send(button, () => client.call({}, WAIT)));
    };
    trigger(this.misalign, "inject_misalignment");
    trigger(this.slip, "inject_slip");
    trigger(this.reset, "reset");
    this.run.addEventListener("click", () => void this.send(this.run, () => run.call({ data: this.link.status?.state !== "running" }, WAIT)));
    this.speed.addEventListener("input", () => {
      this.editing = true;
      this.speedText.textContent = `${this.speed.value}%`;
    });
    this.speed.addEventListener("change", () => {
      const value = { type: PARAMETER_DOUBLE, double_value: Number(this.speed.value) / 100 };
      void this.send(this.speed, async () => {
        const r = (await parameters.call({ parameters: [{ name: "speed", value }] }, WAIT)).results[0];
        return { success: r?.successful ?? false, message: r?.successful ? `Speed override ${this.speed.value}%` : `Speed refused: ${r?.reason ?? "no answer"}` };
      }).then(() => (this.editing = false));
    });
  }

  private async send(control: HTMLButtonElement | HTMLInputElement, call: () => Promise<Reply>): Promise<void> {
    control.disabled = true;
    control.setAttribute("aria-busy", "true");
    let reply: Reply;
    try {
      reply = await call();
    } catch (e) {
      reply = { success: false, message: e instanceof Error ? `Not sent: ${e.message}` : "Not sent" };
    }
    control.disabled = false;
    control.removeAttribute("aria-busy");
    const [cell, disturb] = this.answers;
    const answer = control === this.misalign || control === this.slip ? disturb : cell;
    cell.textContent = disturb.textContent = "";
    answer.textContent = reply.message;
    answer.classList.toggle("refused", !reply.success);
    this.answerUntil = performance.now() + 6000;
  }

  /** Brings the controls in line with the live state. `usable` is false while nothing would answer. */
  update(usable: boolean): void {
    const s = this.link.status;
    const set = (el: HTMLButtonElement | HTMLInputElement, off: boolean): void => {
      if (!el.hasAttribute("aria-busy") && el.disabled !== off) el.disabled = off;
    };
    const stopped = s?.state === "stopped";
    const label = s?.state === "running" || stopped ? "Pause" : "Start";
    if (this.run.textContent !== label) this.run.textContent = label;
    set(this.run, !usable || stopped);
    set(this.speed, !usable);
    set(this.misalign, !usable || Boolean(s?.armed));
    set(this.slip, !usable || Boolean(s?.armed));
    set(this.reset, !usable);
    this.misalign.classList.toggle("armed", s?.armed === "misalignment");
    this.slip.classList.toggle("armed", s?.armed === "slip");
    this.reset.hidden = !stopped;
    if (s && !this.editing && document.activeElement !== this.speed) this.speed.value = String(Math.round(s.speed * 100));
    if (s && !this.editing) this.speedText.textContent = `${Math.round(s.speed * 100)}%`;
    if (this.answerUntil && performance.now() > this.answerUntil) {
      for (const a of this.answers) a.textContent = "";
      this.answerUntil = 0;
    }
  }
}
