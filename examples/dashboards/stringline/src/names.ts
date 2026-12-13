// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** A node name for people: the last part, with spaces. */
export const short = (node: string): string => node.slice(node.lastIndexOf("/") + 1).replaceAll("_", " ");
