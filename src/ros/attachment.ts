// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// rmw_zenoh's 33-byte attachment (attachment_helpers.cpp): zenoh-ext serialization of
// int64 sequence number, int64 source timestamp (ns since the epoch) and the 16-byte GID as an
// array (a one-byte length, 16, then the bytes).

/** Size of an rmw_zenoh attachment in bytes. */
export const ATTACHMENT_SIZE = 33;
export const GID_SIZE = 16;

/** What an rmw_zenoh attachment carries. */
export interface Attachment {
  /** The publisher's sequence number of the sample, from 1. */
  sequence: bigint;
  /** Nanoseconds since the Unix epoch. */
  timestampNs: bigint;
  /** The publisher's 16-byte GID. */
  gid: Uint8Array;
}

/** Encodes an rmw_zenoh attachment of `ATTACHMENT_SIZE` bytes. */
export function encodeAttachment(sequence: bigint, timestampNs: bigint, gid: Uint8Array): Uint8Array {
  const out = new Uint8Array(ATTACHMENT_SIZE);
  const dv = new DataView(out.buffer);
  dv.setBigInt64(0, sequence, true);
  dv.setBigInt64(8, timestampNs, true);
  out[16] = GID_SIZE;
  out.set(gid.subarray(0, GID_SIZE), 17);
  return out;
}

/** Parses an attachment; undefined when it is missing or not in rmw_zenoh's form. */
export function parseAttachment(bytes: Uint8Array | undefined): Attachment | undefined {
  if (!bytes || bytes.byteLength < ATTACHMENT_SIZE || bytes[16] !== GID_SIZE) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { sequence: dv.getBigInt64(0, true), timestampNs: dv.getBigInt64(8, true), gid: bytes.subarray(17, 17 + GID_SIZE) };
}

/** The current time in nanoseconds since the epoch. */
export function nowNs(): bigint {
  const ms = typeof performance !== "undefined" && performance.timeOrigin ? performance.timeOrigin + performance.now() : Date.now();
  return BigInt(Math.round(ms * 1e6));
}

export function gidHex(gid: Uint8Array): string {
  return Array.from(gid, (b) => b.toString(16).padStart(2, "0")).join("");
}
