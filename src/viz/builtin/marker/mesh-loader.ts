// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Mesh resources of markers and robot models: fetched over HTTP, or taken from a marker's embedded
// mesh file, and parsed as STL, COLLADA (DAE), glTF/GLB or OBJ. A template (a group of meshes) is
// cached per URL and cloned per use, so the geometry is shared and freed with the loader. The
// COLLADA, glTF and OBJ loaders are three's (MIT licence) and are loaded as lazy chunks on first use.

import { BufferGeometry, Color, Group, Mesh, type Material, type Object3D, type Texture } from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { disposeObject } from "../../gpu.js";
import { createShadedMaterial } from "../shaded-material.js";
import { ensureDomParser } from "../robot/xml.js";

export type MeshFormat = "stl" | "gltf" | "glb" | "dae" | "obj" | "unknown";

export function formatOf(name: string, bytes?: Uint8Array): MeshFormat {
  const ext = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(name)?.[1]?.toLowerCase();
  if (ext === "stl") return "stl";
  if (ext === "glb") return "glb";
  if (ext === "gltf") return "gltf";
  if (ext === "dae") return "dae";
  if (ext === "obj") return "obj";
  if (bytes && bytes.length > 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) return "glb";
  return "unknown";
}

/** Where mesh resources are fetched from. */
export interface ResolveOptions {
  /** Where `package://pkg/path` resources are served: `<meshBaseUrl>/pkg/path`. */
  meshBaseUrl?: string | null;
  /** Where the files of one package are served: `<packageUrls[pkg]>/path` for `package://pkg/path`. Takes precedence over `meshBaseUrl`. */
  packageUrls?: Record<string, string> | null;
  /** The URL of the document that names the resource: a relative path is resolved against it. */
  documentUrl?: string | null;
}

/** The URL a mesh resource is fetched from; null when it cannot be (a `package://` or `file://` URI with no base URL). */
export function resolveMeshUrl(uri: string, options: ResolveOptions = {}): string | null {
  if (/^(https?:|data:|blob:)/i.test(uri)) return uri;
  const pkg = /^package:\/\/([^/]+)\/(.*)$/.exec(uri);
  if (pkg) {
    const own = options.packageUrls?.[pkg[1] as string];
    if (own) return `${own.replace(/\/+$/, "")}/${pkg[2]}`;
  }
  const base = options.meshBaseUrl;
  if (base) {
    const root = base.replace(/\/+$/, "");
    const bare = /^package:\/\/(.+)$/.exec(uri);
    if (bare) return `${root}/${bare[1]}`;
    const file = /^file:\/\/(.+)$/.exec(uri);
    if (file) return `${root}/${(file[1] as string).replace(/^\/+/, "")}`;
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(uri) && options.documentUrl) {
    try {
      return new URL(uri, options.documentUrl).href;
    } catch {
      return null;
    }
  }
  return null;
}

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

function shadedFromColor(color: Color | null, map: Texture | null = null): Material {
  return createShadedMaterial({ color: color ? color.getHex() : 0xcccccc, doubleSided: true, map });
}

/** A material's base-colour texture when its image has loaded (glTF waits for its textures; COLLADA loads them later, from paths a page cannot always resolve). */
function loadedMap(material: (Material & { map?: Texture | null }) | undefined): Texture | null {
  const image = material?.map?.image as { width?: number } | null | undefined;
  return material?.map && image && (image.width ?? 0) > 0 ? material.map : null;
}

/** Replaces the materials of a parsed object by shaded ones that keep each material's colour and loaded base-colour texture. Materials shared by several meshes stay shared. */
function simplify(root: Object3D): void {
  const replaced = new Map<Material, Material>();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    if (!mesh.geometry.getAttribute("normal")) mesh.geometry.computeVertexNormals();
    const original = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as (Material & { color?: Color; map?: Texture | null }) | undefined;
    let shaded = original ? replaced.get(original) : undefined;
    if (!shaded) {
      const map = mesh.geometry.getAttribute("uv") ? loadedMap(original) : null;
      shaded = shadedFromColor(original?.color ?? null, map);
      if (original) replaced.set(original, shaded);
    }
    mesh.material = shaded;
  });
  for (const [original, shaded] of replaced) {
    const kept = ((shaded as Material & { uniforms?: Record<string, { value: unknown }> }).uniforms?.["uMap"]?.value ?? null) as Texture | null;
    const o = original as Material & { map?: Texture | null };
    if (o.map && o.map !== kept) o.map.dispose();
    o.map = null;
    original.dispose();
  }
}

