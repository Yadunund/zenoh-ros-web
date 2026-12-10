// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Instantiation of the decoders' WebAssembly modules (built by scripts/cloud-codecs/build.sh). Each
// module is a generated file that holds the module's bytes and is imported only when a message of
// its transport arrives, so the bytes are not part of the viewer's bundle until then. A module is
// standalone: its only imports are a heap-growth notice and three WASI calls of the C runtime's
// start-up, which are answered here. One instance per module and thread is shared by every display.

/** The exports both modules have: the heap and its allocator. */
interface WasmHeap {
  readonly memory: WebAssembly.Memory;
  malloc(size: number): number;
  free(pointer: number): void;
}

/** The exports of the zstd module (scripts/cloud-codecs/zstd_api.c). */
export interface ZstdExports extends WasmHeap {
  zrw_zstd_decompress(dst: number, capacity: number, src: number, size: number): bigint;
  zrw_zstd_content_size(src: number, size: number): bigint;
}

/** The exports of the draco module (scripts/cloud-codecs/draco_api.cc). */
export interface DracoExports extends WasmHeap {
  zrw_draco_decode(data: number, size: number): number;
  zrw_draco_num_attributes(): number;
  zrw_draco_attribute_bytes(index: number): number;
  zrw_draco_write(index: number, out: number, stride: number, offset: number): number;
  zrw_draco_release(): void;
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

async function instantiate<T>(base64: string): Promise<T> {
  let memory: WebAssembly.Memory | null = null;
  const imports = {
    env: { emscripten_notify_memory_growth: (): void => {} },
    wasi_snapshot_preview1: {
      proc_exit: (code: number): never => {
        throw new Error(`decoder module exited with ${code}`);
      },
      environ_sizes_get: (count: number, size: number): number => {
        const view = new DataView((memory as WebAssembly.Memory).buffer);
        view.setUint32(count, 0, true);
        view.setUint32(size, 0, true);
        return 0;
      },
      environ_get: (): number => 0,
    },
  };
  const { instance } = await WebAssembly.instantiate(bytesOf(base64), imports);
  const exports = instance.exports as unknown as WasmHeap & { _initialize?: () => void };
  memory = exports.memory;
  exports._initialize?.();
  return exports as unknown as T;
}

let zstd: Promise<ZstdExports> | null = null;
let draco: Promise<DracoExports> | null = null;

/** The zstd module, loaded and instantiated on the first call. */
export function loadZstd(): Promise<ZstdExports> {
  zstd ??= import("./zstd-wasm.js").then((m) => instantiate<ZstdExports>(m.WASM_BASE64));
  zstd.catch(() => (zstd = null));
  return zstd;
}

/** The draco module, loaded and instantiated on the first call. */
export function loadDraco(): Promise<DracoExports> {
  draco ??= import("./draco-wasm.js").then((m) => instantiate<DracoExports>(m.WASM_BASE64));
  draco.catch(() => (draco = null));
  return draco;
}

/** Copies `bytes` into the module's heap; returns the pointer, which the caller frees. */
export function copyIn(heap: WasmHeap, bytes: Uint8Array): number {
  const pointer = heap.malloc(Math.max(1, bytes.length));
  if (pointer === 0) throw new Error(`decoder module could not allocate ${bytes.length} bytes`);
  new Uint8Array(heap.memory.buffer, pointer, bytes.length).set(bytes);
  return pointer;
}
