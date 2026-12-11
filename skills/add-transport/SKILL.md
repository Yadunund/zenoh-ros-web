---
name: add-transport
description: Use when adding a transport to zenoh-ros-web (a Transport implementation for the library, or another link under the existing Zenoh session), or measuring a transport as a variant of the zenoh arm in the benchmark harness in bench/.
---

# Add a transport

- **A transport in the library**: something that implements `Transport` (`src/zenoh/transport.ts`), which is all the `ros` layer needs.
- **A transport in the benchmark**: a variant of the `zenoh` arm (`bench/src/arms/zenoh.ts`) that a page runs against a live router, measured on
  latency, CPU, drops and size (`docs/benchmarks.md`, "The zenoh arm").

## A. A transport for the library

How the existing one is structured:

- `src/zenoh/transport.ts`: the `Transport` interface and the types it uses (`Sample`, `IncomingQuery`, `QueryReply`, `Publisher`, `Declaration`,
  `LivelinessEvent`, `ConnectionState`/`ConnectionEvent`). Only these are visible to `src/ros`.
- `src/zenoh/session.ts`: `Session implements Transport`: a Zenoh 1.x client over a WebSocket link. `src/zenoh/messages.ts` is its wire codec,
  `src/zenoh/keyexpr.ts` the key-expression matching (`keyExprIncludes`, `keyExprIntersects`, exported for other transports).
- `src/zenoh/index.ts` is the public entry point (`zenoh-ros-web/zenoh`). `src/zenoh` imports nothing from `src/ros`, `src/viz` or three.

Steps:

1. **A different link under the same protocol** (for example a WebSocket-like object): pass `createSocket: (url) => LinkSocket` in `SessionOptions` to
   `Session.open`. `LinkSocket` is the part of the browser `WebSocket` the session uses. No new class is needed.
2. **A different protocol**: add `src/zenoh/<name>.ts` with a class that implements `Transport`, and export it (and its options) from `src/zenoh/index.ts`.
   Behaviour the `ros` layer relies on (read `docs/architecture.md`, "ROS layer", and the TSDoc of each member):
   - `Sample.payload` is delivered with `byteOffset % PAYLOAD_ALIGNMENT === PAYLOAD_ALIGNMENT_OFFSET` (use `alignedPayload` from `src/zenoh/session.ts`), so
     CDR arrays can be viewed in place; `Sample.attachment` carries rmw_zenoh's 33 bytes untouched.
   - `declareSubscriber` delivers every sample whose key matches (wildcards: `*`, `**`); `declareQueryable`/`get` carry service calls and the
     history queries of transient-local topics; `declareToken`/`livelinessGet`/`livelinessSubscribe` carry the graph. `livelinessSubscribe` with `history`
     reports the tokens alive now first.
   - `state`/`onState` report `connecting`, `open`, `reconnecting`, `closed`; declarations survive a reconnect.
   - `put` returns false when the link is down; `get` rejects when the link is lost before the query completes.
3. Tests: model on `test/ros/memory-transport.ts` (an in-process router and `MemoryTransport implements Transport`: run the `ros` layer tests, such as
   `test/ros/node.test.ts`, with your transport in its place), `test/zenoh/fake-router.ts` and `test/zenoh/session.test.ts` (a wire-level fake router),
   and `test/live/transport.test.ts` (a real `rmw_zenohd`: `pixi run test-live`, which needs the ROS environment and `pixi run bench-setup` for the publishers).
4. Check: `npm run typecheck`, `npm run lint`, `npx vitest run test/zenoh test/ros`, `npm run docs` (every exported symbol needs TSDoc), `pixi run precommit`
   (the Live tier runs when `src/zenoh` changed).
5. Document it in `docs/architecture.md` (the transport section) and `docs/usage.md`; docs say what it does and how to use it, not how it measured.

## B. A transport in the benchmark

The harness starts a private `rmw_zenohd` with a ws listener, the ROS publisher and a headless Chromium on a page, and records each stage
(`bench/src/arm.ts`, `bench/src/runner.ts`). A variant supplies the page.

1. `bench/pages/<page>.html` (copy `bench/pages/zenoh-ts.html`) and `bench/pages/<page>.ts` (copy `bench/pages/zenoh-ts.ts`): read the config with
   `parseConfig()`, create a `Recorder` (`bench/pages/common.ts`) and `recorder.install()`, open the session to `cfg.params.get("ws")`, subscribe to
   `0/<topic>/**` for each `cfg.streams`, call `recorder.record(...)` per sample, set `recorder.ready = true`.
2. `bench/src/pages.ts`: add the page to the `rollupOptions.input` of `buildPages`; a page that needs cross-origin isolation is listed in `isIsolated`.
3. `bench/src/arms/zenoh.ts`: add an entry to `TRANSPORTS`: `page`, `description`, `bundle` (the files the page loads for transport, sized for the record),
   `requirements`, `stages`, optional `query`, `declaresSubscriptionTokens`, `shm`, `toolchain`. The arm's name `zenoh:<variant>` follows from the key.
4. Run it (`run-benchmarks` skill): `pixi run bench transport-latency --arms zenoh:ts,zenoh:<variant>`; `pixi run bench-report` prints the tables.
A comparison arm that is not a Zenoh session (another bridge and viewer) is an `Arm` of its own: `docs/benchmarks.md`, "Adding an arm".
