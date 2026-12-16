# Remembrancer for Obsidian

Remembrancer for Obsidian (`vault-obsidian`; older notes call it VEfO) is the desktop
client for [Engine](../engine/README.md). It adds Engine-backed search, live
query cards, boards, persistent conversations, and an MCP-powered chat surface to
Obsidian without creating a second copy of vault state.

The plugin is a thin client: nodes, boards, conversations, settings, memory, and usage
records remain in Engine. The plugin stores only connection details, local provider
keys, a search preference, its task switches, and a copy of the names it last read from
Engine (see [Task tools](#task-tools)) in Obsidian's `data.json`.

## What it does

| Surface | Capabilities |
| --- | --- |
| Remembrancer view | Run and edit live table, kanban, list, and calendar cards against the graph |
| Vault Chat | Stream model responses, call discovered Engine/Curator tools, inspect tool traces, choose models per conversation, and manage context chips |
| Boards | Boards hold several views (table, kanban, list, calendar, note, overview, and the Tally of usage and cost), shown as tabs in an Obsidian Bases-style layout; switch between a note's boards, link boards to the active note and optionally follow it |
| Conversations | Persist messages and UI state in Engine; link, follow, archive, unarchive, attach, and delete conversations |
| Search | Open a fast Engine-backed search modal with lexical, semantic, or hybrid ranking |
| Models | Discover provider catalogs, add model notes, enable or disable catalog entries, and choose a model in chat |
| Note integration | Preview node links, bind a chat or board to the active note, and carry explicit note/board/node context into a turn |
| Task chips | Draw links to tasks as chips with a box, priority and due day: in chat replies and board views always, in notes (Live Preview and Reading view) when the setting is on |
| Chips for every type | Draw links to notes of every type your vault defines as chips: the type's icon, a project's status, a meeting's day. Right-click one to change its fields. Off until the setting is on |
| Task tools | Make a task from the line the cursor is on, create one in a dialog, and edit one without opening its note; set a task's due and scheduled days from its chip's menu. A task gets the task kind's folder, fields and defaults. All of that works without Engine. Save a starter board of task views ("Create the Tasks board"). Off until the setting is on |
| Related notes | A side panel with every note linked to or from the one you are editing, as chips, grouped by type; a note's tasks first, and for a task what it waits on. Works without Engine |
| Provenance | Inspect retained inputs and current-source comparisons for generated project-home and subpage contributions without copying captures into plugin state |

## Before you start

You need:

- Obsidian 1.5 or newer on desktop. The plugin is desktop-only.
- A running Engine HTTP endpoint, normally `http://localhost:3334/mcp`.
- An Engine service token.
- At least one enabled model in Engine's `Settings/Models/` catalog and the
  matching provider API key if you want chat.
- An optional running [Curator](../curator/README.md) endpoint and scoped token
  if you want Curator tools in chat.

## Build and install

When the [installer](../installer/README.md) sets up Engine on an Obsidian vault, it can do
the steps below for you: it builds the plugin, copies it into the vault, and writes its
connection with tokens of its own. You then only turn the plugin on in Obsidian.

By hand, run from the monorepo root:

```bash
npm install
npm run build -w vault-obsidian
```

The build first compiles every shared dependency, typechecks the plugin, then writes
the production bundle in this directory:

- `main.js`
- `styles.css`
- `manifest.json`

Copy those three files into your vault's plugin folder:

```bash
mkdir -p "/absolute/path/to/vault/.obsidian/plugins/remembrancer"
cp packages/obsidian-plugin/main.js \
   packages/obsidian-plugin/styles.css \
   packages/obsidian-plugin/manifest.json \
   "/absolute/path/to/vault/.obsidian/plugins/remembrancer/"
```

In Obsidian, enable community plugins, reload installed plugins if necessary, and
enable **Remembrancer**.

### Moving from the Vault Engine plugin

The plugin's ID was `vault-engine` before the product was renamed. Obsidian sees the new ID
as a different plugin, so its files can't be copied over the former ones: Obsidian would
stop loading the plugin without a message. Move it once on each computer instead, with the
plugin built and Obsidian closed:

```bash
node scripts/move-obsidian-plugin.mjs "/absolute/path/to/vault"           # says what would change
node scripts/move-obsidian-plugin.mjs "/absolute/path/to/vault" --apply   # changes it
```

It copies the new files and your `data.json` into `plugins/remembrancer/`, swaps the ID in
the list of enabled plugins, and renames the plugin's hotkeys and ribbon icons. Open panes
keep their places. The former folder stays, turned off, until you uninstall "Vault Engine"
in Obsidian. On a second computer where a sync service already brought some of this, the
script does only the rest. Settings already saved in `plugins/remembrancer/` are never
replaced.

The two can't run together. If both are turned on, Remembrancer says so and stays off.

## Configure the connection

Open **Settings → Remembrancer** and set:

| Setting | Purpose |
| --- | --- |
| Engine URL | Full MCP endpoint, including `/mcp`; defaults to `http://localhost:3334/mcp` |
| Bearer token | Long-lived Engine service token |
| Curator URL | Full Curator MCP endpoint, including `/mcp` |
| Curator token | Optional scoped token; blank disables Curator tools |
| Fireworks API key | Enables Fireworks-backed catalog models |
| Anthropic API key | Enables Anthropic-backed catalog models |
| OpenRouter API key | Enables OpenRouter-backed catalog models |
| OpenAI API key | Enables OpenAI-backed catalog models. Calls use the Responses API with `store: false`, so OpenAI does not store them as response state; its standard abuse-monitoring retention still applies unless your OpenAI organization has other data controls |
| Default search mode | `hybrid`, `semantic`, or `fts` ranking for the search modal |
| Task chips in notes | Off by default. When on, links to tasks in your notes are drawn as task chips too (see below) |
| Chips for every type | Off by default. When on, links to notes of every type your vault defines are chips, in notes, chat and Boards (see [Chips for every type](#chips-for-every-type)). Links to tasks are task chips in notes too then, whatever **Task chips in notes** says |
| Task tools | Off by default. When on, the commands "Convert line to task", "Create task", "Edit task" and "Create the Tasks board" are available, a task chip's menu gains Edit task and the due and scheduled days, and the [related-notes panel](#the-related-notes-panel) makes and edits tasks (see [Task tools](#task-tools)) |
| Fuller task chips | Off by default. When on, every task chip (notes, chat, Boards) also shows the task's scheduled day, writes Today, Tomorrow and Yesterday for those days, and carries a "blocked" mark while a task it is blocked by is still to do |

Mint the Engine token from the monorepo checkout that points at your Engine database:

```bash
VAULT_PATH=/absolute/path/to/your/vault \
  npx tsx packages/engine/scripts/issue-service-token.ts --name obsidian-plugin
```

Use **Test connection** in the settings tab, or run the **Ping engine
(vault-stats)** command, to confirm the endpoint and token.

Provider keys are stored in the plugin's local `data.json`. On a chat turn, the plugin
passes the selected provider request through Engine's allowlisted `/llm/stream` relay
so the Electron renderer receives a live stream; Engine does not choose the model or
persist the key. Close and reopen an existing chat leaf after changing keys.

## Commands and views

The plugin registers four ribbon actions and these command-palette entries:

| Command | Result |
| --- | --- |
| Open Remembrancer view | Opens the live query-card surface |
| Open Vault Chat view | Opens persistent MCP chat |
| Open Vault Boards view | Opens saved boards and board composition |
| Search vault | Opens the Engine-backed search modal |
| Ping engine (vault-stats) | Tests the MCP connection and reports node count |
| Chat ping (one Fireworks turn) | Runs a small end-to-end model-stream check using the resolved default model |
| Discover models | Searches a catalog provider (Fireworks, Anthropic, OpenRouter, or OpenAI) and adds a model to `Settings/Models/`. Also offers **Refresh prices of the catalog models…** |
| Manage models | Lists catalog entries and changes their enabled state. Also offers **Refresh prices of the catalog models…** |
| Open wiki panel | Opens the wiki panel on the current note: the wiki it belongs to, whether the page is up to date, how it was built, and rebuilding |
| Show pages built from current note | Opens the wiki panel on the current note with **Pages built from this note** open |
| Create project wiki | On a project note with no wiki, checks for free, then registers the wiki and runs its first build once you confirm. Also in the note's context menu |
| Create topic wiki from this note | On any note, checks for free, makes one small paid call to suggest the topic the note is about, then creates a paused topic wiki (or adds the note to a matching one) once you accept or edit it. Also in the note's context menu |
| Build dossier for this note | On a person or company note, previews for free what a dossier would read and cost, then builds (or rebuilds) it once you confirm and offers to open the page. **Also search the web** (#745) sets `dossier_web: true` on the note with the build, shows the cost with the search, and is greyed out with the reason for a person whose note names no company. Also in the note's context menu as **Build dossier** |

## Chat and model resolution

The model catalog and behavioral chat settings come from Engine:

- `Settings/Chat.md` supplies `defaultModel`, `titleModel`, `vizModel`, `maxSteps`,
  context budgets, and prompt text.
- `Settings/Models/*.md` supplies each model's provider, raw ID, enabled state,
  capabilities, context length, and optional pricing. **Manage models** enables or
  disables a model in its note under the settings folder Engine reports (`settingsDir`
  from `get-settings`; `Settings` for an Engine that reports none).
- **Refresh prices of the catalog models…** (in both model windows) runs Engine's
  `refresh-model-pricing` over every enabled model. It first shows a dry run: each
  model's price now, where it came from and when it was checked, the listed price and
  what changes, grouped into prices to write, hand-set prices kept, and models with no
  listed price or a failed lookup (with Engine's reason). Nothing is written until you
  press **Write N prices**. **Also replace hand-set prices** checks again with
  `overwrite_manual`; a replaced price then follows its provider at later refreshes.
  After a write the window lists what was written and offers **Undo this refresh**
  (`undo-operations` for the run, kept for a day). If the write's answer does not
  arrive, the window says its outcome is unknown and offers **Check again**. An AI caller
  does the same with the tool.
- The composer model picker stores a per-conversation `modelRef` in Engine's opaque
  `client_state`.

Each send resolves the selected catalog entry against provider keys available on this
plugin installation. A deleted, disabled, or unavailable selection falls back through
the stored default, registry default, and enabled local-provider candidates instead of
blocking the conversation. Model choice and prompt settings are not duplicated in
`data.json`.

The chat loop lives in [`@vault/chat-core`](../chat-core/README.md), while reusable
React presentation lives in [`@vault/chat-ui`](../chat-ui/README.md). The plugin owns
only Obsidian integration, Engine/Curator connections, persistence orchestration, and
the streaming relay adapter.

## Data ownership and transport

- MCP calls use Obsidian's CORS-free, buffered `requestUrl` and a manually managed
  Streamable HTTP session.
- Model bytes stream through Engine's allowlisted HTTP relay because `requestUrl`
  itself cannot expose a streaming response to the renderer.
- Engine stores conversations, messages, document links, opaque client state, boards,
  and cards.
- The plugin never writes Engine SQLite directly. It writes vault Markdown in two cases (#564,
  #814 and #869, the owner's call), inside Obsidian as task plugins do, so they work offline:
  - **Tasks.** A task chip's tick or menu choice sets a task note's frontmatter fields; the task
    dialog makes a task note, or edits one's fields and text and renames it; "Convert line to
    task" makes one and puts a link to it where the line was.
  - **The fields of any other note.** The menu of a chip in a note, and the Edit fields dialog
    opened from it, set the fields your schemas define for the note's type. Never its text, its
    name or its types, and nothing on a wiki page.

  Every such write is in one module (`src/tasks/task-writer.ts`, with Obsidian's own file API),
  which never overwrites what its caller did not see and checks what the note is when it comes to
  write. Engine indexes each as any note edit; none is in Engine's undo history. Every other
  change goes through Engine's tools.
- Read-only composer context is explicit: active-document identity, a selected board,
  and pinned nodes. The model fetches full document content through tools when needed.
- Curator tools are merged only when a Curator token is configured; Engine tools win
  on any name collision.
- The names the views, presets and prompts use come from Engine's vault map
  (`Settings/Vault.md`), read with one `get-settings` call in the background and reused
  for ten minutes; until it is read, and against an Engine older than the map, they are
  today's names. The Boards **Kanban** and **List** presets query the map's task kind
  and write its status, priority and due fields into the view; with no task kind neither
  is offered, and with no task status field Kanban isn't. The List checkbox is ticked for
  the map's done statuses and writes its tick and untick values; where those cannot work
  (no done tick value, or a value the field's enum does not take) each task shows its
  status instead. Chat's `present-viz` and
  the board composer build their examples from the map. A saved view keeps the field
  names it stored.

## The wiki panel

Run **Remembrancer: Open wiki panel** from the command palette. The right sidebar (#545; it was
called the provenance inspector, and its view type and command ids are unchanged, so saved
layouts and hotkeys keep working) follows the note you're editing, as Backlinks and Outline do.
The pin in its header keeps it on one note; unpinning moves it to the note that is active then.
Notes you open from the panel (a source's title, the wiki home) don't move it. It is built from
Obsidian's own parts and theme variables, so it takes on your theme's colours, fonts and radii.

From the top:

- **The note.** Its title (click to open it) and what it is to its wiki: a page, the wiki's home,
  the project or topic note the wiki is about, or not part of a wiki.
- **The status board.** One row for this page and one for its wiki, each with its state and its
  own **Rebuild…**. The page is *Up to date*, has *N sources changed*, was *Edited after this
  build*, or is an older build you're viewing. A wiki page reads its own earlier text when it is
  built; that row is listed with its sources but never counted as a changed source, and a wiki's
  pause, resume or behind status is no change to a page that read it (#787). The wiki is *Up to date*, *Behind* (its notes
  changed since its last build), *Paused*, *Building now*, *Queued*, *Not built yet* or *Last build
  failed*. The row that needs you gets the accent button; the coins icon marks a paid action.
  A project wiki that is *Behind* (or *Paused, and behind*) says what moved since its build (#781):
  "1 new meeting since its Nov 29 build: Weekly sync." or "2 notes edited and 1 task done since its
  Nov 29 build." It names the notes when one kind of change has three or fewer, and counts by kind
  past that. A meeting's date passing doesn't put a wiki behind (#795). It comes from `get-node`
  `include_wiki_changes` on the home, read only while the home says behind. A wiki built before the
  Engine kept its evidence, or an older Engine, says only that notes have changed.
- **Wiki.** A **Scheduled builds** toggle (pausing is free and takes effect at once: scheduled
  builds skip a paused wiki, and it changes only when it is rebuilt on request), the last full
  build with its estimated cost, today's Curator budget, **What changed since the last build**
  (each change with its note, when the wiki is behind) and **Open wiki home**.
- **Changed since this build**, **Sources** and **History**: see below.
- **Pages built from this note**: the reverse question, below. It reads nothing until opened; it
  is open from the start on a note that isn't a wiki page.

A note that isn't part of a wiki gets **Create project wiki…** and **Create topic wiki…** where the
command palette would offer them.

**Dossiers** (#554) get the same panel. A dossier page reads *Dossier for Jordan Ellis · Person*, and
its one **This dossier** row is *Up to date*, *Behind*, *Building now*, *Queued* or *Last build
failed*, with **Rebuild…**. *Behind* counts the memories recorded about the person since the build
that it didn't read, and the sources it read that have changed; both are listed under **Changed since
this build**. The person's or company's own note shows the kind (*Person*, *Company*, or the vault
map's name for it), *Has a dossier* with a **Dossier** row, or *No dossier yet* with **Build a
dossier** in place of the wiki card. While a first build is queued or running, or after one failed,
*No dossier yet* has a **Dossier** row in place of that card, read under the title the build gives
the page (*Jordan Ellis Dossier*); *Queued* names the build ahead of it. A build in flight is read
again every 5 seconds, and when it ends the panel reads the note again, so a new page shows without
reopening it. Closing **Build dossier for this note** makes an open panel read its status again. The
**Dossier** section has **Rebuild nightly when behind**, the
last build with its estimated cost, today's budget, and a link to the page or the note. **Sources**
names what a dossier read: the note itself, the meetings and notes read in full, the lists, its
memories and rules on what to say, and its **Past facts**.

| Element | MCP call | Notes |
|---|---|---|
| Is it a dossier? | `get-node` and `curator-status` with `project` = the note's title | A page whose `wiki_for` names one note and which has no `wiki_parent`, when Curator has no wiki registered for that note and the note is one of the vault map's entity kinds but its project kind; the note's dossier is found the same way as a wiki's home |
| Its state | `curator-status` with `project` = the page title (on a note with no page yet, *&lt;Name&gt; Dossier*), and the page's `wiki_status` | Curator writes `behind` or `current` as it checks dossiers every 30 minutes; a build in flight is read again every 5 seconds until it ends |
| New memories | `list-memories` with `subject_of` = the note, 200 a page, up to 1,000 | Those recorded after the build that it didn't read. The list comes by the day each memory became true, not when it was recorded, so it is read in full; past 1,000 the panel says *at least* and makes no claim that nothing is new |
| Rebuild nightly | `update-node` on the note's `dossier` field, dry run first | `on-change`, or removed. The note changes, so the dossier shows that note as changed until its next build, and the panel reads it all again to say so; the rebuild dialog sets it as part of the build instead |
| Rebuild… / Build dossier… | `build-dossier`, then `curator-status` | The same dialog as **Build dossier for this note**, below |

The wiki needs a Curator endpoint and token. It is found from the note's `wiki_for` (the root
note, read with `get-node`), or from the note itself, by asking Curator's `curator-status` whether
that root's title is a registered wiki with the same root. The home's `wiki_status` is read with
`get-node`, from the home itself or from the page that names the same root in `wiki_for` and has
no `wiki_parent`, as Engine finds it, so a renamed home is still found. A build the home says is
running counts even when Curator reports none, as a scheduled sweep's build is not one it reports.
The toggle calls `set-wiki-paused`, then reads both again.

On a page Curator built, the panel answers three questions about the page:

- **Is it up to date?** The page row says whether any source it was built from has changed or
  been deleted since the build, and whether Curator's part of the page was edited by hand.
  **Changed since this build** lists those sources first.
- **What changed since the previous build?** Notes newly used or dropped, and how many memories
  came and went, at the top of **Sources**.
- **What was it built from?** One row per source, grouped as notes Curator **read**, notes only
  **listed** (timeline, task list, most-active ranking), **memories** (shown as their text), your
  **corrections**, **wiki context** (this wiki's own pages) and **instructions & format**. Each row
  says how the source was used. **Show captured text** shows the retained text — for a listed note,
  just the lines that mention it.

**History** shows earlier builds; choosing one shows that build, and its row offers **Latest** to
go back. **Check again** in the header reloads the panel. **Rebuild…** on the page row appears only
when Engine reports the build eligible for an on-demand refresh.
Current source links resolve the stable Engine ID and open only
an existing local Markdown file. Historical source paths are informational.
Sources reported missing have no navigation action; their retained text remains
available. Checking again shows whether they have returned. Expected publication
changes can include merged source notes. They are not reported as external drift;
later edits still are. Subpages never receive the home-only refresh action. Legacy
pages keep an explicit unknown/uncaptured history until actually captured.

If a read discovers a network or session failure, the panel clears its data
and offers **Try again**. After reconnecting, it shows the note it was showing again.
Ordinary tool errors can be retried without replacing the connection.

Install Engine support before loading this plugin version. Older Engines show an
unsupported-version message; both `output_input_comparisons_v1` and `input_text_v1`
are required. No new setting, schema setup or model provider is needed. Retained
historical captures can be inspected even when future capture is disabled.

Inputs establish what was supplied, not which claims it supports or whether the
narrative is true. The output comparison covers the recorded managed contribution,
not the entire note. Purged/expired captures and unknown comparisons are labeled.
Already displayed text is cleared when a read discovers erasure; the sidebar does
not subscribe to live purge notifications. It stores no capture text or target
selection in settings/workspace state, and after reopening it starts on the active note.

## Create or rebuild a wiki, and find pages behind on a note

When the inspected build is the latest build of a project wiki's home or sub-page and Engine
reports it eligible, the page row offers **Rebuild…**. It opens a dialog that runs a free check and
shows what it rewrites, what it leaves alone and the configured model. **Rebuild page** authorizes
generating that one page, even on a paused wiki. Nothing else changes, so after a
sub-page rebuild the home may lag until it's next rebuilt. A sub-page rebuild works from the page's
current text, the notes its last build read and notes related to it now. The
panel's **Check again** remains a read-only inspection reload.

**Rebuild…** on the wiki row (or, when Curator can't name the wiki, on the latest build of any wiki
page) runs a full curation of that wiki, even if it is paused or nothing has changed. Its dialog
first shows a free check with the models it uses, the last build's estimated cost and today's
budget, and it starts only when you confirm. Closing the dialog doesn't stop it; the wiki row then
shows it building.

The page, wiki and dossier dialogs and **Create project wiki** say beside their paid button that
nothing has started yet (the topic wiki dialog says nothing is created until you confirm). Every
build dialog leads with "Started" or "Queued in Curator" once Curator has the build, and says that
closing it is safe. A click outside a build dialog leaves it open: only its Cancel or Close, its ×,
or Esc closes it.

A topic wiki's pages keep no build records. On one of them the panel names the topic wiki, and
the page row says topic wikis rebuild as a whole. The rebuild dialog's check also says when the
rebuild searches the web, and a paused wiki stays paused afterwards.

A project wiki's empty home has no build records either until its first build runs, and a pause
left from before the wiki was created stops that build. The wiki row says it hasn't been built
yet, and the page row says the page has no build record.

**Create project wiki** is offered on a project note, from the command palette or the note's
context menu, when Curator keeps no wiki for that project yet. `projectType` in Engine's vault
map (`Settings/Vault.md`) names the project type, read with `get-settings`; when it is none the
command is never offered. The project wikis come from
`curator-status`. Both are read in the background and reused for five minutes (the type for ten),
so the command can show or hide at once; a wiki created elsewhere may take that long to hide it, and
the panel's check still says so. The panel runs a free `create-project-wiki` dry run and shows
what will happen: the wiki is registered (free), then its first build runs, which is paid and counts
against today's Curator budget. It names the planning, page and home models and today's budget,
and says when the budget is spent or the wiki is paused. Creating starts only when you confirm.
When a pause left from before the wiki was created still holds, the panel says before you confirm
that creating also runs the first build once. The create asks for it (`build_if_paused`), and the
wiki stays paused.
When other work holds Curator (another wiki's build, the nightly memory sweep), the panel names it
before you confirm, and the create is then queued behind it. The command stays on offer until the
wiki is registered, and running it again shows the queued create.
The Curator is given the note's path, so a note of the same name in another folder isn't taken for
it. A renamed project whose wiki is still registered under its old name is offered a free move to
the new name instead.
The first build runs behind the reply, so the panel follows it with `curator-status` for the
project: queued, building, then built (with its estimated cost) or why it wasn't. The Curator's
refusals, such as a project title a topic wiki already uses, read as plain sentences. Closing the
panel after you confirm doesn't stop the create or the build.

**Create topic wiki from this note** is offered on any Markdown note, from the command palette or
the note's context menu, when a Curator token is set. It makes a wiki about the subject a note
implies, which may not be its headline: a clipping titled "Why the Owls fired their coach" implies
"The 2026 Metro Owls". The panel finds the note's id on Engine with `get-node` by its path, then:

| Step | MCP call | Notes |
|---|---|---|
| Free check | `propose-topic-wiki` with `dry_run`, and `curator-status` | Refuses a wiki page, a topic wiki's own note and a note with too little text. Names the model and today's budget |
| Suggest | `propose-topic-wiki` | Only on **Suggest a topic (paid)**: one small paid call, which creates nothing |
| Accept or edit | none | The topic, brief, confidence and alternatives are shown. The topic and brief can be edited, and picking an alternative fills them in. The name can't be the note's own title, since the wiki gets a topic note of its own, nor a matched wiki's name |
| Create, or add | `create-or-update-wiki` | Create sends the proposal's ready arguments with the edited topic and brief: a `vault+web` wiki with the note as its source, `paused: true`. When the topic matches a topic wiki, **Add this note to …** sends `add_source_node_ids` instead, beside **Create a new wiki anyway** |
| Follow | `curator-status` with `project`, every 3 seconds | Queued, then building, then built with its estimated cost, or why not |

The note becomes a source of the topic wiki only; it isn't linked to any project wiki. The wiki
builds once and then stays paused, so it changes only when a note is added to it or it's rebuilt on
request (**Rebuild…** on the wiki row of one of its pages, or Vault Chat). Resumed, the nightly sweep
refreshes it only while scheduled wiki sweeps are on (`curator-status` shows
`wiki_reconciliation_mode` `live`).
Nothing retries a failed first build by itself. Curator queues the build and replies at once, so a
build with web research, which can take minutes, never outlasts a request. Refusals such as a
taken name, a spent budget or a failed suggestion read as plain sentences; a taken name goes back
to the form. A paid call is never repeated automatically: a create with no clear reply is settled by
reading status. Closing the panel doesn't stop the build.

**Build dossier for this note** (#715) is offered on a note of one of the vault map's entity kinds
(`entityTypes`, else its person and company kinds) that is neither a project nor a wiki page, from the
command palette or the note's context menu (**Build dossier**), when a Curator token is set. The
panel finds the note's id on Engine with `get-node` by its path, then:

| Step | MCP call | Notes |
|---|---|---|
| Free preview | `build-dossier` with `dry_run`, and `curator-status` with the page title | What it reads (memories about the note, linking notes and meetings, how many in full), the page it writes or rebuilds, the model, one or two paid calls (two when the note has rules on what may be said), the estimate and the most it could cost, today's budget, and whether the note asks for nightly rebuilds (`dossier: on-change`). Refusals are the Curator's own words |
| Build | `build-dossier` | Only on **Build dossier**, or **Rebuild dossier** when the page exists, and only when the most it could cost fits today's budget. **Rebuild it nightly when it falls behind** sends `rebuild` when it differs from the note's mode, so the Curator sets the note's field before the build reads it |
| Follow | `curator-status` with the page title, every 3 seconds | Queued, then building, then written with its estimated cost, or why not; **Open the dossier** once written |

The wiki panel opens the same dialog from a dossier or its person's or company's note, with the note's
id, so it doesn't look the note up by path. A paid build is never repeated automatically: a build with
no clear reply is settled by reading status. Closing the dialog doesn't stop the build; the panel then
reads the note and its dossier again.

These panels use tools an AI caller has too: `preview-wiki-refresh`, `refresh-wiki-page` and
`wiki-refresh-status` for one page, `curate-project-wiki` and `curator-status` with `project` for
the whole wiki, `set-wiki-paused` to pause or resume it, `create-project-wiki` for a new one,
`get-node`, `propose-topic-wiki` and `create-or-update-wiki` for a topic wiki, and `build-dossier`,
`list-memories` and `update-node` for a dossier. `scripts/wiki-rebuild-parity.test.ts` drives the rebuilds
over MCP and checks the caller holds the create tools.

Configure a Curator endpoint and token with `curate:read` and `curate:trigger`.
Both services must support rebuilding a single page. Submission saves only a request
ID, Curator endpoint and Engine vault identity in view state; closing the panel does
not cancel the server job. After a reload, or once its dialog is closed, the panel offers **Show
status**, which reads the existing request without resubmitting. Restore the original endpoints before resuming after a
connection change. Ambiguous submissions retry the same request ID.
Definitively rejected submissions clear their saved resume ID and require a fresh
preview. Dismissing or replacing the panel also replaces its cached Curator client.
If the panel closes before its request ID finishes saving, no request is sent and
that unsent ID is cleared. Cleanup cannot erase a newer panel's saved request.
The same cleanup applies when a local connection/vault check prevents the first
submission. If an earlier attempt may have reached Curator, its ID is retained even
when a later retry is blocked before sending.

Success links to the new and previous captured versions. Token usage is shown only
when known. An uncertain model outcome requires a new explicit preview/confirmation;
it never automatically triggers a second paid call.

After editing a note, open **Pages built from this note** in the wiki panel (or run **Vault
Engine: Show pages built from current note**). It answers one question about the note, by its
stable Engine node ID: is any current wiki page still built from an earlier version of it? Engine reports only
recorded uses whose source has since changed, been deleted, or can't be checked, so
an empty result reads **No wiki page is behind on this note** (with the number of
recorded uses checked), or **No recorded build has used this note** when there are
none. A wiki page is never listed as behind on itself (#787). Each page row says when it was built and whether the curator read or only
listed the note; the exact receipt, comparison, role and coverage stay in
**Technical details**.

Choose **See what it was built from** to open that exact build in the wiki panel, with the note's
inputs highlighted, including a build outside the first history page; **Back to** returns to the
note. **Older builds that used it** separately loads builds that are no longer what's on the page
(replaced, edited or deleted), grouped by page.

Only curator builds with saved records are covered; being built from an earlier
version does not mean a page is wrong. The workflow is read-only: **Check again** repeats
bounded Engine reads but does not call a model, regenerate content, install capture
definitions, mutate notes, or trigger automatic refresh. It stores no target,
cursor, candidate, or retained text in plugin/workspace state.

## Task chips

A link to a task (a note whose types hold the vault map's task kind) is drawn as a chip: a
box that ticks it, its title, which opens it as the link did, a priority dot and its due day,
red once past. Right-click a chip to set its status or priority, or open the note. Chat replies
and board views always draw chips; notes draw them in Live Preview and Reading view when
**Task chips in notes** is on. A link the cursor is in shows its source, so it can be edited, and
a link in code, frontmatter or a comment stays as written.

The chips read what Obsidian has: the note a link opens and its frontmatter, with its types
under Engine's type key. Ticking writes the vault map's tick or untick value, and the menu
offers the map's statuses (then any other in use) and the priorities tasks hold. A field that
changed elsewhere to a value the chip didn't show is left alone, with a notice. Every chip for
a task, wherever it is, moves at once.

Where a change is written depends on where the chip is (#840): what reads the note writes the
note, and what reads Engine writes through Engine.

| Where | A change is written | Works without Engine |
| --- | --- | --- |
| In a note (Live Preview, Reading view), and in the related-notes panel | To the note's frontmatter, inside Obsidian, by the plugin's one writer. Engine indexes it as any note edit | Yes |
| In the chat pane and the Boards pane, which show Engine's data | Through Engine (`update-node`), like a board's own checkbox and Kanban drop. Engine writes the note, and the chips follow. Before the write the plugin asks Engine for the note and checks that the file is the text Engine holds and still shows what the chip showed: a note that is no longer a task is left alone, a field changed elsewhere is left alone with a notice, and a note holding a save Engine has not read yet (it reads a file a few seconds after the last change) is refused with a notice to try again, not written over | No: those panes need Engine anyway |

The task dialog writes the note directly wherever it is opened from, a chip's "Edit task…" in a
board included: it reads the note itself.

When the vault map names a completed-day field (`taskCompletedField`, none by default), a
status change keeps it: ticking a task, or picking a done status from the menu, writes today
there; unticking, or picking any other status, removes the day. A task dropped without being
done gets no day. The rule has one implementation, `completedDayChange` in `@vault/contract`
(#841), applied by whoever writes the note: the plugin's writer for a change it writes into
the note itself, Engine for a change that goes through it (a List view's checkbox, a Kanban
drop, an AI caller's `update-node`). A chip or a view sends the status and nothing else. A
status you type into a note by hand gets no day.

With **Fuller task chips** on, a chip also shows the task's scheduled day beside its due day
(written "due Dec 15"), says Today, Tomorrow and Yesterday for those days, and carries a
"blocked" mark while a task in its blocked-by field is neither done nor dropped; hover the mark
for their names. The mark needs the vault map to name that field (`taskBlockedByField`).

### Chips for every type

With **Chips for every type** on, a link to a note of any type your vault defines (a type with a
schema) is a chip too, in notes, chat replies and board views:

![Links to people, companies, projects and meetings drawn as chips, with fictional content](docs/images/chips-every-type.png)

- **It shows** the icon of the note's type before the link; after it, a project's status, or a
  meeting's day. Hover it for the type's name. The icons and names are your schemas' own (`icon`,
  `display_name`); a type with no icon, or with an icon's name and not a symbol, gets a plain ◇.
  Which types are projects and meetings, and the fields read, are the vault map's `projectType`,
  `projectStatusField`, `meetingType` and `dateField`. A meeting's day can be a date or a link to
  the daily note named by one (`[[2026-12-14]]`).
- **Which type**, for a note with several: a task is a task chip, and any other note takes the first
  of its types that has a schema. A link to a note with no type, or with none your vault defines,
  stays a plain link.
- **It is the link it was.** In a note, a click, a modifier key, a hover preview and the right-click
  menu are Obsidian's own, and a long title wraps with its sentence.
- **Right-click it** to change the note's fields: [the choices are its type's own](#editing-a-notes-fields).
- **Without Engine** they keep working: the plugin keeps its last read of your types in `data.json`,
  beside the vault map. Types are read only while the setting is on or the related-notes panel is
  open, and again as you open notes once the last read is ten minutes old.

### Editing a note's fields

The right-click menu of such a chip is built from the fields the schema of the note's type defines,
so a project offers its status and a movie whether you have seen it. In chat, Boards and the [related-notes
panel](#the-related-notes-panel) it is a menu of its own, with Open note and Open in new tab. In a note the same items are in Obsidian's link
menu, on any link to the note.

| Field | In the menu |
| --- | --- |
| A choice from a list | Its values, the current one ticked. The status field's are shown at once except in Obsidian's own menu; every other choice opens a second menu |
| Several choices from a list | Its values, each ticked on or off |
| A yes/no | One item, ticked while it is yes |
| A day | Today, Tomorrow, In a week, Pick a day. A time written after the day stays. A field that links to the day's daily note (its default is `$now:YYYY-MM-DD`) is a day too, and stays a link |
| Anything else: people, a company, a project, tags, a number, a text | Under **Edit fields…** |

**Edit fields…** opens one dialog with all of the type's fields. It does not show the ones a schema
fills in with a time stamp. It saves only what you changed, and asks before it drops changes.

![The Edit fields dialog for a project, with fictional content](docs/images/edit-fields.png)

- **Nothing to edit:** a note whose type has no fields only opens, and so does a wiki page, which
  Engine writes. A schema says so with `engine_managed` in its metadata; the vault map's wiki kind
  counts too.
- **Where it is written** is as for [task chips](#task-chips): from a note or the related-notes panel,
  into the note itself, which works without Engine; from chat and Boards, Edit fields included, through Engine, which
  checks the values and refuses a note that lacks a required field, naming it. Either way a value
  that changed since you saw it is left alone, and you are told.
- **What it never does:** add or rename a note, change its text or its types, or set a field the
  type does not have.
- **Several types:** a note gets the fields of all its types.

## The related-notes panel

**Open related notes panel** opens a sidebar panel that lists every note linked to the note you are
editing, or linked from it, each as its chip. It follows the note you are editing, as the wiki panel
does. Nothing is drawn inside the note: the panel is beside it. No setting turns it on.

![The related-notes panel on a project, with fictional content](docs/images/related-panel.png)

**What counts as related** is a direct link in either direction, in a note's text or in its
frontmatter, and a link field that holds a note's bare name. Links of links are not followed. A note
linked both ways is listed once.

**The lists** are one for each type, with its icon, its name and how many:

- **Tasks** first: the ones filed under the note (their project field links to it), then the ones
  only linked. Tasks to do come first (overdue on top, then by due day, scheduled day, priority and
  title), then **Later** (a backlog status), then **Done and dropped** folded, most recently
  completed first.
- **Every other type**, by name. Notes with a day (the vault map's `dateField`) are newest first,
  the rest by title.
- **Other** last: linked notes with no type your vault defines, as plain links.

**On a task** the task itself is on top as its chip, then **Blocked by**, the notes its blocked-by
field links to; **Blocking**, the tasks whose blocked-by field links to it; and **Subtasks**, the
tasks filed under it. A note in one of those is not repeated below.

A long list shows its first rows, thirty tasks or ten of any other type, and a button for fifty more.

Each row is a chip, so its box, its menu and its days are the chip's: right-click one to
[change its fields](#editing-a-notes-fields), also with **Chips for every type** off, which is about
links. With **Task tools** on there is also **New task** (on a task, **New subtask**), which opens
the task dialog with the note already in the project field, and **Edit…** on a task.

The vault map names what the task lists need: `taskProjectField` for the tasks filed under a note
and for subtasks, `taskBlockedByField` for the two blocker lists. Both are none until you set them;
without them the tasks linked to the note are still listed.

The lists are worked out from what Obsidian has read, so the panel works without Engine and shows
an edit a moment after it is made. Only the types, with their icons and fields, come from Engine, and
the plugin keeps its last read of them. Nothing is stored: a relationship is the link written in a
note. A pass reads each note's cached frontmatter and Obsidian's index of links once, and runs only
while a panel is open, a third of a second after the last change.

This was the task panel. A layout saved with it and a hotkey set for its command still work.

## Task tools

With **Task tools** on, four commands and a longer chip menu work on tasks, and the
[related-notes panel](#the-related-notes-panel) makes and edits them. No command has a default
hotkey; bind them under Hotkeys.

| Command | Does |
| --- | --- |
| Convert line to task | Makes a task from the line the cursor is on and leaves a link to it |
| Create task | Opens the task dialog for a new task |
| Edit task | Opens the task dialog on the task whose link the cursor is in, else on the note being edited when it is a task. Also in a task note's file menu, and first in a task chip's menu |
| Create the Tasks board | Saves a starter board of task views (see [The Tasks board](#the-tasks-board)). The one command here that needs Engine |

### The task dialog

One dialog makes a task and edits one without opening its note. Its fields are the task kind's
own, read from Engine's schema, so it fits whatever your tasks hold.

![The task dialog on an existing task, with fictional content](docs/images/task-dialog.png)

- **On top:** the title, then the status, priority, scheduled day and due day, each when the
  vault map names the field and the task kind has it.
- **Then** every other field of the kind, in the schema's order, by its type: a list of choices
  as boxes, a link as a picker over the notes in your vault (notes of the kind the field links
  to first, and for a field that links to tasks, tasks still to do first), a list of words as
  its items, each removable, with a box to add more (Enter or a comma adds), and text, a
  number, a day or yes/no.
- **Not shown:** a field Engine stamps by itself (a default of `$now`), and the completed-day
  field, which a status change sets.
- **Details** is the note's text.

A new task starts with the schema's defaults, and what the form holds when you save is what is
written: clearing the scheduled day writes none. An edit writes only the fields you changed.
A day that holds a time keeps it. A time written with its time zone (`…T01:00:00Z`) is shown as
it is and can be cleared, not edited: the form's boxes hold a day or a local time, and would
hand it back on another day for some vaults.
Before writing, it checks that the note still holds what the dialog read; if a field or the
text changed elsewhere meanwhile, nothing is written and a notice says what changed. A new
title renames the note, and Obsidian updates the links to it (it asks first unless you have
told it to always update links). Ctrl/Cmd+Enter saves. Closing with changes asks first.

### The chip menu

Right-click a task chip. With Task tools on, the menu also has **Edit task…**, **Due day…**
and **Scheduled day…** (each opens the days: Today, Tomorrow, In a week, Pick a day…, and Clear
when one is set), and **Open in new tab**.

![A task chip's menu with Task tools on](docs/images/task-chip-menu.png)

### Convert line to task

The command makes a task note from the line the cursor is on and leaves a link to it, which is
drawn as a chip when **Task chips in notes** is on.

![Two lines converted to tasks, drawn as chips, with fictional content](docs/images/task-convert-line.png)

- **Any line with text** is taken: a checkbox, a bullet, a numbered item, a heading, plain text,
  and any of those inside a quote. What is in front of the text stays (indentation, quote marks,
  the list marker, the heading marks); the checkbox does not, since the chip has its own box.
- **The title** is the line's text. `#tags` move to the task's `tags` when the task kind has a
  `tags` list. Links in the line are written as the words they show, and listed in the task's
  body so the task still links to them (a Markdown link whole, with its address, and an address
  written out, which a file name can't hold). A ticked box
  (`[x]`) makes a done task. Nothing else is read out of the line. A line too long to name a
  file by (200 characters, or 240 bytes for scripts that take several bytes a character) gives
  the title its beginning and goes whole into the body.
- **With several lines selected**, the first is the task and the others become its body.
- **Links that move into the task** keep pointing where they did. A link is read from the note
  it is in, so one that would lead somewhere else from the task's folder (a relative address,
  a heading of the note the line was in) is written again for the task, as Obsidian would write
  it there. Every other link is left as typed.
- **The note** goes in the task kind's folder under the title as its file name (characters a
  file name can't hold become `-`). A title that is taken gets a number ("Call the buyer 2"),
  and a notice says so.
- **Its fields** are the task kind's own, in the schema's order: every field with a default
  gets it (`$now` as the day or time in your configured time zone), required or not. The type
  key comes first, as Engine writes it. A task made over MCP with `create-node` holds the same
  fields (#842): Engine fills in every default too, and both read a default through one
  function in `@vault/contract`.
- **If the line changed** while the note was being made, the line is left alone and a notice
  names the task.

The note is written inside Obsidian, so the command works when Engine can't be reached. What it
needs from Engine, it keeps: the plugin stores its last read of the vault map, the type key, the
task kind's schema and (for chips) the types your vault defines in `data.json`, uses that copy
until a newer read lands, and drops it when the Engine address changes. Chips use the same copy,
so after a restart with Engine unreachable they still know your status names. Until the plugin
has connected once, and until the vault map and the type key it uses are this Engine's (read
from it, or the kept copy), the command says so and makes nothing: a note written under a
guessed type key would not be a task to Engine. A task kind whose schema names its files by a
template (`filename_template`, such as `{date} - {title}.md`) names the note by it, as
`create-node` does (#845): the title, today in the vault's zone, and the task's own text fields.
A template that needs a field the task has no value for is refused, naming the field.

A task an AI caller makes with `create-node` gets every default the task kind has, as one
made here does (#842): both read a default's date tokens (`$now`) with the same rule.

### The Tasks board

**Create the Tasks board** saves one board named Tasks, with these views of your task kind,
built from the vault map's names, and shows it in the Boards pane, opening the pane when it
is closed. Run again, it shows the board it made. It is a board like any other: change its
views, remove them, add your own. A board is Engine's, so this command needs Engine.

![The Tasks board's Today view, with fictional content](docs/images/tasks-board.png)

| View | Shows |
| --- | --- |
| Today | Tasks to do that are scheduled for today or earlier, or have no scheduled day and are due today, earlier or never, highest priority first |
| Upcoming | Tasks to do scheduled in the next seven days, in sections by day, highest priority first in each |
| Overdue | Tasks not done whose due day has passed, oldest first |
| By project | Tasks to do, in sections by the project field |
| Board | Tasks not done, as a Kanban by status |
| Calendar | Tasks not done, by scheduled day |

"To do" is an active or blocked status; "not done" adds the backlog statuses. A view is left
out when the vault map names no field it needs (no By project without `taskProjectField`), and
Today, Upcoming and Calendar go by the due day in a vault with no scheduled field. A board
named Tasks that is there already is left alone. Any list can be put in order by one of its
properties from its Sort menu (#846); priority sorts by what the values mean (urgent before
low) when they are the usual words.

The day filters follow today. A view's saved filter can hold `$today`, `$today+7d` or
`$today-1d` wherever a field is compared with a day (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`), and
Engine reads it as the real day, in your configured time zone, each time the view asks: "Today"
is about today whenever you open it, and a view left open shows the new day within half a
minute of midnight. Any view can use them. Ask the Boards composer for "tasks due this week"
and it writes them, or make one in the filter bar: each end of a date filter is a date, today,
or a number of days from or before today, so "due in the next 7 days" is from today to 7 days
from today (#846). A bound the date editor can't hold (a strict "before", `lt`) shows as a
fixed chip beside it ("due < tomorrow"). They are `query-nodes`' own, so a chat model or any other caller over
MCP can use them too, and means the same day. They need an Engine with #843: an older one
compares them as text and finds nothing.

### Leaving a task plugin

Task tools were built so a vault that keeps its tasks as notes can do without a separate task
plugin (#814). What takes the place of what:

| A task plugin's | Here |
| --- | --- |
| Chips or cards for links to tasks | Task chips, fuller with **Fuller task chips** |
| A task card and a relationships block drawn inside a task note | The related-notes panel, beside the note |
| Create and edit dialogs | The task dialog |
| A right-click menu | The chip menu |
| "Convert to task" on a line | Convert line to task |
| Views of tasks (Today, Upcoming, a board, a calendar) | Boards, which draw tables, lists, Kanban boards and calendars; **Create the Tasks board** saves a starter set |

Not here, on purpose: recurring tasks, time tracking, a pomodoro timer, reminders, an archive
tag, and parsing dates or contexts out of a converted line. The fields such a plugin wrote
stay in your notes untouched.

To switch over, once Engine has the vault-map change and your task kind's schema holds the
defaults you want (a scheduled day of `$now`, for one):

1. Name your task fields in the vault map: `taskProjectField`, `taskBlockedByField`,
   `taskCompletedField` (`update-settings` on the `vault` domain, or `Settings/Vault.md`).
2. Turn on **Task chips in notes**, **Fuller task chips** and **Task tools**, and bind your
   hotkeys.
3. Run **Create the Tasks board** for a starter set of views, and change them to suit.
4. While both plugins are on, turn off the other plugin's own drawing of task links, or both
   will replace the same link.
5. Disable the other plugin when you no longer miss it. Its view files stop drawing; its
   fields and your task notes are unchanged.

## Wiki reading presentation

Reading view and rendered wiki previews (including embeds) show headings for known
Engine section markers and inset paragraphs beginning **Existing wiki action
(retained verbatim):**. This presentation uses existing `types: [wiki]` frontmatter
(the wiki kind, `wikiType`, in Engine's vault map; when it is none nothing is presented)
and renderer source context. It preserves prose, links, action text, order and stored
Markdown; it makes no Engine or model calls and does not change freshness results.
Source editing keeps the existing marker text. Headings are skipped for unknown,
malformed or empty sections, and when renderer context cannot locate them safely.

![Wiki reading presentation with fictional content](docs/images/wiki-reading-preview.png)

This synthetic browser preview uses the plugin processor and CSS. Actual Obsidian
callback/source-range behavior and theme compatibility still need a host check.

## Package layout

| Path | Responsibility |
| --- | --- |
| `src/main.ts` | Plugin lifecycle, views, commands, pings, and model-management entrypoints |
| `src/engine/` | MCP transport, typed clients, settings/catalog access, active-document scope, and what is known of Engine without waiting: the vault map, the type key, the task kind's schema, the types and their fields, and the copy of them kept across restarts |
| `src/chat/` | Chat view, in-process AI SDK transport, context assembly, persistence, and tool wiring |
| `src/boards/` | Board view, composition, interpretation, persistence, note-following, and operations; the starter Tasks board (`tasks-board.ts`) |
| `src/provenance/` | Current-note resolution and Obsidian sidebar integration for retained provenance |
| `src/wiki/` | Render-only presentation of existing wiki section markers and retained actions, and the Create project wiki, Create topic wiki from this note and Build dossier commands |
| `src/search/` | Search modes, Engine adapter, and Obsidian modal |
| `src/chips/` | Chips: the source (Obsidian's frontmatter, edits through the task writer or through Engine), the right-click menus (`field-menu.ts` builds the one for a type's fields), the Edit fields dialog, and drawing chips in notes (Reading view post-processor, Live Preview editor extension) |
| `src/tasks/` | Task tools: the one module that writes notes (`task-writer.ts`), reading a line as a task, what a new task note holds, the task dialog (its form worked out from the schema, the note picker), the day menu, and the commands |
| `src/related/` | The related-notes panel: its view, and how notes relate, worked out from Obsidian's cache and its index of links |
| `src/models/` | Model discovery, catalog management, and modals |
| `src/llm/` | Catalog-to-provider resolution and Engine streaming-relay fetch |
| `src/view/` | General query-card view |
| `test/` | Vitest and React Testing Library coverage mirroring the source domains |

## Development

Start the esbuild watcher:

```bash
npm run dev -w vault-obsidian
```

Build and test:

```bash
npm run build -w vault-obsidian
npm test -w vault-obsidian
```

The plugin imports shared packages but never Engine or Curator source. Changes to chat
messages, board/card specs, conversation state, or MCP envelopes may affect several
packages; run the root dependency check and relevant shared-package tests for those
changes.

Generated `main.js` is ignored by Git. Do not commit local `data.json`, vault contents,
or provider keys.

## License

MIT
