// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A client of a Nav2 lifecycle manager, as nav2_lifecycle_manager::LifecycleManagerClient: the
// `<manager>/manage_nodes` service (nav2_msgs/srv/ManageLifecycleNodes) brings the managed nodes up,
// pauses, resumes and resets them; `<manager>/is_active` (std_srvs/srv/Trigger) says whether they are active.

import type { Node, ServiceClient } from "../ros/index.js";
import { registerNav2Definitions } from "./definitions-registry.js";

/** The commands of `nav2_msgs/srv/ManageLifecycleNodes`. */
export const ManageCommand = {
  /** Configure and activate the managed nodes. */
  STARTUP: 0,
  /** Deactivate them. */
  PAUSE: 1,
  /** Activate them again. */
  RESUME: 2,
  /** Deactivate and clean them up. */
  RESET: 3,
  /** Deactivate, clean up and shut them down. */
  SHUTDOWN: 4,
  /** Configure them. */
  CONFIGURE: 5,
  /** Clean them up. */
  CLEANUP: 6,
} as const;

/** What `is_active` reported: `active`, `inactive`, or `timeout` when the manager did not answer (or does not exist). */
export type SystemStatus = "active" | "inactive" | "timeout";

type ManageRequest = { command: number };
type ManageResponse = { success: boolean };
type TriggerResponse = { success: boolean; message: string };

/** Calls the services of one lifecycle manager. */
export class LifecycleManagerClient {
  private readonly manageClient: ServiceClient<ManageRequest, ManageResponse>;
  private readonly activeClient: ServiceClient<Record<string, never>, TriggerResponse>;
  /** The manager's node name. */
  readonly name: string;

  /** `name` is the manager's node name (default `lifecycle_manager_nav2`, the name nav2_bringup gives it), relative to the node's namespace. */
  constructor(node: Node, name = "lifecycle_manager_nav2") {
    this.name = name;
    registerNav2Definitions(node);
    this.manageClient = node.createClient<ManageRequest, ManageResponse>(`${name}/manage_nodes`, "nav2_msgs/srv/ManageLifecycleNodes");
    this.activeClient = node.createClient<Record<string, never>, TriggerResponse>(`${name}/is_active`, "std_srvs/srv/Trigger");
  }

  /** Whether the managed nodes are active; `timeout` when the manager does not answer within `timeoutMs`. */
  async isActive(timeoutMs = 1000): Promise<SystemStatus> {
    try {
      const reply = await this.activeClient.call({}, { timeoutMs });
      return reply.success ? "active" : "inactive";
    } catch {
      return "timeout";
    }
  }

  /** Sends a `ManageCommand`; resolves with the manager's `success`, false when it did not answer. */
  async manage(command: number, timeoutMs = 30_000): Promise<boolean> {
    try {
      return (await this.manageClient.call({ command }, { timeoutMs })).success;
    } catch {
      return false;
    }
  }

  /** Configures and activates the managed nodes. */
  startup(timeoutMs?: number): Promise<boolean> {
    return this.manage(ManageCommand.STARTUP, timeoutMs);
  }

  /** Deactivates the managed nodes. */
  pause(timeoutMs?: number): Promise<boolean> {
    return this.manage(ManageCommand.PAUSE, timeoutMs);
  }

  /** Activates the paused nodes. */
  resume(timeoutMs?: number): Promise<boolean> {
    return this.manage(ManageCommand.RESUME, timeoutMs);
  }

  /** Deactivates and cleans up the managed nodes. */
  reset(timeoutMs?: number): Promise<boolean> {
    return this.manage(ManageCommand.RESET, timeoutMs);
  }

  /** Shuts the managed nodes down. */
  shutdown(timeoutMs?: number): Promise<boolean> {
    return this.manage(ManageCommand.SHUTDOWN, timeoutMs);
  }

  /** Withdraws the two service clients. */
  close(): void {
    this.manageClient.close();
    this.activeClient.close();
  }
}
