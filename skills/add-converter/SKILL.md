---
name: add-converter
description: Use when adding a display or converter for a ROS message type to the zenoh-ros-web viewer (src/viz): writing the Converter, registering it, testing it in test/viz, and adding its screenshot case and its sustained-rate benchmark row.
---

# Add a converter (a display for one message type)

A `Converter` turns decoded messages of one type into updates of a three.js object. Registering it also registers a display
type of the same name that subscribes to a topic, places the object through TF and handles the lifecycle (`TopicDisplay`,
`src/viz/topic-display.ts`). A display that needs more than one topic or its own subscription logic extends `ObjectDisplay`
(`src/viz/object-display.ts`) and is registered with `registerDisplay` (examples: `MapDisplay`, `ScalarDisplay`).

Set up a fresh checkout once: `pixi run install` (a fresh checkout has no `node_modules`, so `npm run ...` fails before that). Edit, then run `npm run typecheck`, `npm run lint`,
`npx vitest run test/viz`, `npm run docs`. The commit checks are `pixi run precommit` (also runs the whole test suite and the docs build).

## 1. Check the message type is bundled

```
grep -n '"sensor_msgs/msg/MagneticField"' src/cdr/standard-definitions.ts src/ros/standard-types.ts
```

Found: continue. Not found: do the `add-message-definitions` skill first. Read the fields in `src/ros/standard-types.ts`
(`StandardMessages["pkg/msg/Name"]`; int64 is `bigint`, numeric arrays are typed arrays).

## 2. Write the converter

Put it in an existing file of `src/viz/builtin/` if the family fits (`sensors.ts`: stamped single values and vectors;
`poses.ts`; `lines.ts`; `scalars.ts`: text sprites) or in a new `src/viz/builtin/<name>.ts`. Start the file with
```
// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0
```
The interface (`src/viz/registry.ts`):

```ts
export interface Converter<M, O extends Object3D, Opt> {
  readonly messageType: string;                       // "pkg/msg/Name"
  readonly qos?: QosProfile;                          // QoS.sensorData for sensor streams; default QoS.default
  create(options: Opt, context: DisplayContext): O;   // once, when attached
  update(object: O, message: M, context: DisplayContext): void;   // per message, in place
  frameOf?(message: M): { frameId: string; stampS: number } | null;  // default: header.frame_id and header.stamp
  setOptions?(object: O, options: Opt): void;         // options merged with earlier ones
  dispose?(object: O): void;                          // what disposeObject does not free
  // Optional: everyMessage(object) (true while every message must be converted, for a history or an accumulation; otherwise only the newest
  // message per frame is), placesItself(object) (the object keeps its content in the fixed frame, as a display with a `decay` does), onFrame(object, frame, context)
  // (time or fixed-frame changes), and describePick(object, intersection), pickRay(object, ray, threshold), pickBox(object, query) (what a pick reports).
}
```

Pick the closest existing converter in `src/viz/builtin/sensors.ts` and copy its shape: a cone or sphere (`rangeConverter`, `pointStampedConverter`);
two arrows (the private `arrowConverter` behind `wrenchConverter`, `twistConverter`, `accelConverter`: it is fixed to a linear and an angular part);
a single vector arrow with its own options (`imuConverter`, which uses one `VectorArrows` arrow). Text as a `Converter`: create a `Sprite` and take its
texture from a `TextCache` (`src/viz/builtin/text.ts`: `cache.get(text, color)` returns `{ texture, aspect }` or null when the runtime cannot draw text; the cache
shares textures by string and colour, so set `sprite.material.map` and scale the sprite by `aspect` on each message and call `cache.dispose()` in `dispose`). For many labels, use one `GlyphText` (`src/viz/builtin/glyph-text.ts`): `begin()`, `add(text, x, y, z, height, r, g, b, a)` per label, `commit()`, and `dispose()` in `dispose`; all labels are one draw call from the shared glyph atlas.
`scalars.ts` draws text with its own canvas inside an `ObjectDisplay` subclass, not a `Converter`. Put a pure formatting function next to the converter, export it and unit-test it. A type that does not fit
these gets its own converter in the same file. Rules that the existing converters follow:

- Keep per-display state in a `WeakMap<Object3D, State>` keyed by the object `create` returns; delete the entry in `dispose`.
- `update` reuses buffers and objects; it does not allocate per message when the size is unchanged.
- `update` runs at the next drawn frame on the newest message (or on arrival for every message with `everyMessage`); a converter that keeps
  something from each message must return true from `everyMessage`, or messages between frames never reach it.
- Typed arrays in a heavy message are views of the received buffer: do not write to them, and hand them to the GPU or copy before
  `update` returns (see `src/viz/builtin/point-cloud.ts`).
