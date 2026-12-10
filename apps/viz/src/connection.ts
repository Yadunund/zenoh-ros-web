// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The app's own session and ROS node, on the main thread: the ROS graph for the topic picker, and the
// clients behind the buttons. (The viewer and the image panel open their own sessions, in their Worker.)
// A router that is not up yet is retried until it is; an open session reconnects by itself.

import { Session, type ConnectionEvent } from "zenoh-ros-web/zenoh";
import { createNode, type Node } from "zenoh-ros-web/ros";

export type LinkState = "connecting" | "open" | "reconnecting" | "closed";

export interface LinkStatus {
  state: LinkState;
  /** The attempt number while reconnecting or retrying the first connection; 0 otherwise. */
  attempt: number;
}

const RETRY_MS = 2000;

export class Connection {
  private session: Session | null = null;
  private _node: Node | null = null;
  private _status: LinkStatus = { state: "connecting", attempt: 0 };
  private readonly listeners = new Set<(s: LinkStatus) => void>();
  private readonly nodeListeners = new Set<(node: Node) => void>();
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly url: string,
    private readonly nodeName = "viz_app",
  ) {}

  get node(): Node | null {
    return this._node;
  }

  get status(): LinkStatus {
    return this._status;
  }

  onStatus(listener: (s: LinkStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Calls `listener` with the node once the first connection is made (at once when it already is). */
  whenNode(listener: (node: Node) => void): void {
    if (this._node) listener(this._node);
    else this.nodeListeners.add(listener);
  }

  /** Starts connecting; resolves with the node at the first connection, never rejects. */
  start(): Promise<Node> {
    return new Promise((resolve) => {
      this.whenNode(resolve);
      void this.attempt(1);
    });
  }

  private set(status: LinkStatus): void {
    this._status = status;
    for (const l of this.listeners) l(status);
  }

  private async attempt(n: number): Promise<void> {
    if (this.closed) return;
    this.set({ state: "connecting", attempt: n === 1 ? 0 : n });
    try {
      const session = await Session.open(this.url);
      if (this.closed) {
        session.close();
        return;
      }
      this.session = session;
      session.onState((e) => this.onState(e));
      this._node = createNode(session, { name: this.nodeName });
      this.set({ state: "open", attempt: 0 });
      for (const l of this.nodeListeners) l(this._node);
      this.nodeListeners.clear();
    } catch {
      this.timer = setTimeout(() => void this.attempt(n + 1), RETRY_MS);
    }
  }

  private onState(e: ConnectionEvent): void {
    this.set({ state: e.state, attempt: e.state === "reconnecting" ? (e.attempt ?? 0) : 0 });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.session?.close();
  }
}
