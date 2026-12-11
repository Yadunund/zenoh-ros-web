---
name: run-benchmarks
description: Use when running, reading or extending the zenoh-ros-web benchmark harness in bench/: setting it up, running a scenario with chosen arms, reading the report and result files, adding an arm or a scenario, or adding a benchmark row for a new display or converter.
---

# Run and extend the benchmarks

Every performance statement about the library comes from this harness (`docs/principles.md`, "Measure before claiming"). Claims go in code comments, docs or
commit messages only after a scenario measured them. Numbers appear only in `docs/results.md`, each with the machine and the rerun command; other docs link there. Full reference: `docs/benchmarks.md`.
Benchmarks do not run in `pixi run precommit`; its tests cover only the pure functions of the harness (`test/bench`).

## Set up (once)

```
pixi run install                    # npm ci
pixi run -e bench bench-setup       # Chromium, rerun_ros_bridge, the rclcpp publishers, the wasm transports
```

`bench-setup` (`bench/scripts/setup.sh`) builds under `systemd-run --user --scope -p MemoryMax=...` and takes a long time. It needs network access for the
pinned clones in `bench/external/`. The Lichtblick arm needs `docker`; GIFs from `viz-screenshots` need `ffmpeg` on the PATH.
Everything it builds is under `bench/build/` and `bench/.browsers/` (gitignored). The `bench` environment is `pixi.toml`, `[feature.bench]`.

## Run

```
pixi run bench <scenario> [--arms a,b,arm:variant] [--duration seconds] [--allow-software]
                          [--scene nav2] [--rates 10,30,60] [--settle seconds] [--rows name,name]
pixi run bench-report [--all]
```

- `pixi run bench` with no scenario prints the usage and the scenario names. The scenario table (arms, defaults, durations) is in
  `docs/benchmarks.md`, "Running": `transport-latency`, `paint-latency`, `ui-contention`, `memory-soak`, `sustained-rate`, `stress`,
  `canary`, `layer-overhead`. The `stress` rows `wire-cloud-*` and `wire-depth-*` compare a depth camera raw and compressed (docs/benchmarks.md, "Compressed transports").
- Arms are written `arm` or `arm:variant` (`zenoh:ts`, `viz:worker`, `rerun:rate=31`); `--arms` replaces the scenario's default list.
- `--allow-software` accepts a software renderer; without it the scenarios that measure drawing refuse to run on one. Records state the renderer.
- Wrap long runs in a memory cap: `systemd-run --user --scope -q -p MemoryMax=12G pixi run bench <scenario> ...`.
- One run at a time: load on the machine changes the numbers (each record keeps the load average). Each run starts its own router on a free port, starts every
  process in its own process group and stops them by PID; a leak guard prints `leak guard: clean (...)` or names survivors and fails. Never stop processes by name
  pattern (`pkill -f`); stop by PID.
- The router and every ROS process use rmw_zenoh's default config; only locators are overridden through `ZENOH_CONFIG_OVERRIDE`, which the harness sets.

### Display and sensor rows

```
pixi run bench sustained-rate --arms viz:worker,viz:main                       # every display at 10, 30 and 60 Hz
pixi run bench sustained-rate --arms viz:worker --rates 30 --rows range,wrench # only the groups that hold these rows
pixi run bench sustained-rate --arms viz:worker --scene nav2                   # the Nav2-like scene at Nav2's rates
pixi run viz-screenshots --cases range --modes worker                          # a picture of a display
pixi run viz-smoke                                                             # viewer smoke test, no router
pixi run viz-tools                                                             # the three interaction tools
```

`viz-screenshots` writes `bench/out/media/<mode>/<case>.png` (and GIFs with `ffmpeg`); it fails on a console error or a picture identical to the
grid alone. A row of `sustained-rate` is `ok` when at most 1 % of messages drop and the publish-to-handler delay does not grow.

### Where results go

| What | Where |
|---|---|
| a run of a scenario | one JSONL line in `bench/results/<scenario>.jsonl` (machine, browser, versions, load, arm parameters, warnings) |
| `sustained-rate` | `bench/results/sustained/sustained-rate.jsonl` |
| process logs of each run | `bench/results/logs/<run>/` |
| pictures and clips | `bench/out/media/` |

All of `bench/results`, `bench/out` and `bench/build` are gitignored. `pixi run bench-report` prints the newest record of each scenario, arm and stream set;
`--all` prints every record. Do not copy numbers into docs, skills, comments or commit messages.

## Add a scenario row for a new converter or display

This is step 6 of the `add-converter` skill: a topic in `bench/publisher/src/scene_displays.hpp`, rebuilt with
`pixi run -e bench bash -c 'systemd-run --user --scope -q -p MemoryMax=16G setarch -R cmake --build bench/build/publisher --target scene_publisher'`,
a row in `SUSTAINED_DISPLAYS` (`bench/src/sustained.ts`), the name in `test/bench/sustained.test.ts`, the topic and case in `docs/benchmarks.md`, and a case in
`scripts/viz-screenshots.ts`. Run it with `--rows <name>`.

## Add an arm

A comparison arm is a module `bench/src/arms/<name>.ts` exporting an `Arm` (`bench/src/arm.ts`), registered in `bench/src/arms/index.ts` and listed in the
`defaultArms` of the scenarios it joins (`bench/src/scenarios.ts`); a page, when it needs one, goes in `bench/pages/` and in the inputs of
`bench/src/pages.ts`. Steps: `docs/benchmarks.md`, "Adding an arm".

## Add a scenario

Add a `Scenario` (name, description, `defaultDurationS`, `defaultArms`, `run`) to `bench/src/scenarios.ts`; `run` calls `executeRun` (`bench/src/runner.ts`) once per
arm and run, which owns the router, publisher, browser, sampler and record. Register it in `SCENARIOS`, add a row to the table in `docs/benchmarks.md`
and add the new numbers, with the machine and rerun command, to `docs/results.md`. Scenarios that need no arm set `codec: true` (see `layerOverhead`). Pure helpers get unit tests in `test/bench/`.
Records are appended with `appendRecord`; keep them on the shared record shape (`bench/src/record.ts`) so `bench-report` can print them, or add a table like
`sustainedTable` in `bench/src/sustained.ts` and call it from `report` in `bench/src/cli.ts`.

## Checks

`pixi run precommit` runs `test/bench` (pure functions: statistics, frame matching, record building, reports). `pixi run viz-smoke`, `viz-screenshots`,
`viz-tools` and `bench canary` are the browser-tier checks to run before a push that touches `src/viz` or `bench/`.
