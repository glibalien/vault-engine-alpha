import { Modal, type TFile } from 'obsidian';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { NoteCandidate } from './candidates.js';
import type { TaskFormModel } from './form-model.js';
import { TaskForm, type TaskFormState } from './TaskForm.js';

/**
 * A dialog around the form (TaskForm): the task dialog (#814), and "Edit fields" for a note of any
 * other type (#869). It reads, draws, and never loses what was typed without asking; what is read,
 * and where a save goes, is each dialog's own.
 */
export abstract class FormModal extends Modal {
  private root: Root | null = null;
  /** The form: set by the dialog, before or while it reads. */
  protected model: TaskFormModel = { top: [], rest: [] };
  protected initial: TaskFormState = { title: '', values: {}, body: '' };
  private dirty = false;
  private asking = false;
  /** A save is on its way: the dialog stays as it is until it ends. */
  private saving = false;
  private closing = false;

  protected abstract readonly heading: string;
  protected abstract readonly mode: 'create' | 'edit';
  /** Only the note's fields can be changed. */
  protected readonly fieldsOnly: boolean = false;

  /** Read what the form starts with; null to close without drawing one (having said why). */
  protected abstract read(): Promise<TaskFormState | null>;
  /** Save. Resolves to null when saved (having called `closeSaved`), else to why not, in words. */
  protected abstract save(state: TaskFormState): Promise<string | null>;
  protected abstract search(target: string | null, text: string): NoteCandidate[];
  protected abstract couldNotOpen(why: string): void;
  /** The note being edited; null for a new one. */
  protected abstract note(): TFile | null;

  override onOpen(): void {
    this.modalEl.classList.add('vt-modal');
    // The title element directly: `setTitle` is newer than the oldest Obsidian the plugin runs on.
    this.titleEl.textContent = this.heading;
    void this.load().catch((err: unknown) => {
      this.couldNotOpen(err instanceof Error ? err.message : String(err));
      this.close();
    });
  }

  private async load(): Promise<void> {
    const start = await this.read();
    if (this.closing) return;
    if (start === null) { this.close(); return; }
    this.initial = start;
    this.root = createRoot(this.contentEl);
    this.render();
  }

  protected render(): void {
    this.root?.render(createElement(TaskForm, {
      mode: this.mode,
      model: this.model,
      initial: this.initial,
      fieldsOnly: this.fieldsOnly,
      search: (target, text) => this.search(target, text),
      onSave: state => this.saveHeld(state),
      onCancel: () => this.close(),
      ...(this.note() === null ? {} : { onOpenNote: () => this.openNote() }),
      onDirty: (dirty) => { this.dirty = dirty; },
      askDiscard: this.asking,
      onDiscard: () => { if (this.saving) return; this.dirty = false; this.close(); },
      onKeep: () => { this.asking = false; this.render(); },
    }));
  }

  /** Esc, the × and a click outside all close a dialog: with changes not saved, ask first, and
   *  keep asking. Only Discard (or a save) closes a form that holds changes. While a save is on
   *  its way nothing closes it: a save cannot be called back, so "close without saving" would
   *  not be true. It closes itself when the save lands, and can be closed again when it fails. */
  override close(): void {
    if (this.saving) return;
    if (this.dirty) {
      if (!this.asking) { this.asking = true; this.render(); }
      return;
    }
    this.closing = true;
    super.close();
  }

  override onClose(): void {
    this.closing = true;
    this.root?.unmount();
    this.root = null;
  }

  private openNote(): void {
    const file = this.note();
    if (file === null) return;
    this.close();
    if (this.closing) void this.app.workspace.getLeaf(false).openFile(file);
  }

  /** The save landed: nothing typed is left to ask about. */
  protected closeSaved(): void {
    this.saving = false;
    this.dirty = false;
    this.close();
  }

  private async saveHeld(state: TaskFormState): Promise<string | null> {
    this.saving = true;
    try { return await this.save(state); } finally { this.saving = false; }
  }
}
