---
name: add-message-definitions
description: Use when the zenoh-ros-web library or an app needs a message, service or action type it does not bundle: registering definitions at runtime (as apps/viz does for nav2_msgs), adding a ROS package to the bundled set (bundle-defs, gen-types), and checking type hashes.
---

# Add message, service and action definitions

The library encodes and decodes messages from definition text, so no rosidl toolchain is needed. The bundled set is the standard
interfaces of the packages in `PACKAGES` (`scripts/bundle-defs.ts`: action_msgs, builtin_interfaces, diagnostic_msgs, example_interfaces,
geometry_msgs, map_msgs, nav_msgs, rcl_interfaces, rosgraph_msgs, sensor_msgs, service_msgs, shape_msgs, statistics_msgs, std_msgs,
tf2_msgs, unique_identifier_msgs, visualization_msgs). Check whether a type is bundled:

```
grep -n '"nav2_msgs/action/NavigateToPose"' src/cdr/standard-definitions.ts      # no match: not bundled
```

Two ways to add a type: register it at runtime in the app (step 1), or bundle its package into the library (step 2).

## 1. Register at runtime (an application's own types)

Definitions are the text of the `.msg`, `.srv` or `.action` file, with the field names, types, bounds and nested types exactly as ROS has them
(comments and blank lines are ignored). Register on the node's context before creating publishers, subscriptions or clients of the type:

```ts
node.context.registerMessage("my_pkg/msg/Status", "string label\nint64 count\nfloat32[3] gains");
node.context.registerService("my_pkg/srv/Reset", "bool hard\n---\nbool ok");
node.context.registerAction("nav2_msgs/action/Spin", spinActionText);       // goal --- result --- feedback
node.context.registerDefinitions({ "nav2_msgs/action/Spin": spinActionText, "my_pkg/msg/Status": "..." }); // the kind in the key picks the parser

const pub = node.createPublisher<{ label: string; count: bigint; gains: Float32Array }>("/status", "my_pkg/msg/Status");
const spin = node.createActionClient("/spin", "nav2_msgs/action/Spin");
```

- Names are `pkg/msg/Name`, `pkg/srv/Name`, `pkg/action/Name`. A service also defines `Name_Request`, `Name_Response`, `Name_Event`; an action
  defines its goal, result and feedback messages, `Name_SendGoal`, `Name_GetResult` and `Name_FeedbackMessage`. Nested types are written as
  in the file (`geometry_msgs/PoseStamped pose`) and must be bundled or registered too.
- Bounded fields (`string<=8`, `int32[<=4]`) are enforced when publishing and decoding. `int64` is `bigint`; numeric arrays are typed arrays.
- Without a node: `createContext(transport)` gives a context to call the same methods on, and `zenoh-ros-web/cdr` takes a `Registry`
  (`registry.addMessage`, `addService`, `addAction`, `addDefinitions`) for encoding and decoding with no transport.
- `apps/viz` does this from files: `apps/viz/src/interfaces.ts` fetches `interfaces/<pkg>/<kind>/<Name>.<kind>` for each name in the
  configuration's `interfaces` list (`apps/viz/public/interfaces/nav2_msgs/action/NavigateToPose.action` is an example) and calls
  `registerDefinitions`. To add a type to the app, add the file and the name; no code changes.
- Copy the definition text from the ROS installation: `<prefix>/share/<pkg>/<msg|srv|action>/<Name>.<kind>`
  (in this repository's environments `.pixi/envs/<env>/share`, e.g. `.pixi/envs/viz/share/nav2_msgs/action/NavigateToPose.action`).

### Type hashes

A publisher, subscription, client or action client declares the RIHS01 hash of its type in its liveliness token, computed from the
registered definition (`typeHash(registry, name)` of `zenoh-ros-web/cdr`, `node.context.types.hash(name)`). The data key expression is
`<domain>/<topic>/<dds type name>/<hash>`, so a definition that differs from ROS's in a field name, type, bound or nested type produces another hash and no match.
Check against the hash ROS recorded, in `<prefix>/share/<pkg>/<kind>/<Name>.json` (`type_hashes[].hash_string`), or against a live
endpoint: `node.graph.publishers("/topic")[0].typeHash` after `await node.graph.ready`.

```
npx tsx -e 'import { standardRegistry, typeHash } from "./src/cdr/index.ts"; const r = standardRegistry(); r.addMessage("my_pkg/msg/Status", "string label\nint64 count"); console.log(typeHash(r, "my_pkg/msg/Status"))'
```

## 2. Bundle a package into the library

1. Add the ROS package to the pixi environment (`pixi.toml`, `[dependencies]`, `ros-lyrical-<pkg-with-dashes> = "*"`) and `pixi install`.
2. Add the package name to `PACKAGES` in `scripts/bundle-defs.ts`.
3. `pixi run bundle-defs` rewrites `src/cdr/standard-definitions.ts` and `test/fixtures/cdr/type-hashes.json` from the installed interfaces.
4. `pixi run gen-types` rewrites `src/ros/standard-types.ts` (the TypeScript types `StandardMessages`, `StandardServices`, `StandardActions` and
   `MessageConstants`; `npm run gen-types` is the same). A test fails when it is stale.
5. `pixi run precommit`: `test/cdr/type-hash.test.ts` checks every bundled hash against the recorded one, `test/cdr/fixtures.test.ts` replays captured
   payloads, `test/ros/types.test.ts` checks the generated types, `npm run docs` checks the TSDoc.
6. Wire captures (optional): add the type to a fixture publisher under `bench/publisher/src/fixture_*.cpp` and record it with
   `pixi run -e bench capture-fixtures --set all --only <name>` (`docs/benchmarks.md`, "Regenerating bundled definitions and fixtures").
7. Mention the package in `docs/usage.md` and `AGENTS.md` where bundled interfaces are described.

Bundle only what the library itself needs (the displays and tools use standard types); application packages such as `nav2_msgs` are registered
at runtime by the application (step 1).
