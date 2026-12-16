import { ItemView, TFile, type WorkspaceLeaf } from 'obsidian';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type VaultEnginePlugin from '../main.js';
import { RelatedPanel } from './RelatedPanel.js';

/** Its name from when it listed only tasks (#814): saved layouts hold the panel under it. */
export const VIEW_TYPE_RELATED_PANEL = 'vault-task-panel';

/** The related-notes panel's sidebar view (#814, #870). It follows the note being edited, as the wiki
 *  panel does. */
export class RelatedPanelView extends ItemView {
  private root: Root | null = null;
  private path: string | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: VaultEnginePlugin) {
    super(leaf);
  }

  getViewType(): string { return VIEW_TYPE_RELATED_PANEL; }
  getDisplayText(): string { return 'Related notes'; }
  getIcon(): string { return 'network'; }

  async onOpen(): Promise<void> {
    this.contentEl.classList.add('vt-panel-view');
    this.root = createRoot(this.contentEl);
    // A renamed note is the same note: keep showing it. A moved folder is covered: Obsidian sends
    // a rename for each note inside it, after the folder's own (seen in Obsidian 1.15.1).
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (oldPath === this.path) { this.path = file.path; this.draw(); }
    }));
    this.path = this.plugin.activeNotePath() ?? this.path;
    // The lists are by type, whatever the setting for chips says: what the types are is read for them.
    this.plugin.noteTypes.refresh();
    this.draw();
  }

  async onClose(): Promise<void> {
    this.root?.unmount();
    this.root = null;
  }

  /** Show the notes related to the note now being edited. Focusing a sidebar changes nothing. */
  follow(path: string | null): void {
    if (!path || path === this.path) return;
    this.path = path;
    this.draw();
  }

  private file(path: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? file : null;
  }

  /** Draw again: the note, or a setting the panel reads, changed. */
  draw(): void {
    const plugin = this.plugin;
    const shown = this.path === null ? null : this.file(this.path);
    this.root?.render(createElement(RelatedPanel, {
      note: shown ? { path: shown.path, title: shown.basename } : null,
      chips: plugin.taskChips,
      relations: plugin.noteRelations,
      tools: plugin.settings.taskTools,
      onEdit: (path) => { const file = this.file(path); if (file) plugin.openTask({ mode: 'edit', file }); },
      onNew: (parentPath) => {
        const parent = this.file(parentPath);
        const field = plugin.taskChips.vocabulary().taskProjectField;
        if (!parent || field === null) return;
        // Filed under this note: its link in the project field, as the dialog's picker would write it.
        plugin.openTask({ mode: 'create', preset: { [field]: [`[[${this.app.metadataCache.fileToLinktext(parent, '', true)}]]`] } });
      },
      onOpen: (path) => { const file = this.file(path); if (file) void this.app.workspace.getLeaf(false).openFile(file); },
    }));
  }
}
