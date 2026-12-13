// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What the operator can do. Every command reports what came back, or that nothing did.

import { ServiceTimeoutError, ServiceUnavailableError, type Node } from "zenoh-ros-web/ros";
import type { Robot } from "./fleet";

export interface Outcome {
  ok: boolean;
  text: string;
}

function trouble(e: unknown): Outcome {
  if (e instanceof ServiceUnavailableError) return { ok: false, text: "nobody is listening for that command" };
  if (e instanceof ServiceTimeoutError) return { ok: false, text: "no answer within 2 s, it may not have arrived" };
  return { ok: false, text: e instanceof Error ? e.message : String(e) };
}

export class Commands {
  private readonly triggers = new Map<string, (data?: boolean) => Promise<Outcome>>();
  private readonly goals = new Map<string, (x: number, y: number, yaw: number) => void>();

  constructor(private readonly node: Node) {}

  pause(r: Robot, on: boolean): Promise<Outcome> {
    return this.bool(`/${r.name}/pause`)(on);
  }

  charge(r: Robot): Promise<Outcome> {
    return this.trigger(`/${r.name}/charge`)();
  }

  recover(r: Robot): Promise<Outcome> {
    return this.trigger(`/${r.name}/recover`)();
  }

  stopFleet(on: boolean): Promise<Outcome> {
    return this.bool("/fleet/stop")(on);
  }

  goto(r: Robot, x: number, y: number, yaw: number): void {
    let send = this.goals.get(r.name);
    if (!send) {
      const pub = this.node.createPublisher(`/${r.name}/goal_pose`, "geometry_msgs/msg/PoseStamped");
      send = (px, py, a) => pub.publish({ header: { frame_id: "map" }, pose: { position: { x: px, y: py }, orientation: { z: Math.sin(a / 2), w: Math.cos(a / 2) } } });
      this.goals.set(r.name, send);
    }
    send(x, y, yaw);
  }

  private bool(service: string): (data?: boolean) => Promise<Outcome> {
    return this.once(service, () => {
      const client = this.node.createClient(service, "example_interfaces/srv/SetBool");
      return async (data = false) => {
        const r = await client.call({ data }, { timeoutMs: 2000 });
        return { ok: r.success, text: r.message };
      };
    });
  }

  private trigger(service: string): () => Promise<Outcome> {
    return this.once(service, () => {
      const client = this.node.createClient(service, "example_interfaces/srv/Trigger");
      return async () => {
        const r = await client.call({}, { timeoutMs: 2000 });
        return { ok: r.success, text: r.message };
      };
    });
  }

  private once(service: string, make: () => (data?: boolean) => Promise<Outcome>): (data?: boolean) => Promise<Outcome> {
    let call = this.triggers.get(service);
    if (!call) {
      const raw = make();
      call = (data) => raw(data).catch(trouble);
      this.triggers.set(service, call);
    }
    return call;
  }
}