async function parse(format: MeshFormat, bytes: ArrayBuffer): Promise<Object3D> {
  if (format === "stl") {
    const geometry: BufferGeometry = new STLLoader().parse(bytes);
    const group = new Group();
    group.add(new Mesh(geometry, shadedFromColor(null)));
    return group;
  }
  if (format === "glb" || format === "gltf") {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const gltf = await new GLTFLoader().parseAsync(bytes, "");
    const scene = gltf.scene;
    simplify(scene);
    // glTF is y-up; markers are expressed in a z-up frame.
    const group = new Group();
    scene.rotation.x = Math.PI / 2;
    group.add(scene);
    return group;
  }
  if (format === "dae") {
    ensureDomParser();
    const { ColladaLoader } = await import("three/examples/jsm/loaders/ColladaLoader.js");
    const text = new TextDecoder().decode(bytes);
    // The loader reports a Z-up asset and its version on the console while parsing.
    const { warn, debug } = console;
    console.warn = console.debug = (): void => undefined;
    let result: { scene: Object3D } | null;
    try {
      result = new ColladaLoader().parse(text, "") as { scene: Object3D } | null;
    } finally {
      console.warn = warn;
      console.debug = debug;
    }
    if (!result) throw new Error("the COLLADA file could not be parsed");
    simplify(result.scene);
    // The loader yields a y-up scene (it turns a z-up asset into one); the scene here is z-up.
    const group = new Group();
    result.scene.rotation.x += Math.PI / 2;
    group.add(result.scene);
    return group;
  }
  if (format === "obj") {
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    const group = new OBJLoader().parse(new TextDecoder().decode(bytes));
    simplify(group);
    return group;
  }
  throw new Error(`mesh format "${format}" is not supported`);
}

/**
 * Loads and caches mesh templates. `load` resolves with the template of a URL (loaded once), and
 * `fromBytes` parses embedded data. `dispose` frees every template's GPU resources.
 */
export class MeshLoader {
  private readonly templates = new Map<string, Promise<Object3D>>();
  private readonly fetcher: Fetch;
  private disposed = false;

  /** Creates a loader; `fetcher` replaces the global `fetch`. */
  constructor(fetcher?: Fetch) {
    this.fetcher = fetcher ?? ((url) => (globalThis as unknown as { fetch: Fetch }).fetch(url));
  }

  /** Resolves with the template of the mesh at `url`, fetched once. `nameForFormat` names the file when the URL does not show its format. */
  load(url: string, nameForFormat = url): Promise<Object3D> {
    let t = this.templates.get(url);
    if (!t) {
      t = this.fetcher(url).then(async (r) => {
        if (!r.ok) throw new Error(`mesh ${url}: HTTP ${r.status}`);
        const bytes = await r.arrayBuffer();
        const format = formatOf(nameForFormat, new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength)));
        return parse(format, bytes);
      });
      this.templates.set(url, t);
    }
    return t;
  }

  /** Resolves with the template parsed from embedded data, cached under `key`; `name` shows the format. */
  fromBytes(key: string, name: string, bytes: Uint8Array): Promise<Object3D> {
    let t = this.templates.get(key);
    if (!t) {
      const copy = bytes.slice().buffer;
      t = parse(formatOf(name, bytes), copy);
      this.templates.set(key, t);
    }
    return t;
  }

  /** The number of distinct meshes requested. */
  get size(): number {
    return this.templates.size;
  }

  /** Frees the GPU resources of every template: the geometry, materials and textures of its meshes, lines and points. */
  dispose(): void {
    this.disposed = true;
    for (const p of this.templates.values()) {
      p.then((o) => disposeObject(o)).catch(() => undefined);
    }
    this.templates.clear();
  }

  /** True after `dispose`. */
  get isDisposed(): boolean {
    return this.disposed;
  }
}