- A message without `header` needs `frameOf`; a message with a header is placed by `header.frame_id`/`header.stamp` and the display's
  `frame` option overrides it.
- Building blocks: `VectorArrows` (`vector-arrows.ts`: arrows for vectors), `InstancedShape`/`unitGeometry` (`instances.ts`),
  `createShadedMaterial`/`setShadedStyle` (`shaded-material.ts`), `PoseGlyphs`, `ThickLines`, `TextCache` (`text.ts`), `setAttribute` (`src/viz/gpu.ts`).
- Defaults and units: choose defaults that make a typical real value visible (a magnetic field is about 1e-5 tesla, so its arrow scale is large; document the unit and the scale).
- Options: an exported `interface <Name>Options` where every field is optional and documents its default (colours are `0xRRGGBB`, lengths metres). A display that draws coloured geometry takes `color` (or a named variant) and `alpha`, and applies a change in `setOptions` to the material (`setShadedStyle`, a uniform) without rebuilding geometry; a scalar mapped to colour takes a `Colormap` (`src/viz/colormap.ts`) as a 256 x 1 texture (`createColormapTexture`, `updateColormapTexture`).
- A display that the select tool should be able to describe implements `describePick` for geometry the raycaster reads (instanced solids, meshes), or `pickRay` and `pickBox` for points drawn from raw buffers (`point-cloud.ts`, `laser-scan.ts`); the details are a `PickDetails` variant in `src/viz/pick.ts`, which is plain data that crosses a Worker as is.
- Every exported symbol and every property of an exported interface needs a TSDoc comment: `npm run docs` fails on a missing one.
- Comments describe what the code does now; they never narrate changes.

Skeleton:

```ts
type Msg = StandardMessages["geometry_msgs/msg/Vector3Stamped"];
export interface VectorStampedOptions {
  /** Metres of arrow per unit of the vector. Default 1. */
  scale?: number;
}
/** An arrow from the origin of the message's frame along its vector. */
export const vectorStampedConverter: Converter<Msg, Group, VectorStampedOptions> = {
  messageType: "geometry_msgs/msg/Vector3Stamped",
  create(options) { /* build the Group, store state in the WeakMap */ },
  update(root, msg) { /* set the arrow from msg.vector */ },
  setOptions(root, options) { /* restyle, redraw the last message */ },
  dispose(root) { /* free, delete the WeakMap entry */ },
};
```

## 3. Register and export

1. `src/viz/builtin/index.ts` (three places: the import, the `registerConverter` call, the `export` lines, plus the doc comment above `createDefaultRegistry`): import the converter and its options type, add `.registerConverter("<display-name>", converter)` in
   `createDefaultRegistry`, add it to the `export { ... }` and `export type { ... }` lines, and add the name to the doc comment above
   `createDefaultRegistry`. The display name is kebab-case (`fluid-pressure`). The Worker mode uses the same registry.
   A message type that carries the converter's type in another form (a compressed transport) is taken with a third argument, a
   `TranscoderSelector` (`src/viz/transcoder.ts`): `(topic, options) => Transcoder | null`, where a `Transcoder` names the type to subscribe and
   decodes it (possibly asynchronously) into the converter's type. `point-cloud` uses it for point_cloud_transport (`pointCloudTranscoders`).
2. `src/viz/index.ts`: add the converter and its options type to the export lists (they sit next to `accelConverter` and `GridCellsOptions`).

## 4. Test

Add `test/viz/<name>.test.ts` (or extend `test/viz/sensors.test.ts`). Pattern:

```ts
const h = new DisplayHost({ fixedFrame: "map" });
const d = h.registry.create("<display-name>", { /* options */ }) as TopicDisplay;
h.add(d);
d.feed(message);                       // as if it had arrived on the topic
const object = (d as unknown as { object: Object3D }).object;   // inspect what the converter built
expect(d.frame).toBe("<frame_id of the message>");
h.dispose();
```

`message` is either a literal object of type `StandardMessages[...]` (enough for most converters, and the normal choice where ROS is not available; every field of the message must be present; give array fields their typed-array form, for example a
`float64[9]` covariance is a `Float64Array`) or a message captured off the wire from rclcpp:
`decode("<fixture name>")` of `test/viz/fixture-decode.ts` (fixtures are listed in `test/fixtures/cdr/manifest.json`; new ones are recorded
with `pixi run -e bench capture-fixtures --set all --only <name>`, see `docs/benchmarks.md`, "Regenerating bundled definitions and fixtures").
Test: the object after one message, the options (`d.setOptions`), a second message reusing the buffers, and `dispose`.
Also add the display name, in alphabetical position, to the list of registered types in `test/viz/viewer.test.ts` ("built-in displays are registered"; the list is `registry.types().sort()`), and the display to the header comments of the source and test files that enumerate the displays they cover.

