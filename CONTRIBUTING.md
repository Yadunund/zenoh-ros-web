# Contributing

## Setup

The pixi environment provides Node and ROS 2 Lyrical for development and tests; library users do not need it.

```
pixi run install        # npm ci
pixi run install-hooks  # once per clone
pixi run router         # dev rmw_zenohd on tcp/127.0.0.1:7491 and ws/127.0.0.1:7492
```

Read [docs/principles.md](docs/principles.md), then "Repository map" in [docs/architecture.md](docs/architecture.md).
The rules every change follows are in [AGENTS.md](AGENTS.md), "Rules".

## The commit checks

The pre-commit hook runs `pixi run precommit` on the staged content: typecheck, lint, unit tests, the API docs build
(it fails on an export without TSDoc), the Live tier when `src/zenoh`, `src/ros` or `test/live` changed, and the app tier
when `apps/viz` or `src` changed. Fix failures; never bypass the hook.

## Test tiers

| Tier | What | Run |
|---|---|---|
| Unit | codecs against captured fixtures, type hashes, the transport against a fake router, the ROS layer against an in-memory transport, TF, displays | `pixi run test` |
| Live | a private `rmw_zenohd` with ROS demo nodes (`test/live`) | `pixi run test-live` |
| App | `apps/viz`: typecheck, lint, tests, and `pixi run -e viz viz-e2e` against a simulation | `tools/app-tier.sh`; [apps/viz/README.md](apps/viz/README.md) |
| Browser | headless Chromium: `viz-smoke`, `viz-screenshots` (one image per display and mode), `viz-tools` | `pixi run <task>`, before pushing a change to `src/viz` |

CI (`.github/workflows/ci.yml`) runs the unit, Live and app tiers and the library build on every push to `main` and every
pull request; there a missing ROS installation fails the Live tier instead of skipping it.

## Benchmarks

A performance claim needs a scenario that measures it ([docs/benchmarks.md](docs/benchmarks.md),
[run-benchmarks skill](skills/run-benchmarks/SKILL.md)).
Numbers appear only in [docs/results.md](docs/results.md), each with the machine and the rerun command.

## Extending

- A display for a message type: [add-converter](skills/add-converter/SKILL.md).
- Message definitions at runtime or a bundled package: [add-message-definitions](skills/add-message-definitions/SKILL.md).
- A `Transport`: [add-transport](skills/add-transport/SKILL.md).
- A benchmark scenario or arm: [run-benchmarks](skills/run-benchmarks/SKILL.md).

## Licence

Contributions are licensed under Apache-2.0, see [LICENSE](LICENSE).
