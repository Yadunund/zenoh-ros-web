// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A transcoder lets a converter's display subscribe to another message type that carries the
// converter's type in another form (a compressed transport) and turns each message into the
// converter's type, possibly asynchronously, before the converter sees it.

/** Turns messages of `messageType` into the message type of a converter. */
export interface Transcoder<In = never, Out = unknown> {
  /** ROS type of the messages subscribed to, for example `point_cloud_interfaces/msg/CompressedPointCloud2`. */
  readonly messageType: string;
  /** The message in the converter's type. A rejected promise is reported as the display's error. */
  decode(message: In): Promise<Out> | Out;
}

/** The transcoder of a display's topic and options; null subscribes to the converter's own message type. */
export type TranscoderSelector = (topic: string, options: Record<string, unknown>) => Transcoder | null;

/** Counts of a `LatestDecoder`. */
export interface TranscodeCounts {
  /** Messages decoded. */
  decoded: number;
  /** Messages replaced by a newer one before they were decoded. */
  dropped: number;
  /** Messages whose decode failed. */
  failed: number;
}

/**
 * Runs a transcoder with one message in flight: a message that arrives while one is decoded waits,
 * and a newer one replaces it, so a decode slower than the topic drops messages instead of queueing
 * them. `Tag` travels with a message to its result.
 */
export class LatestDecoder<Tag> {
  /** Counts of the messages decoded, dropped and failed. */
  readonly counts: TranscodeCounts = { decoded: 0, dropped: 0, failed: 0 };
  private busy = false;
  private waiting: { message: unknown; tag: Tag } | null = null;
  private disposed = false;

  /** `onDecoded` receives each result with the tag of its message; `onError` each failure. */
  constructor(
    private readonly transcoder: Transcoder,
    private readonly onDecoded: (decoded: unknown, tag: Tag) => void,
    private readonly onError: (error: unknown) => void,
    /** Called when a waiting message starts decoding, to update its tag (the start of its handling). */
    private readonly onStart: (tag: Tag) => Tag = (tag) => tag,
  ) {}

  /** Decodes `message` now, or after the message in flight. */
  push(message: unknown, tag: Tag): void {
    if (this.disposed) return;
    if (this.busy) {
      if (this.waiting) this.counts.dropped++;
      this.waiting = { message, tag };
      return;
    }
    void this.run(message, tag);
  }

  private async run(message: unknown, tag: Tag): Promise<void> {
    this.busy = true;
    try {
      const decoded = await this.transcoder.decode(message as never);
      if (!this.disposed) {
        this.counts.decoded++;
        this.onDecoded(decoded, tag);
      }
    } catch (e) {
      this.counts.failed++;
      if (!this.disposed) this.onError(e);
    } finally {
      this.busy = false;
      const next = this.waiting;
      this.waiting = null;
      if (next && !this.disposed) void this.run(next.message, this.onStart(next.tag));
    }
  }

  /** Stops decoding; results that arrive later are dropped. */
  dispose(): void {
    this.disposed = true;
    this.waiting = null;
  }
}
