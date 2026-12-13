# @vault/mcp-app

The MCP App UIs the Engine serves with a tool result, for hosts that render them (claude.ai, Claude
Desktop). Each app is a folder of `src/` built into one self-contained HTML file,
`dist/<app>/index.html` (`npm run build -w @vault/mcp-app`), which the Engine reads at start through
this package's `exports` and serves as a `ui://vault-engine/<app>` resource
(`packages/engine/src/mcp/ui/`). A host shows it next to the tool's plain-text answer; hosts that
don't render MCP Apps get only the answer.

Each app is glue around `@vault/viz-ui` and `@vault/query-core`: it binds the ext-apps `App`'s
`callServerTool` as the `CallFn` the viz client uses, so the iframe calls Engine tools like any MCP
client. It never imports the Engine, the Curator or the plugin (dependency-cruiser rule
`mcp-app-is-client`).

| App | Tool | Resource |
| --- | --- | --- |
| `query-nodes` | `query-nodes` | `ui://vault-engine/query-nodes` |
| `edit-note` | `edit-note` | `ui://vault-engine/edit-note` |

`src/shared/` holds what every app uses: the host connection (`host.ts`) and the host's theme
mapped onto viz-ui's tokens (`tokens.css`).

Design: the 2026-07-27 query-nodes spec in `docs/superpowers/specs/`, which set the move to this
package for when a second tool gets an app UI (#802).
