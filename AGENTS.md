# AGENTS.md

zenoh-ros-web is a TypeScript library for building ROS 2 apps in the browser: visualizers, dashboards, teleop and
robot UIs. The page talks to a stock `rmw_zenohd` over WebSocket; there is no bridge process.

## Pick the task

| Task | Read |
|---|---|
| Build an app with the library (topics, services, actions, the viewer, panels, Nav2, React, `apps/viz`) | [skills/use-zenoh-ros-web](skills/use-zenoh-ros-web/SKILL.md) |
| Draw a message type the library does not draw | [skills/add-converter](skills/add-converter/SKILL.md) |
| Use your own `.msg`/`.srv`/`.action` types | [skills/add-message-definitions](skills/add-message-definitions/SKILL.md) |
| Add a transport | [skills/add-transport](skills/add-transport/SKILL.md) |
| Run or extend the benchmarks | [skills/run-benchmarks](skills/run-benchmarks/SKILL.md) |
| Look up an API | `npm run docs` (writes `docs/api/index.html`), [docs/usage.md](docs/usage.md) |
| Find a file | [docs/architecture.md](docs/architecture.md), "Repository map" |

## Using the library

- `npm install github:Yadunund/zenoh-ros-web` (it builds itself on install); the only runtime dependency is `three`.
- The router is a stock `rmw_zenohd` with a `ws/` listen endpoint ([README](README.md#try-it-in-30-seconds)).
- Subpath exports: `/cdr` (codecs, definitions, type hashes), `/zenoh` (Zenoh client), `/ros` (nodes, topics, services,
  actions, graph), `/viz` (viewer, displays, panels, tools), `/viz/tf` (TF buffer, no three.js), `/nav2` (Nav2 panels).
  The package root re-exports them all.

## Developing the library

- Layout: one folder per layer in `src/`; only `src/viz` imports three. `test/` mirrors `src/`; `test/live/` runs against
  a real router. `apps/viz`, `examples/react` and `examples/dashboards` are separate packages built from the public exports.
- `bench/`: the benchmark harness ([docs/benchmarks.md](docs/benchmarks.md)).
- Commands (pixi is for development only): `pixi run install`, `install-hooks` (once per clone), `build`, `typecheck`,
  `lint`, `test`, `test-live`, `precommit`, `router` (`rmw_zenohd` on `tcp/127.0.0.1:7491` and `ws/127.0.0.1:7492`;
  processes under pixi connect to it). Browser tiers: `viz-smoke`, `viz-screenshots`, `viz-tools`, `-e bench viz-soak`.
  The app: `pixi run -e viz viz-install`, `viz-sim [nav2|arm]`, `viz-app`, `viz-e2e`, `viz-check`.
  Generated sources: `bundle-defs`, `-e viz bundle-nav2-defs`, `gen-types`, `-e bench build-cloud-codecs`.
- The pre-commit hook runs `pixi run precommit`: typecheck, lint, tests, the API docs build, the Live tier when
  `src/zenoh`, `src/ros` or `test/live` changed, and the app tier when `apps/viz` or `src` changed. Never bypass it.

## Rules

- Every source file starts with `// Copyright 2026 Yadunund Vijay` and `// SPDX-License-Identifier: Apache-2.0`.
- Every export of a public entry point has TSDoc; the docs build fails otherwise.
- Comments state the present code and its constraints, never its history.
- Nothing in the repository mentions or depends on an application that uses it.
- rmw_zenoh keeps its default config; only locators are overridden (`ZENOH_CONFIG_OVERRIDE`).
- No base64, JSON or re-serialization on the data path; large arrays stay views of the received buffer.
- Performance claims need a benchmark scenario that measures them (`pixi run bench <scenario>`). Numbers appear only in
  docs/results.md, each with the machine and the rerun command.
- Docs say what and how, never status or test results. Design rules and reasons: docs/principles.md.