## 5. App and docs

- `apps/viz/src/catalog.ts`: add `{ type, label, messageTypes: [msg("pkg", "Name")] }` so the app's display picker offers it.
  Check the app with `pixi run -e viz viz-check` (needs `pixi run -e viz viz-install` once).
- `docs/usage.md`: the display's line in "The built-in displays" (code sample and a bullet with its options).
- `docs/architecture.md`: the table of display types and messages, and the paragraph that describes what each display draws (search for a neighbouring display name such as `wrench`).
- `AGENTS.md`: the list of displays under `zenoh-ros-web/viz`.
- The comment of `createDefaultRegistry` (step 3). Docs describe what a display does and how to use it; they carry no results or status.

## 6. Screenshot case and benchmark row

A topic for the display must exist in the benchmark scene publisher. It is C++ (rclcpp) and is built by `bench-setup`.

1. `bench/publisher/src/scene_displays.hpp`: add `#include "pkg/msg/<name>.hpp"` and, in `add(Scene & s)`, a publisher on `p + "/<topic>"`
   (`p` is `/scene`) with a timer that publishes moving values:
   ```cpp
   auto pub = node->create_publisher<pkg::msg::Name>(p + "/<topic>", sensor);   // `reliable` or `sensor` QoS
   s.every(s.hz(10.0), [=]() {
       const double t = seconds() - t0;
       pkg::msg::Name m;
       m.header = header("map");          // a frame the scene has: map, odom, base_link, laser, camera, panda_link0
       m.<field> = ...;                   // values that move with t
       pub->publish(m);
     });
   ```
   `s.hz(10.0)` is the own rate in the `displays` scene and the common rate in the `sustained` scene. The message package is already linked
   in `bench/publisher/CMakeLists.txt` for `sensor_msgs`, `geometry_msgs`, `nav_msgs`; add `find_package` and a link entry for another.
   Rebuild just this binary: `pixi run -e bench bash -c 'systemd-run --user --scope -q -p MemoryMax=16G setarch -R cmake --build bench/build/publisher --target scene_publisher'`
   (after `pixi run -e bench bench-setup` has configured `bench/build/publisher`).
2. `scripts/viz-screenshots.ts`: add a case to the `CASES` list with `name`, `displays: [["<display-name>", { topic: "/scene/<topic>", ... }]]`,
   a `view` (`TOP`, `WIDE_ORBIT`, `CLOSE`) and optionally `gif: { seconds: 4 }`. Run
   `pixi run viz-screenshots --cases <name> --modes worker,main`; the pictures are `bench/out/media/<mode>/<name>.png`. Look at them.
3. `bench/src/sustained.ts`: add a row to `SUSTAINED_DISPLAYS` (a list of groups, each an array of rows measured together; a new display is a group of its own) after the sensor rows and before the two panel rows, which stay last:
   `[{ name: "<name>", type: "<display-name>", options: { topic: "/scene/<topic>" }, source: "display" }],`
4. `test/bench/sustained.test.ts`: add the row name to the list of names the scene must contain.
5. `docs/benchmarks.md`: add the topic to the scene tables ("The scene publisher") and the case to the sentence that lists the screenshot cases ("Screenshots").
6. Cheap checks that need no benchmark run: `npx vitest run test/bench/sustained.test.ts`, and, where the bench environment is built, the `cmake --build` line of step 1 (compiles the new publisher code).
7. Run the row (`run-benchmarks` skill): `pixi run bench sustained-rate --arms viz:worker,viz:main --rows <name> --rates 30`, then `pixi run bench-report`.

`paint-latency` measures an image stream (and, with `--scene nav2`, the Nav2 displays behind it); a converter has no row of its own there.
A display that belongs in the Nav2-like scene is added to `NAV2_DISPLAYS` in `bench/src/sustained.ts`, to the nav2 scene of
`bench/publisher/src/scene_publisher.cpp`, and to `bench/pages/viz.ts`; say so in the commit instead of doing it by default.

## Done when

`pixi run precommit` passes (typecheck, lint, all tests, docs build). It does not build the C++ publisher, run the screenshot case or run the
benchmark row, and it skips the app tier when `apps/viz` is not installed (`pixi run -e viz viz-install`, then `ZENOH_ROS_WEB_APP=1 pixi run precommit`
runs it, which checks the catalog entry). Run those separately where the environments exist, and say in the hand-off which of them were not run.
Docs and skills state what a thing does; benchmark numbers are never written into the repository.
