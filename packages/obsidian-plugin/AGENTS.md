# Vault Obsidian Package Guidance

## Scope and role

This file extends the root `AGENTS.md` for `packages/obsidian-plugin/**`. Vault Obsidian
is the desktop-only Obsidian client for Engine-backed queries, chat, boards,
conversations, search, and model management.

Read `README.md` before changing transport, persistence orchestration, shared UI
composition, or build/install behavior. The README owns user-facing setup and the current
package map; this file keeps the critical client boundaries in context.

## Thin-client boundaries

- Engine remains authoritative for vault nodes, settings, models, conversations, boards,
  usage, and every governed mutation. Never write Engine SQLite from the plugin. Vault
  Markdown is written only in the root `AGENTS.md` exception, inside Obsidian so it works
  without Engine: task notes, made, edited and renamed; and on a note of any other type the
  vault defines, the fields its types' schemas define and nothing else (#869). All of it
  goes through one module, `src/tasks/task-writer.ts`: chips, their menus, the dialogs and
  "Convert line to task" call it and never Obsidian's file API themselves. The one edit of a
  note's text that is not a task's is the link `src/tasks/convert-line.ts` puts where a
  converted line was, in the editor the user is typing in. `test/writes.test.ts` fails on a
  vault write anywhere else. The writer judges the note as it is at the moment it writes
  (`NotATask`, `NotEditable`), so a chip or a dialog left open over a note that became
  something else changes nothing. Which fields those are is `editableFields`
  (`src/engine/note-types.ts`), the one place that says so for the menus, the dialog and the
  writer. Anything else that changes a note goes through Engine's tools; a second writer, or
  a wider write (the text, name or types of a note that is not a task, a page Engine writes),
  is a change to the root rule and the owner's to decide.
- Where a change is written follows what the surface reads (the owner's line, #840): what
  reads the note writes the note, what reads Engine writes through Engine. The editor (a chip
  in a note, in Live Preview or Reading view) and its side tools (the related-notes panel, the task
  dialog, "Convert line to task") read the notes and write them. "Edit fields" saves on the side
  it was opened from. A pane that shows Engine's
  data (Boards, chat, and any new one) writes through Engine: it takes its chips as
  `taskChips.throughEngine(engineNoteWriter(conn.call), …)` with its own vault map, never
  `taskChips` itself. That write reads the note from Engine, checks the file is the text Engine
  holds and still shows what the chip showed, and names the version and content hash it read,
  because `update-node` writes the whole note from what Engine holds.
  `test/writes.test.ts` holds both halves. A new surface gets its side from what it reads;
  a pane fed by Engine that writes Markdown is the owner's to decide.
- The plugin does not decide what data means. A task note it writes has to be complete,
  because Engine's watcher reads files and never writes them, so a rule about what a note
  holds (what a default's date token means, #842; what a status change does to a task's
  completed day, #841, in `src/tasks/task-writer.ts` and nowhere else) is applied here by
  importing the function Engine applies it with, from `@vault/contract`. Never write a second copy of an Engine rule
  in the plugin: add the rule to the contract package and have Engine use it too.
- `data.json` also holds the plugin's last read of Engine's vault map, type key, task kind's
  schema and types with their fields (`src/engine/last-known.ts`), so the vault's own names are in use before
  Engine answers and while it can't be reached. It is a copy: replaced whenever a read
  lands, dropped when the Engine address changes, never edited or treated as settings.
- Communicate with Engine and Curator only through their public HTTP/MCP surfaces. Never
  import source from either deployable package.
- Keep host-agnostic behavior in the existing shared packages. The plugin owns Obsidian
  lifecycle, commands, leaves/views, connection setup, host persistence orchestration,
  preview/navigation behavior, and the streaming-relay adapter.
- Preserve preview-first mutation behavior and Engine version/validation gates. Do not
  turn the plugin into a competing state store or validation authority.
- Engine tools win when Engine and Curator discovery returns the same tool name. Curator
  tools are available only when a Curator endpoint and scoped token are configured.

## Transport, models, and credentials

- MCP uses Obsidian's CORS-free buffered `requestUrl` with the existing Streamable HTTP
  session handling. Provider response bytes stream through Engine's allowlisted
  `/llm/stream` relay because `requestUrl` does not expose a renderer stream.
- Preserve the relay's HTTPS and host-allowlist protections. Do not add a renderer-side
  direct-fetch path that bypasses Engine transport controls.
- Provider keys and service tokens are local Obsidian connection data. Never log them,
  place them in messages or tool arguments, or persist them outside the established
  `data.json` settings path.
- Model and behavioral chat settings come from Engine's settings/model catalog. Keep
  connection details, local key availability, and the documented search preference in
  plugin settings; do not duplicate catalog policy in `data.json`.

## Package ownership

- `src/main.ts` owns plugin lifecycle and top-level registration.
- `src/engine/` owns MCP transport, typed clients, settings/catalog access, and active-doc
  scope.
- `src/chat/`, `src/boards/`, `src/search/`, and `src/models/` own their Obsidian host
  integrations; reusable logic belongs in the corresponding `@vault/*` package.
- `src/llm/` maps catalog models to the Engine streaming relay. It must not become a second
  model catalog or usage ledger.
- Tests live in `test/` and should mirror the affected source domain.

## Commands and validation

Run from the repository root.

- `npm run dev -w vault-obsidian` — start the esbuild watcher.
- `npm run build -w vault-obsidian` — build shared dependencies, typecheck the plugin, and
  emit the production bundle.
- `npm test -w vault-obsidian` — run the Vitest and React Testing Library suite.

Run focused tests first, then the package build and full package tests. Changes to MCP
envelopes, messages, generated parts, persisted board/conversation shapes, query
mutations, or shared CSS require the affected shared-package and Engine consumer tests
plus `npm run lint:deps`. Exercise lifecycle, command registration, navigation, and
renderer/CSS changes in Obsidian when unit coverage cannot prove the host integration.

## Generated files and review

Generated `main.js` is ignored and must not be committed. Never commit Obsidian
`data.json`, provider keys, service tokens, vault content, or installed-plugin copies.

Reviews must call out Engine/Curator contract effects, local credential handling,
persisted client-state changes, shared-package impact, and manual Obsidian verification.
Include screenshots for user-visible changes.
