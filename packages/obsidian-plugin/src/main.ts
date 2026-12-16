import {
  ProvenanceView,
  VIEW_TYPE_PROVENANCE,
  type ProvenanceMode,
} from './provenance/provenance-view.js';
import { LastMarkdownTarget } from './provenance/note-target.js';
import { FORMER_PLUGIN_NOTICE, formerPluginOn } from './former-id.js';
import { Keymap, MarkdownView, Plugin, Notice, TFile, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import { connectEngine } from './engine/transport.js';
import { makeEngineClient } from './engine/client.js';
import { runChatStream, SYSTEM_PROMPT, providerAvailability } from '@vault/chat-core';
import { buildToolSet } from './chat/tools.js';
import { makeRelayModel } from './llm/relay-model.js';
import { PluginSettingsClient } from './engine/settings-client.js';
import { DEFAULT_SETTINGS, hasProviderKey, mergeSettings, providerKeys, type VaultPluginSettings } from './settings.js';
import { VaultSettingTab } from './settings-tab.js';
import { EngineView, VIEW_TYPE_ENGINE } from './view/engine-view.js';
import { ChatView, VIEW_TYPE_CHAT } from './chat/chat-view.js';
import { BoardView, VIEW_TYPE_BOARD } from './boards/board-view.js';
import { VaultSearchModal } from './search/search-modal.js';
import { makeEngineSearcher } from './search/searcher.js';
import { DiscoverModelsModal } from './models/discover-modal.js';
import { makeModelService } from './models/discover-service.js';
import { presentWikiReadingView } from './wiki/presentation.js';
import { BoardSync } from './boards/board-sync.js';
import { ProjectWikiIndex, pluginProjectWikiSources } from './wiki/project-wikis.js';
import { VaultMapIndex, readVaultMap, readVaultMapOver } from './engine/vault-map.js';
import { EngineTypeKey, readEngineTypeKey } from './engine/type-key.js';
import { CreateWikiModal } from './wiki/create-wiki-modal.js';
import { DossierModal, dossierKindOf, offersDossier } from './wiki/dossier-modal.js';
import { isTask, type NoteKind } from '@vault/viz-ui';
import { CreateTopicWikiModal, engineNoteByPath } from './wiki/create-topic-wiki-modal.js';
import { ObsidianTaskChips } from './chips/task-chips.js';
import { chipReadingView, noteChipsExtension, type NoteChipDeps } from './chips/note-chips.js';
import { TaskSchemaIndex, readTaskSchemaOver } from './engine/task-schema.js';
import { NoteTypesIndex, readNoteTypesOver, type FieldRule } from './engine/note-types.js';
import { lastKnownFrom, type LastKnown } from './engine/last-known.js';
import { TaskWriter, taskKind, writeNoteFields, writeTaskFields, type TaskKind } from './tasks/task-writer.js';
import { RightClick } from './chips/right-click.js';
import { convertLineToTask } from './tasks/convert-line.js';
import { openTaskModal, type TaskModalDeps, type TaskModalInput } from './tasks/task-modal.js';
import { taskTarget } from './tasks/target.js';
import { pickDay } from './tasks/day-menu.js';
import { makeBoardClient } from '@vault/board-core';
import { makeTasksBoard, TASKS_BOARD_NAME } from './boards/tasks-board.js';
import { NoteRelations } from './related/relations.js';
import { RelatedPanelView, VIEW_TYPE_RELATED_PANEL } from './related/related-panel-view.js';

export default class VaultEnginePlugin extends Plugin {
  private readonly inspectionTarget = new LastMarkdownTarget();
  private inspectionSequence = 0;
  private inspectionConnection = { url: '', token: '', curatorUrl: '', curatorToken: '' };
  settings: VaultPluginSettings = { ...DEFAULT_SETTINGS };
  /** Shared by every chat and Boards pane: a pin and a pane edit can't drop each other (#287). */
  readonly boardSync = new BoardSync();
  /** Which notes can take a new project wiki, known without waiting (#384). */
  readonly projectWikis = new ProjectWikiIndex(() => pluginProjectWikiSources(this.settings));
  /** Engine's vault map, known without waiting: the names views, presets and prompts read (#449). */
  readonly vaultMap = new VaultMapIndex(() => readVaultMapOver(this.settings));
  /** The frontmatter key Engine keeps a note's types in (#445). Reading views shown before
   *  it was read used `types`, so they are rendered again when it turns out to be another. */
  readonly typeKey = new EngineTypeKey(() => readEngineTypeKey(this.settings), Date.now, () => {
    this.rerenderReadingViews();
    this.taskChips.changed();
    this.rememberEngineNames();
  });
  /** The task kind's schema, known without waiting (#814): the fields and defaults a new task gets. */
  readonly taskSchema = new TaskSchemaIndex(
    type => readTaskSchemaOver(this.settings, type), () => this.vaultMap.current().vault.taskType);
  /** The types the vault defines, known without waiting (#869): the icon a chip has for each. Read
   *  only while "Chips for every type" is on or the related-notes panel is open. */
  readonly noteTypes = new NoteTypesIndex(() => readNoteTypesOver(this.settings));
  /** The one writer of the task tools (#814): it makes task notes inside Obsidian, so it works offline. */
  readonly taskWriter = new TaskWriter(this.app, {
    // Asking for the type key starts its read, so a first use of a task command fetches it.
    ready: () => {
      this.vaultMap.refresh();
      this.typeKey.current();
      return this.vaultMap.isFromEngine() && this.typeKey.isFromEngine();
    },
    vault: () => { const map = this.vaultMap.current(); return { vault: map.vault, timeZone: map.timeZone }; },
    typeKey: () => this.typeKey.current(),
    schema: () => { this.taskSchema.refresh(); return this.taskSchema.current(); },
  });
  private rememberTimer: number | null = null;
  private creatingTasksBoard = false;
  /** Links to tasks drawn as task chips in chat, Boards and notes (#564): one source, so a tick
   *  anywhere moves every chip for that task. Reads and writes the frontmatter Obsidian has. */
  readonly taskChips = new ObsidianTaskChips(this.app, {
    vault: () => { const map = this.vaultMap.current(); return { vocabulary: map.vault, timeZone: map.timeZone }; },
    typeKey: () => this.typeKey.current(),
    details: () => this.settings.taskChipDetails,
    types: () => this.noteTypes.byName(),
    everyType: () => this.settings.chipsForEveryType,
    write: (file, fields, seen) => writeTaskFields(this.app, file, fields, seen, this.currentTaskKind()),
    writeNote: (file, fields, seen, rule) => writeNoteFields(this.app, file, fields, seen, this.currentTaskKind(), rule),
    rule: () => this.fieldRule(),
    engine: () => this.settings.engineUrl,
    tools: () => this.settings.taskTools,
    edit: file => this.openTask({ mode: 'edit', file }),
    pickDay: (title, current) => pickDay(this.app, title, current),
  });
  private currentTaskKind(): TaskKind {
    const map = this.vaultMap.current();
    return taskKind(this.typeKey.current(), map.vault, map.timeZone);
  }
  /** Which fields of a note that is no task may be edited (#869): those the vault's schemas define.
   *  None while the types known are not this Engine's: not read yet, or the address was just changed. */
  private fieldRule(): FieldRule | null {
    if (!this.noteTypes.isFromEngine()) return null;
    return { types: this.noteTypes.byName(), wikiType: this.vaultMap.current().vault.wikiType, typeKey: this.typeKey.current() };
  }
  /** How notes relate to each other, for the related-notes panel: worked out when a panel asks. */
  readonly noteRelations = new NoteRelations(this.app, this.taskChips, () => this.noteTypes.byName());

  async onload(): Promise<void> {
    if (formerPluginOn(this.app)) {
      new Notice(FORMER_PLUGIN_NOTICE, 0);
      return;
    }
    await this.loadSettings();
    // First: it puts the names last read from Engine in place, before anything reads them.
    this.registerTasks();
    this.registerMarkdownPostProcessor((el, ctx) => {
      this.vaultMap.refresh();
      presentWikiReadingView(el, ctx, this.vaultMap.current().vault.wikiType, this.typeKey.current());
    });
    this.registerTaskChips();
    // A read of the vault map that changes the wiki kind re-renders open reading views, so a note
    // rendered before the read gains or loses its wiki presentation.
    let wikiType = this.vaultMap.current().vault.wikiType;
    this.register(this.vaultMap.subscribe(() => {
      const next = this.vaultMap.current().vault.wikiType;
      if (next === wikiType) return;
      wikiType = next;
      for (const leaf of this.app.workspace.getLeavesOfType('markdown'))
        if (leaf.view instanceof MarkdownView) leaf.view.previewMode?.rerender(true);
    }));
    this.vaultMap.refresh();
    this.inspectionConnection = { url: this.settings.engineUrl, token: this.settings.token,
      curatorUrl: this.settings.curatorUrl, curatorToken: this.settings.curatorToken };
    this.inspectionTarget.record(this.app.workspace.activeLeaf);
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
      this.inspectionTarget.record(leaf);
      // The wiki panel follows the note being edited; focusing a sidebar changes nothing.
      if (leaf?.view instanceof MarkdownView) this.followActiveNote();
    }));
    this.register(() => this.inspectionTarget.clear());
    this.registerView(VIEW_TYPE_PROVENANCE, leaf => new ProvenanceView(leaf, this));
    // The wiki panel (#545). The commands keep their ids, which hotkeys are saved under.
    this.addCommand({ id: 'inspect-current-note', name: 'Open wiki panel', callback: () => void this.inspectCurrentNote() });
    this.addCommand({
      id: 'review-current-note-impact',
      name: 'Show pages built from current note',
      callback: () => void this.reviewCurrentNoteImpact(),
    });
    this.addCommand({
      id: 'create-project-wiki',
      name: 'Create project wiki',
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!this.offersCreateWiki(file)) return false;
        if (!checking) this.openCreateWiki(file);
        return true;
      },
    });
    this.addCommand({
      id: 'build-dossier',
      name: 'Build dossier for this note',
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!this.offersBuildDossier(file)) return false;
        if (!checking) this.openDossier(file);
        return true;
      },
    });
    this.addCommand({
      id: 'create-topic-wiki',
      name: 'Create topic wiki from this note',
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!this.offersTopicWiki(file)) return false;
        if (!checking) this.openTopicWiki(file);
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (this.offersCreateWiki(file))
        menu.addItem(item => item.setTitle('Create project wiki').setIcon('book-plus').onClick(() => this.openCreateWiki(file)));
      if (this.offersTopicWiki(file))
        menu.addItem(item => item.setTitle('Create topic wiki from this note').setIcon('library').onClick(() => this.openTopicWiki(file)));
      if (this.offersBuildDossier(file))
        menu.addItem(item => item.setTitle('Build dossier').setIcon('contact').onClick(() => this.openDossier(file)));
    }));
    // Warms what the command and the menu read, so they're current by the time they're opened.
    this.registerEvent(this.app.workspace.on('file-open', file => { this.offersCreateWiki(file); this.followActiveNote(); }));

    this.registerView(VIEW_TYPE_ENGINE, (leaf) => new EngineView(leaf, this));
    this.registerView(VIEW_TYPE_CHAT, (leaf) => new ChatView(leaf, this));
    this.registerView(VIEW_TYPE_BOARD, (leaf) => new BoardView(leaf, this));
    this.addRibbonIcon('database', 'Open Remembrancer', () => void this.activateView(VIEW_TYPE_ENGINE));
    this.addRibbonIcon('message-square', 'Open Vault Chat', () => void this.activateView(VIEW_TYPE_CHAT));
    this.addRibbonIcon('layout-dashboard', 'Open Vault Boards', () => void this.activateView(VIEW_TYPE_BOARD));
    this.addRibbonIcon('search', 'Search vault', () => this.openSearch());
    this.addSettingTab(new VaultSettingTab(this.app, this));

    this.addCommand({ id: 'open-vault-engine-view', name: 'Open Remembrancer view', callback: () => void this.activateView(VIEW_TYPE_ENGINE) });
    this.addCommand({ id: 'open-vault-chat-view', name: 'Open Vault Chat view', callback: () => void this.activateView(VIEW_TYPE_CHAT) });
    this.addCommand({ id: 'open-vault-boards-view', name: 'Open Vault Boards view', callback: () => void this.activateView(VIEW_TYPE_BOARD) });
    this.addCommand({ id: 'open-vault-search', name: 'Search vault', callback: () => this.openSearch() });
    this.addCommand({ id: 'ping-engine', name: 'Ping engine (vault-stats)', callback: () => void this.pingEngine() });
    this.addCommand({ id: 'chat-ping', name: 'Chat ping (one Fireworks turn)', callback: () => void this.chatPing() });
    this.addCommand({ id: 'discover-models', name: 'Discover models', callback: () => this.openDiscoverModels() });
    this.addCommand({ id: 'manage-models', name: 'Manage models', callback: () => void this.openManageModels() });
  }

  async loadSettings(): Promise<void> {
    this.settings = mergeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    // What was remembered of Engine's names came from the Engine at the old address.
    if (this.inspectionConnection.url !== this.settings.engineUrl) delete this.settings.lastKnown;
    await this.saveData(this.settings);
    const engineChanged = this.inspectionConnection.url !== this.settings.engineUrl || this.inspectionConnection.token !== this.settings.token;
    if (engineChanged
      || this.inspectionConnection.curatorUrl !== this.settings.curatorUrl || this.inspectionConnection.curatorToken !== this.settings.curatorToken) {
      this.inspectionSequence++;
      this.inspectionConnection = { url: this.settings.engineUrl, token: this.settings.token,
        curatorUrl: this.settings.curatorUrl, curatorToken: this.settings.curatorToken };
      this.projectWikis.reset();
      // The vault map, the types and the task schema came from the old Engine.
      if (engineChanged) { this.vaultMap.reset(); this.taskSchema.reset(); this.noteTypes.forget(); this.refreshNoteTypes(); }
      this.typeKey.reset();
      // Unless the address is the same and only the credentials changed: then the kept copy is
      // still this Engine's, and stays in use until it answers (it was dropped above otherwise).
      this.seedLastKnown();
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PROVENANCE)) {
        if (leaf.view instanceof ProvenanceView) leaf.view.connectionSettingsChanged();
      }
    }
  }

  /** The vault path of the Markdown note last active in the editor, which the wiki panel follows. */
  activeNotePath(): string | null {
    return this.inspectionTarget.currentPath();
  }

  /** Move every unpinned wiki panel to the active note (#545). */
  private followActiveNote(): void {
    const path = this.inspectionTarget.currentPath();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PROVENANCE))
      if (leaf.view instanceof ProvenanceView) leaf.view.follow(path);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_RELATED_PANEL))
      if (leaf.view instanceof RelatedPanelView) leaf.view.follow(path);
  }

  async inspectCurrentNote(): Promise<void> {
    await this.openProvenanceForCurrentNote('output');
  }

  async reviewCurrentNoteImpact(): Promise<void> {
    await this.openProvenanceForCurrentNote('source-impact');
  }

  private async openProvenanceForCurrentNote(
    mode: ProvenanceMode,
  ): Promise<void> {
    this.inspectionTarget.record(this.app.workspace.activeLeaf);
    const path = this.inspectionTarget.currentPath();
    const sequence = ++this.inspectionSequence;
    const workspace = this.app.workspace;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_PROVENANCE)[0] ?? workspace.getRightLeaf(false);
    if (!leaf) return;
    try {
      if (!(leaf.view instanceof ProvenanceView)) await leaf.setViewState({ type: VIEW_TYPE_PROVENANCE, active: false });
      if (sequence !== this.inspectionSequence) return;
      if (leaf.view instanceof ProvenanceView)
        await leaf.view.inspectPath(path, mode);
      if (sequence === this.inspectionSequence) await workspace.revealLeaf(leaf);
    } catch { new Notice('Could not open the wiki panel'); }
  }

  /** Run the post-processors again on every open Reading view. */
  /** Task chips (#564): they follow the notes Obsidian reads and the vault map's names, and are
   *  drawn in notes (Reading view and Live Preview) when a setting for it is on: for links to
   *  tasks, or to notes of every type the vault defines (#869). */
  private registerTaskChips(): void {
    const inNotes = () => this.settings.taskChipsInNotes || this.settings.chipsForEveryType;
    // A Reading view draws its task chips once, for the links that were tasks then. Draw open ones
    // again when that could have changed for many links at once: Obsidian's first full read of the
    // vault (notes restored at startup can render before it), and a new task kind in the vault map.
    const redrawReading = () => { if (inNotes()) this.rerenderReadingViews(); };
    let indexed = false;
    this.registerEvent(this.app.metadataCache.on('changed', file => this.taskChips.fileChanged(file.path)));
    this.registerEvent(this.app.metadataCache.on('resolved', () => {
      this.taskChips.changed();
      if (!indexed) { indexed = true; redrawReading(); }
    }));
    this.registerEvent(this.app.vault.on('rename', () => this.taskChips.changed()));
    this.registerEvent(this.app.vault.on('delete', () => this.taskChips.changed()));
    let taskType = this.vaultMap.current().vault.taskType;
    this.register(this.vaultMap.subscribe(() => {
      this.taskChips.changed();
      const next = this.vaultMap.current().vault.taskType;
      if (next === taskType) return;
      taskType = next;
      redrawReading();
    }));
    // The types: chips of every kind follow them by themselves. Asked for again as notes are opened,
    // which reads them only when the last read has gone stale.
    this.register(this.noteTypes.subscribe(() => { this.taskChips.changed(); this.rememberEngineNames(); }));
    this.registerEvent(this.app.workspace.on('file-open', () => this.refreshNoteTypes()));
    this.refreshNoteTypes();
    const noteChips: NoteChipDeps = {
      chips: this.taskChips,
      enabled: inNotes,
      open: (link, sourcePath, event) => { void this.app.workspace.openLinkText(link, sourcePath, event ? Keymap.isModEvent(event) : false); },
    };
    // A chip in a note is Obsidian's link, with Obsidian's menu: the note's fields join it (#869),
    // in every menu Obsidian opens for a link.
    const rightClick = new RightClick(this);
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file, source) => {
      if (source === 'link-context-menu' && file instanceof TFile && file.extension.toLowerCase() === 'md')
        this.taskChips.addToLinkMenu(menu, file, rightClick.point());
    }));
    this.registerMarkdownPostProcessor((el, ctx) => chipReadingView(el, ctx, noteChips));
    this.registerEditorExtension(noteChipsExtension(noteChips));
  }

  /**
   * Task tools (#814). Two things, both here so `onload` has one call to make:
   *
   * - What the plugin last read from Engine (the vault map, the type key, the vault's types, the task
   *   kind's schema) is put in place before Engine answers, and kept in `data.json` whenever a read changes it. After
   *   a restart with Engine unreachable, chips and task tools still use the vault's own names.
   * - The task commands, each shown only while the "Task tools" setting is on, and the related-notes
   *   panel, which lists a note's tasks among the rest.
   */
  private registerTasks(): void {
    this.seedLastKnown();
    this.register(this.vaultMap.subscribe(() => {
      this.rememberEngineNames();
      // Another task kind has another schema.
      if (this.settings.taskTools) this.taskSchema.refresh();
    }));
    this.register(this.taskSchema.subscribe(() => this.rememberEngineNames()));
    this.register(() => { if (this.rememberTimer !== null) window.clearTimeout(this.rememberTimer); });
    if (this.settings.taskTools) this.taskSchema.refresh();

    // The related-notes panel (#870) is about every note, so no setting turns it off. Its view type
    // and its command keep the names it had as the task panel: layouts and hotkeys are saved under them.
    this.registerView(VIEW_TYPE_RELATED_PANEL, leaf => new RelatedPanelView(leaf, this));
    this.addCommand({
      id: 'open-task-panel',
      name: 'Open related notes panel',
      callback: () => void this.activateView(VIEW_TYPE_RELATED_PANEL),
    });
    this.addCommand({
      id: 'create-task',
      name: 'Create task',
      checkCallback: (checking) => {
        if (!this.settings.taskTools) return false;
        if (!checking) this.openTask({ mode: 'create' });
        return true;
      },
    });
    this.addCommand({
      id: 'edit-task',
      name: 'Edit task',
      checkCallback: (checking) => {
        if (!this.settings.taskTools) return false;
        const file = taskTarget(this.app, this.taskChips, this.app.workspace.activeEditor?.editor ?? null, this.app.workspace.getActiveFile());
        if (file === null) return false;
        if (!checking) this.openTask({ mode: 'edit', file });
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (!this.settings.taskTools || !(file instanceof TFile) || file.extension.toLowerCase() !== 'md') return;
      if (!isTask(this.taskChips.factsOf(file), this.taskChips.vocabulary())) return;
      menu.addItem(item => item.setTitle('Edit task').setIcon('pencil').onClick(() => this.openTask({ mode: 'edit', file })));
    }));
    this.addCommand({
      id: 'create-tasks-board',
      name: 'Create the Tasks board',
      checkCallback: (checking) => {
        if (!this.settings.taskTools) return false;
        if (!checking) void this.createTasksBoard();
        return true;
      },
    });
    this.addCommand({
      id: 'convert-line-to-task',
      name: 'Convert line to task',
      editorCheckCallback: (checking, editor, ctx) => {
        if (!this.settings.taskTools) return false;
        if (!checking) {
          void convertLineToTask(this.app, editor, ctx.file?.path ?? '', {
            writer: this.taskWriter,
            schema: () => this.taskSchema.current(),
            vault: () => { const map = this.vaultMap.current(); return { vault: map.vault, timeZone: map.timeZone }; },
            notify: message => { new Notice(message); },
          });
        }
        return true;
      },
    });
  }

  /**
   * Make the starter Tasks board (#814) and show the Boards pane. A board is Engine's, so this
   * needs Engine, and the names its views use are read from it first.
   */
  private async createTasksBoard(): Promise<void> {
    // One at a time: a second run started before the first has saved would find no Tasks board
    // either, and make another.
    if (this.creatingTasksBoard) return;
    this.creatingTasksBoard = true;
    let conn;
    try {
      conn = await connectEngine(this.settings.engineUrl, this.settings.token);
      const { vault } = await readVaultMap(conn.call);
      const result = await makeTasksBoard(makeBoardClient(conn.call), vault, () => crypto.randomUUID());
      if (result.made) new Notice(`Made the board “${TASKS_BOARD_NAME}” with ${result.views} views.`);
      else if (result.reason === 'exists') new Notice(`A board named “${TASKS_BOARD_NAME}” is there already.`);
      else { new Notice('Your vault map names no task kind, so there is nothing to put on a Tasks board.'); return; }
      // The open Boards pane shows it, or the one this opens does (#847).
      this.boardSync.show(result.id);
      await this.activateView(VIEW_TYPE_BOARD);
    } catch (e) {
      new Notice(`Couldn't make the Tasks board: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      await conn?.close().catch(() => {});
      this.creatingTasksBoard = false;
    }
  }

  /** Put the names last read from the Engine at this address in place, until it answers again. */
  private seedLastKnown(): void {
    const known = lastKnownFrom(this.settings.lastKnown, this.settings.engineUrl);
    if (!known) return;
    this.vaultMap.seed(known.vaultMap);
    this.typeKey.seed(known.typeKey);
    this.taskSchema.seed(known.taskSchema);
    if (known.noteTypes !== null) this.noteTypes.seed(known.noteTypes);
  }

  /** The "Task tools" setting changed: an open panel has its buttons for tasks, or not. */
  redrawRelatedPanels(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_RELATED_PANEL))
      if (leaf.view instanceof RelatedPanelView) leaf.view.draw();
  }

  /** Whether the vault's types are needed: by chips for every type, or by an open panel, which lists
   *  notes by type. */
  private needsNoteTypes(): boolean {
    return this.settings.chipsForEveryType || this.app.workspace.getLeavesOfType(VIEW_TYPE_RELATED_PANEL).length > 0;
  }

  /** Read the vault's types when they are stale, while something needs them. */
  refreshNoteTypes(): void {
    if (this.needsNoteTypes()) this.noteTypes.refresh();
  }

  /** Open the task dialog: a new task, or an existing one to edit (#814). */
  openTask(input: TaskModalInput): void {
    const deps: TaskModalDeps = {
      writer: this.taskWriter,
      schema: () => this.taskSchema.current(),
      vault: () => { const map = this.vaultMap.current(); return { vault: map.vault, timeZone: map.timeZone }; },
      typeKey: () => this.typeKey.current(),
      notify: (message) => { new Notice(message); },
    };
    openTaskModal(this.app, deps, input);
  }

  /** Keep what was read from Engine for the next start (registerTasks), a moment after it changes. */
  private rememberEngineNames(): void {
    if (this.rememberTimer !== null) window.clearTimeout(this.rememberTimer);
    this.rememberTimer = window.setTimeout(() => {
      this.rememberTimer = null;
      void (async () => {
        const engineUrl = this.settings.engineUrl;
        // Wait for the reads on their way: a map or a key that lands equal to what is shown tells
        // no one, so a copy skipped now would never be taken.
        await this.vaultMap.load();
        const typeKey = await this.typeKey.load();
        if (this.needsNoteTypes()) await this.noteTypes.load();
        // Only what this Engine answered: after a change of address the old map is still shown
        // until the new one is read, and must not be kept under the new address. And only whole:
        // a copy with the map but a guessed type key would read no note's types after a restart.
        if (engineUrl !== this.settings.engineUrl || !this.vaultMap.isRead() || !this.typeKey.isKnown()) return;
        const next: LastKnown = {
          engineUrl, vaultMap: this.vaultMap.current(), typeKey, taskSchema: this.taskSchema.current(),
          noteTypes: this.noteTypes.isFromEngine() ? this.noteTypes.current() : null,
        };
        if (JSON.stringify(next) === JSON.stringify(this.settings.lastKnown)) return;
        this.settings.lastKnown = next;
        // The settings as they are, without saveSettings' connection checks: nothing the user set changed.
        await this.saveData(this.settings);
      })();
    }, 1_000);
  }

  /** A setting for chips changed: draw open notes again, with or without them. */
  redrawNoteChips(): void {
    this.rerenderReadingViews();
    this.taskChips.changed();
  }

  private rerenderReadingViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof MarkdownView) leaf.view.previewMode.rerender(true);
    }
  }

  /** The create commands the wiki panel offers on the note at this vault path: those its command palette
   *  and context menu would offer. */
  wikiCreation(path: string | null): { project?: () => void; topic?: () => void } {
    const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    return {
      ...(this.offersCreateWiki(file) ? { project: () => this.openCreateWiki(file) } : {}),
      ...(this.offersTopicWiki(file) ? { topic: () => this.openTopicWiki(file) } : {}),
    };
  }

  /** A Markdown project note without a wiki, with a Curator configured: where "Create project wiki" is offered. */
  private offersCreateWiki(file: TAbstractFile | null): file is TFile {
    if (!this.offersTopicWiki(file)) return false;
    return this.projectWikis.offers(this.app.metadataCache.getFileCache(file)?.frontmatter?.[this.typeKey.current()], file.basename);
  }

  /** Any Markdown note, with a Curator configured: where "Create topic wiki from this note" is offered.
   *  The panel's free check says when a note can't start one. */
  private offersTopicWiki(file: TAbstractFile | null): file is TFile {
    if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') return false;
    return !!this.settings.curatorUrl.trim() && !!this.settings.curatorToken.trim();
  }

  /** A note of an entity kind (a person, a company; not a project), with a Curator configured: where
   *  "Build dossier" is offered (#715). The vault map is the last one read; the dry run decides. */
  private offersBuildDossier(file: TAbstractFile | null): file is TFile {
    if (!this.offersTopicWiki(file)) return false;
    this.vaultMap.refresh();
    return offersDossier(this.app.metadataCache.getFileCache(file)?.frontmatter?.[this.typeKey.current()], this.vaultMap.current().vault);
  }

  private openDossier(file: TFile): void {
    new DossierModal(this.app, {
      noteTitle: file.basename, notePath: file.path, endpoint: this.settings.curatorUrl, token: this.settings.curatorToken,
      note: engineNoteByPath(this.settings.engineUrl, this.settings.token),
      onOpenPage: title => this.openNoteTitled(title, file.path),
      onClosed: () => {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PROVENANCE))
          if (leaf.view instanceof ProvenanceView) leaf.view.readStatusAgain();
      },
    }).open();
  }

  /** The wiki panel's read of a note's kind for its dossier (#554), from the vault map last read. */
  dossierKind(types: readonly string[]): NoteKind | null {
    this.vaultMap.refresh();
    return dossierKindOf(types, this.vaultMap.current().vault);
  }

  /** Opens a note by its title only if it is in the vault: an unresolved link isn't created. */
  openNoteTitled(title: string, sourcePath: string): void {
    const page = this.app.metadataCache.getFirstLinkpathDest(title, sourcePath);
    if (!(page instanceof TFile) || page.extension.toLowerCase() !== 'md') {
      new Notice(`"${title}" isn't in this vault yet.`);
      return;
    }
    void this.app.workspace.getLeaf(false).openFile(page);
  }

  private openTopicWiki(file: TFile): void {
    new CreateTopicWikiModal(this.app, {
      noteTitle: file.basename, notePath: file.path, endpoint: this.settings.curatorUrl, token: this.settings.curatorToken,
      note: engineNoteByPath(this.settings.engineUrl, this.settings.token),
      onOpenWiki: title => this.openWikiHome(title, file.path),
    }).open();
  }

  private openCreateWiki(file: TFile): void {
    // Engine titles a note by its file name. A title can be shared across folders, so the Curator is
    // given the note's path, which Engine resolves to the one note.
    const project = file.basename;
    new CreateWikiModal(this.app, {
      project, projectRef: file.path, endpoint: this.settings.curatorUrl, token: this.settings.curatorToken,
      onRegistered: () => this.projectWikis.markHasWiki(project),
      onOpenWiki: () => this.openWikiHome(project, file.path),
    }).open();
  }

  /** Opens a wiki's home, "<title> Wiki", only if it's already in the vault: an unresolved link isn't created. */
  private openWikiHome(title: string, sourcePath: string): void {
    const home = this.app.metadataCache.getFirstLinkpathDest(`${title} Wiki`, sourcePath);
    if (!(home instanceof TFile) || home.extension.toLowerCase() !== 'md') {
      new Notice(`"${title} Wiki" isn't in this vault yet.`);
      return;
    }
    void this.app.workspace.getLeaf(false).openFile(home);
  }

  private openSearch(): void {
    new VaultSearchModal(this.app, makeEngineSearcher(this.settings)).open();
  }

  /** "Discover models" — provider-choice → debounced provider discovery → add-model. */
  private openDiscoverModels(): void {
    const service = makeModelService(this.settings);
    new DiscoverModelsModal(this.app, 'provider-choice', service, []).open();
  }

  /** "Manage models" — preload the catalog, then a substring-filtered enable/disable list. */
  private async openManageModels(): Promise<void> {
    const service = makeModelService(this.settings);
    try {
      const catalog = await service.catalog();
      new DiscoverModelsModal(this.app, 'catalog', service, catalog).open();
    } catch (e) {
      await service.close().catch(() => {});
      new Notice(`✗ ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async activateView(viewType: string): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(viewType)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf?.setViewState({ type: viewType, active: true });
    }
    if (leaf) workspace.revealLeaf(leaf);
  }

  private async pingEngine(): Promise<void> {
    let conn;
    try {
      conn = await connectEngine(this.settings.engineUrl, this.settings.token);
      const env = await makeEngineClient(conn.call).vaultStats();
      new Notice(env.ok ? `✓ ${env.data?.node_count ?? '?'} nodes` : `✗ ${env.error?.message ?? 'failed'}`);
    } catch (e) {
      new Notice(`✗ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      await conn?.close().catch(() => {});
    }
  }

  private async chatPing(): Promise<void> {
    if (!hasProviderKey(this.settings)) { new Notice('Set a model provider API key in settings first'); return; }
    let conn;
    try {
      conn = await connectEngine(this.settings.engineUrl, this.settings.token);
      const tools = await buildToolSet(conn);
      const keys = providerKeys(this.settings);
      const settingsClient = new PluginSettingsClient(conn.call); // throwaway — one-shot ping, no reuse across leaves
      const entry = await settingsClient.resolvedDefault(providerAvailability(keys));
      const model = makeRelayModel(entry, keys, {
        engineUrl: this.settings.engineUrl,
        token: this.settings.token,
      });
      const stream = runChatStream({
        model,
        system: SYSTEM_PROMPT,
        tools,
        maxSteps: 6,
        messages: [{ id: 'ping', role: 'user', parts: [{ type: 'text', text: 'Reply with exactly: pong' }] }] as never,
        onError: (e) => (e instanceof Error ? e.message : String(e)),
      });
      let text = '';
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value as { type?: string; delta?: string };
        if (chunk.type === 'text-delta') text += chunk.delta ?? '';
      }
      new Notice(text ? `✓ chat: ${text.slice(0, 80)}` : '✓ chat stream ok (no text parsed)');
    } catch (e) {
      new Notice(`✗ chat: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      await conn?.close().catch(() => {});
    }
  }
}
