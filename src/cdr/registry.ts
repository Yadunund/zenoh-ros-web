// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Message definitions by full name, with service and action composition the way ROS 2 generates it.

import {
  normalizeName,
  parseAction,
  parseMsg,
  parseSrv,
  splitName,
  type ArrayShape,
  type FieldDef,
  type MessageDef,
} from "./msg-parser.js";

/** The placeholder member ROS 2 gives a definition with no fields. */
export const EMPTY_MEMBER = "structure_needs_at_least_one_member";

/** What a registered name is: a message, a service or an action. */
export type InterfaceKind = "msg" | "srv" | "action";

/** The message types composed for a service. */
export interface ServiceTypes {
  /** The request message. */
  request: string;
  /** The response message. */
  response: string;
  /** The service event message. */
  event: string;
}

/** The message and service types composed for an action. */
export interface ActionTypes {
  /** The goal message. */
  goal: string;
  /** The result message. */
  result: string;
  /** The feedback message. */
  feedback: string;
  /** `<name>_SendGoal` and `<name>_GetResult` are services. */
  sendGoal: string;
  /** The `<name>_GetResult` service. */
  getResult: string;
  /** The feedback message published with the goal id. */
  feedbackMessage: string;
}

interface InterfaceEntry {
  kind: InterfaceKind;
  /** Members of the interface description (messages: its fields; services and actions: its parts). */
  fields: FieldDef[];
}

const NESTED = (type: string, name: string, array?: ArrayShape): FieldDef => {
  const f: FieldDef = { name, type, primitive: false };
  if (array) f.array = array;
  return f;
};
const PRIM = (type: string, name: string): FieldDef => ({ name, type, primitive: true });

/**
 * Definitions registered by full name (`pkg/msg/Name`, `pkg/srv/Name`, `pkg/action/Name`). A service
 * registers its `_Request`, `_Response` and `_Event` messages; an action registers its goal, result
 * and feedback, its `_SendGoal` and `_GetResult` services and its `_FeedbackMessage`.
 */
export class Registry {
  private readonly messages = new Map<string, MessageDef>();
  private readonly interfaces = new Map<string, InterfaceEntry>();

  /** Registers a message definition from .msg text. */
  addMessage(name: string, text: string): void {
    this.putMessage(parseMsg(text, normalizeName(name)));
  }

  /** Registers a service from .srv text. */
  addService(name: string, text: string): void {
    const full = normalizeName(name);
    const def = parseSrv(text, full);
    this.putService(full, def.request, def.response);
  }

  /** Registers an action from .action text. */
  addAction(name: string, text: string): void {
    const full = normalizeName(name);
    const def = parseAction(text, full);
    this.putMessage(def.goal);
    this.putMessage(def.result);
    this.putMessage(def.feedback);
    const uuid = "unique_identifier_msgs/msg/UUID";
    const sendGoalName = `${full}_SendGoal`;
    this.putService(
      sendGoalName,
      { name: `${sendGoalName}_Request`, fields: [NESTED(uuid, "goal_id"), NESTED(def.goal.name, "goal")], constants: [] },
      { name: `${sendGoalName}_Response`, fields: [PRIM("bool", "accepted"), NESTED("builtin_interfaces/msg/Time", "stamp")], constants: [] },
    );
    const getResultName = `${full}_GetResult`;
    this.putService(
      getResultName,
      { name: `${getResultName}_Request`, fields: [NESTED(uuid, "goal_id")], constants: [] },
      { name: `${getResultName}_Response`, fields: [PRIM("int8", "status"), NESTED(def.result.name, "result")], constants: [] },
    );
    this.putMessage({
      name: `${full}_FeedbackMessage`,
      fields: [NESTED(uuid, "goal_id"), NESTED(def.feedback.name, "feedback")],
      constants: [],
    });
    this.interfaces.set(full, {
      kind: "action",
      fields: [
        NESTED(def.goal.name, "goal"),
        NESTED(def.result.name, "result"),
        NESTED(def.feedback.name, "feedback"),
        NESTED(sendGoalName, "send_goal_service"),
        NESTED(getResultName, "get_result_service"),
        NESTED(`${full}_FeedbackMessage`, "feedback_message"),
      ],
    });
  }

