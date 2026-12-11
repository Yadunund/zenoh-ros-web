// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The displays of the viz arm. `counter-image` draws the image stream as one full-viewport quad, so
// the colour the publisher encodes (the frame counter) fills the screen and the screencast ruler
// can read it. `joint-state-sink` subscribes to joint states and decodes them. They live in the benchmark, not the library. The pixel data
// of the image goes to the GPU as it arrived: the rgb8 rows are
// uploaded as a single-channel texture three times as wide as the image, and the fragment shader
// picks the three bytes of a pixel, so there is no CPU conversion.

import { DataTexture, Group, Mesh, NearestFilter, PlaneGeometry, RedFormat, ShaderMaterial, UnsignedByteType } from "three";
import { createDefaultRegistry, type Converter, type DisplayRegistry } from "../../src/viz/index.js";

interface ImageMessage {
  width: number;
  height: number;
  encoding: string;
  data: Uint8Array;
}

interface State {
  texture: DataTexture | null;
  staging: Uint8Array | null;
  width: number;
  height: number;
}

const states = new WeakMap<Mesh, State>();

const VERTEX = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
const FRAGMENT = `
uniform sampler2D map;
uniform vec2 size;
varying vec2 vUv;
void main() {
  ivec2 p = clamp(ivec2(vUv * size), ivec2(0), ivec2(size) - 1);
  float r = texelFetch(map, ivec2(p.x * 3, p.y), 0).r;
  float g = texelFetch(map, ivec2(p.x * 3 + 1, p.y), 0).r;
  float b = texelFetch(map, ivec2(p.x * 3 + 2, p.y), 0).r;
  gl_FragColor = vec4(r, g, b, 1.0);
}`;

export const counterImage: Converter<ImageMessage, Mesh, Record<string, unknown>> = {
  messageType: "sensor_msgs/msg/Image",
  create() {
    const material = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { map: { value: null }, size: { value: [1, 1] } }, depthTest: false, depthWrite: false, transparent: true });
    const mesh = new Mesh(new PlaneGeometry(2, 2), material);
    mesh.frustumCulled = false;
    // Drawn after every translucent display (the Nav2 displays behind it), so the counter colour is what the screen shows.
    mesh.renderOrder = 1000;
    states.set(mesh, { texture: null, staging: null, width: 0, height: 0 });
    return mesh;
  },
  update(mesh, msg) {
    const state = states.get(mesh) as State;
    if (msg.encoding !== "rgb8") throw new Error(`unsupported encoding ${msg.encoding}`);
    const bytes = msg.width * msg.height * 3;
    if (!state.texture || !state.staging || state.width !== msg.width || state.height !== msg.height) {
      state.texture?.dispose();
      state.staging = new Uint8Array(bytes);
      const texture = new DataTexture(state.staging, msg.width * 3, msg.height, RedFormat, UnsignedByteType);
      texture.unpackAlignment = 1;
      texture.minFilter = NearestFilter;
      texture.magFilter = NearestFilter;
      texture.generateMipmaps = false;
      state.texture = texture;
      state.width = msg.width;
      state.height = msg.height;
      const material = mesh.material as ShaderMaterial;
      material.uniforms["map"] = { value: texture };
      material.uniforms["size"] = { value: [msg.width, msg.height] };
    }
    // The message's array is a view of the received buffer; the staging array is the texture's own.
    state.staging.set(msg.data.subarray(0, bytes));
    (state.texture as DataTexture).needsUpdate = true;
  },
  frameOf: () => null,
};

interface JointStateMessage {
  position: ArrayLike<number>;
  velocity: ArrayLike<number>;
}

/** Reads every joint position and velocity of each message, so the decoded arrays are used the way a robot model would use them. */
export const jointStateSink: Converter<JointStateMessage, Group, Record<string, unknown>> = {
  messageType: "sensor_msgs/msg/JointState",
  create: () => new Group(),
  update(group, msg) {
    let sum = 0;
    for (let i = 0; i < msg.position.length; i++) sum += (msg.position[i] as number) + (msg.velocity[i] ?? 0);
    group.userData["sum"] = sum;
  },
  frameOf: () => null,
};

/** The registry of the viz arm: the built-in displays, `counter-image` and `joint-state-sink`. */
export function benchRegistry(): DisplayRegistry {
  return createDefaultRegistry().registerConverter("counter-image", counterImage).registerConverter("joint-state-sink", jointStateSink);
}

/** Adds the benchmark's displays to a registry (the Worker entry module's setup). */
export function registerBenchDisplays(registry: DisplayRegistry): void {
  registry.registerConverter("counter-image", counterImage).registerConverter("joint-state-sink", jointStateSink);
}
