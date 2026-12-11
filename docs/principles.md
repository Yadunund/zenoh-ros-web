# Principles

The design rules of zenoh-ros-web and why each exists. They bind people and coding agents alike;
[architecture.md](architecture.md) describes the resulting design.

## Constraints

- One npm package with subpath exports per layer; the only runtime dependency is `three`.
- Apache-2.0; dependencies need a compatible permissive licence.
- Target: ROS 2 Lyrical's rmw_zenoh (0.10.6, Zenoh 1.10.1) on its default configuration.
- Nothing in the repository is specific to an application that uses it.

## Connection

**No bridge process.** The page speaks Zenoh over WebSocket to the stock `rmw_zenohd` and joins the ROS graph as any
rmw_zenoh node does. A bridge adds a process, a hop, a copy of every message and a second model of the graph.

**Stock rmw_zenoh, default config.** Only locators are overridden (`ZENOH_CONFIG_OVERRIDE`), so the library works
against an existing robot. Where the defaults cause trouble (large samples, congestion), the client handles it or
[ROADMAP.md](../ROADMAP.md) records it.

**Our own Zenoh client behind `Transport`.** The `ros` layer talks to a `Transport` interface, so another wire needs no
change to `ros` or `viz`. The shipped implementation is a TypeScript client of the Zenoh 1.x protocol (`src/zenoh`)
with no WebAssembly and no cross-origin isolation, handing samples to the `ros` layer as views of the received buffer.

## Evidence

**Measure before claiming.** A performance statement in code, docs or commit messages needs a measurement from the
harness that anyone can rerun (`pixi run bench <scenario>`); without one it is not written down.
Numbers live only in [results.md](results.md), each with its machine and rerun command.

## Data path

**No base64, JSON or re-serialisation.** A message goes from the WebSocket frame to the GPU without being re-encoded:
the Zenoh layer slices payloads as views at a fixed alignment, the CDR layer exposes large arrays (clouds, images,
maps, scans) as typed-array views of the received buffer, and displays upload those views.

## Structure

**Layered subpath exports.** `cdr`, `zenoh`, `ros` and `viz` each work alone and depend only on the layers below. Only
`viz` imports `three`; `viz/tf` does not, so panels, forms, charts and Node tools pay for no renderer
(`test/viz/layering.test.ts` checks it).

**One block per RViz display type, framework-agnostic.** A display attaches to a scene the caller owns or to the
provided viewer, with no global state and no required UI, so it works in vanilla code, React, Vue or Svelte. Users
register their own definitions, converters and displays without forking. `apps/viz` and `examples/react` use only the
public exports, which keeps them sufficient.

**Main-thread and Worker modes.** In Worker mode the Worker owns the canvas, session, decoding, TF and rendering, so
heavy streams do not contend with the page. Main-thread mode serves callers with their own scene, camera or renderer,
and browsers without the APIs; `auto` falls back to it.

**On-demand rendering.** A frame is drawn only after something changed: data, TF under a display, the camera, a resize.

## Repository

**Application-agnostic.** Applications depend on the library, never the reverse; nothing here names one.

**Comments state the present.** A comment gives the constraint or reason that holds now, never history.

**Docs say what and how, never status.** Results live in [results.md](results.md), not in other documents.

**Licence header in every source file.** `// Copyright 2026 Yadunund Vijay` and `// SPDX-License-Identifier: Apache-2.0`.

**Agent-ready.** [AGENTS.md](../AGENTS.md) routes an agent to the right [skill](../skills/README.md),
[llms.txt](../llms.txt) indexes the docs, and every export carries TSDoc, so an agent builds an app or extends the
library from the repository alone.
