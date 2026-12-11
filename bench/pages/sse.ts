// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Zenoh REST plugin's SSE stream: one EventSource per topic, each event a JSON object whose
// value is the base64 CDR payload. Per message: JSON.parse, atob, a byte copy, CDR decode, and for
// images a canvas draw.

import { decodeByType, rgb8ToRgba, stampMs, type Image } from "./cdr.js";
import { nowMs, parseConfig, Recorder, type PageStream } from "./common.js";

const cfg = parseConfig();
const recorder = new Recorder(cfg.mode);
recorder.install();

const rest = cfg.params.get("rest") ?? "";
const canvas = document.getElementById("c") as HTMLCanvasElement;
const ctx = canvas.getContext("2d");
let imageData: ImageData | null = null;

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function handle(stream: PageStream, data: string): void {
  const callbackMs = nowMs();
  const event = JSON.parse(data) as { value: string };
  const bytes = fromBase64(event.value);
  const stamp = stampMs(bytes);
  const msg = decodeByType(stream.type, bytes);
  const decodedMs = nowMs();
  let drawnMs = decodedMs;
  if (stream.type === "image" && ctx) {
    const img = msg as Image;
    if (!imageData || imageData.width !== img.width || imageData.height !== img.height) {
      canvas.width = img.width;
      canvas.height = img.height;
      imageData = ctx.createImageData(img.width, img.height);
    }
    rgb8ToRgba(img, imageData.data);
    ctx.putImageData(imageData, 0, 0);
    drawnMs = nowMs();
  }
  const seq = Number.parseInt(msg.header.frameId, 10);
  recorder.record(stream.topic, bytes.byteLength, seq, stamp, callbackMs, decodedMs, drawnMs);
}

let opened = 0;
for (const stream of cfg.streams) {
  const es = new EventSource(`${rest}/0/${stream.topic}/**`);
  es.onopen = () => {
    if (++opened === cfg.streams.length) recorder.ready = true;
  };
  es.onerror = () => {
    recorder.error = "EventSource error on " + stream.topic;
  };
  es.addEventListener("PUT", (ev) => {
    const data = (ev as MessageEvent<string>).data;
    if (cfg.delayMs > 0) setTimeout(() => handle(stream, data), cfg.delayMs);
    else handle(stream, data);
  });
}
