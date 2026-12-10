// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** The base class of the errors of TF lookups. */
export class TfError extends Error {
  /** Creates the error with a message; the name is the class's name. */
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** A frame the lookup names has never been seen. */
export class TfFrameNotFoundError extends TfError {
  /** Records the frame that was not found. */
  constructor(
    /** The frame that was never seen. */
    readonly frame: string,
  ) {
    super(`frame "${frame}" does not exist`);
  }
}

/** The two frames are in different trees, or the walk to the root of the tree looped. */
export class TfNotConnectedError extends TfError {
  /** Records the two frames and why they are not connected. */
  constructor(
    /** The target frame of the lookup. */
    readonly target: string,
    /** The source frame of the lookup. */
    readonly source: string,
    reason = "no common ancestor",
  ) {
    super(`frames "${target}" and "${source}" are not connected: ${reason}`);
  }
}

/** The requested time lies outside the history of an edge on the path. */
export class TfExtrapolationError extends TfError {
  /** Records the frame whose history is too short and the time asked for. */
  constructor(
    /** The frame whose edge has no data at the requested time. */
    readonly frame: string,
    /** The time asked for, in seconds. */
    readonly requested: number,
    /** The oldest time the edge's history covers, in seconds. */
    readonly oldest: number,
    /** The newest time the edge's history covers, in seconds. */
    readonly newest: number,
  ) {
    super(
      `cannot look up "${frame}" at ${requested}: its history covers [${oldest}, ${newest}] (${requested < oldest ? "past" : "future"} extrapolation)`,
    );
  }
}
