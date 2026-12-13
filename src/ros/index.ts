// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** The name of this layer. */
export const ROS_LAYER = "ros" as const;

export { createNode, Node } from "./node.js";
export type { NodeOptions } from "./node.js";
export { createContext, sharedContext, RosContext } from "./context.js";
export type { RosContextOptions } from "./context.js";
export { RosPublisher } from "./publisher.js";
export type { PublisherOptions, Publishable } from "./publisher.js";
export { RosSubscription } from "./subscription.js";
export type { MessageHandler, MessageInfo, RawHandler, SubscriptionOptions } from "./subscription.js";
export { ServiceClient, ServiceError, ServiceTimeoutError, ServiceUnavailableError } from "./client.js";
export type { CallOptions, ClientOptions } from "./client.js";
export { Graph } from "./graph.js";
export type { GraphAction, GraphEndpoint, GraphEvent, GraphNode, GraphService, GraphTopic } from "./graph.js";
export { QoS } from "./qos.js";
export type { Duration, QosProfile } from "./qos.js";
export type { StandardActions, StandardMessages, StandardServices } from "./standard-types.js";
export { MessageConstants } from "./standard-types.js";
export { encodeAttachment, parseAttachment, ATTACHMENT_SIZE } from "./attachment.js";
export type { Attachment } from "./attachment.js";
export { ddsTypeName, rosTypeName, topicKeyexpr, expandName } from "./names.js";
export { entityKeyexpr, parseEntity, entityGid, makeEntity, domainTokens } from "./liveliness.js";
export type { Entity, EntityKind, NodeIdentity, TopicIdentity } from "./liveliness.js";
export { gidOf } from "./xxh3.js";
export { PublicationCache, subscribeWithHistory, type HistoryPublisher } from "./transient-local.js";
export {
  ActionClient,
  ActionGoalRejectedError,
  ActionServerUnavailableError,
  CancelCode,
  GoalHandle,
  GoalStatus,
  formatUuid,
  goalStatusName,
  isTerminalStatus,
  newGoalId,
  parseUuid,
} from "./action-client.js";
export type { ActionClientOptions, CancelResponse, GoalResult, GoalStatusEntry, SendGoalOptions } from "./action-client.js";