  /**
   * Registers definitions keyed by full name; `pkg/msg/Name`, `pkg/srv/Name` and `pkg/action/Name`
   * hold the text of the respective file.
   */
  addDefinitions(definitions: Readonly<Record<string, string>>): void {
    for (const [name, text] of Object.entries(definitions)) {
      const { kind } = splitName(name);
      if (kind === "msg") this.addMessage(name, text);
      else if (kind === "srv") this.addService(name, text);
      else if (kind === "action") this.addAction(name, text);
      else throw new Error(`unknown interface kind "${kind}" in ${name}`);
    }
  }

  private putMessage(def: MessageDef): void {
    const fields = def.fields.length === 0 ? [PRIM("uint8", EMPTY_MEMBER)] : def.fields;
    this.messages.set(def.name, { ...def, fields });
    this.interfaces.set(def.name, { kind: "msg", fields });
  }

  private putService(name: string, request: MessageDef, response: MessageDef): void {
    this.putMessage(request);
    this.putMessage(response);
    const event: MessageDef = {
      name: `${name}_Event`,
      fields: [
        NESTED("service_msgs/msg/ServiceEventInfo", "info"),
        NESTED(request.name, "request", { kind: "bounded", size: 1 }),
        NESTED(response.name, "response", { kind: "bounded", size: 1 }),
      ],
      constants: [],
    };
    this.messages.set(event.name, event);
    this.interfaces.set(event.name, { kind: "msg", fields: event.fields });
    this.interfaces.set(name, {
      kind: "srv",
      fields: [NESTED(request.name, "request_message"), NESTED(response.name, "response_message"), NESTED(event.name, "event_message")],
    });
  }

  /** True when a message, service or action of that name is registered. */
  has(name: string): boolean {
    return this.interfaces.has(normalizeName(name));
  }

  /** The serializable message type (`pkg/msg/Name`, and the parts of services and actions). */
  message(name: string): MessageDef {
    const def = this.messages.get(normalizeName(name));
    if (!def) throw new Error(`unknown message type "${name}"`);
    return def;
  }

  /** True when a serializable message of that name is registered, including the parts of services and actions. */
  hasMessage(name: string): boolean {
    return this.messages.has(normalizeName(name));
  }

  /** Full names of every registered interface (messages, services and actions) in sorted order. */
  names(): string[] {
    return [...this.interfaces.keys()].sort();
  }

  /** What a registered name is: a message (including the parts composed for services and actions), a service or an action. */
  kind(name: string): InterfaceKind {
    const e = this.interfaces.get(normalizeName(name));
    if (!e) throw new Error(`unknown interface "${name}"`);
    return e.kind;
  }

  /** Members of an interface description: fields of a message, the parts of a service or action. */
  members(name: string): FieldDef[] {
    const e = this.interfaces.get(normalizeName(name));
    if (!e) throw new Error(`unknown interface "${name}"`);
    return e.fields;
  }

  /** The names of the messages a service name stands for. */
  service(name: string): ServiceTypes {
    const full = normalizeName(name);
    if (this.interfaces.get(full)?.kind !== "srv") throw new Error(`"${name}" is not a service`);
    return { request: `${full}_Request`, response: `${full}_Response`, event: `${full}_Event` };
  }

  /** The names of the messages and services an action name stands for. */
  action(name: string): ActionTypes {
    const full = normalizeName(name);
    if (this.interfaces.get(full)?.kind !== "action") throw new Error(`"${name}" is not an action`);
    return {
      goal: `${full}_Goal`,
      result: `${full}_Result`,
      feedback: `${full}_Feedback`,
      sendGoal: `${full}_SendGoal`,
      getResult: `${full}_GetResult`,
      feedbackMessage: `${full}_FeedbackMessage`,
    };
  }
}
