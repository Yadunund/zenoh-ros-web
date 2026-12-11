# Skills

Skills are folders that follow the agentskills format: a directory containing a `SKILL.md` whose
YAML frontmatter has a `name` and a `description` (when an agent should use the skill), followed by
instructions in Markdown.

```
skills/<name>/SKILL.md
---
name: <name>
description: <when an agent should use this skill>
---
```

| Skill | Use it to |
|---|---|
| [`use-zenoh-ros-web`](use-zenoh-ros-web/SKILL.md) | build an app on the library: router setup, session and node, topics, services, actions, the viewer in Worker or main mode, displays, tools, panels, React, the `apps/viz` configurations |
| [`add-converter`](add-converter/SKILL.md) | add a display for a message type: the `Converter`, registration, tests, screenshot case and `sustained-rate` row |
| [`add-message-definitions`](add-message-definitions/SKILL.md) | register message, service and action definitions at runtime, or bundle a package, and check type hashes |
| [`add-transport`](add-transport/SKILL.md) | add a `Transport` to the library and measure it against the WebSocket client |
| [`run-benchmarks`](run-benchmarks/SKILL.md) | set up and run the harness, read its results, add a scenario, an arm or a row |

The API reference is generated from the TSDoc of the public entry points: `npm run docs` writes `docs/api/index.html`.
