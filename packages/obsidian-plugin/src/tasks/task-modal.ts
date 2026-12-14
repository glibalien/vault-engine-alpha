import { Modal, parseYaml, type App, type TFile } from 'obsidian';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { VaultSettings } from '@vault/settings-registry';
import type { ViewVocabulary } from '@vault/viz-ui';
import type { TaskSchema } from '../engine/task-schema.js';
import { linkCandidates } from './candidates.js';
import { partsIn } from './day-time.js';
import { changedFields, formValuesFrom, givenFields, newTaskValues, taskFormModel, type FormValues, type TaskFormModel } from './form-model.js';
import { TaskForm, type TaskFormState } from './TaskForm.js';
import { splitNote, type TaskEdit, type TaskWriter } from './task-writer.js';

/**
 * The task dialog (#814): one dialog that makes a task and edits one without opening its note.
 * Its fields come from the task kind's schema. It reads what Obsidian has and saves through the
 * plugin's one writer, so it works when Engine can't be reached.
 */

export interface TaskModalDeps {
  writer: TaskWriter;
  schema(): TaskSchema | null;
  vault(): { vault: VaultSettings; timeZone: string | null };
  typeKey(): string;
  notify(message: string): void;
  now?(): Date;
}

export type TaskModalInput =
  | { mode: 'create'; title?: string; preset?: FormValues; onSaved?(file: TFile): void }
  | { mode: 'edit'; file: TFile; onSaved?(file: TFile): void };

/** Open the dialog, or say why task tools can't work now. */
export function openTaskModal(app: App, deps: TaskModalDeps, input: TaskModalInput): TaskModal | null {
  const unavailable = deps.writer.unavailable();
  const schema = deps.schema();
  if (unavailable !== null || schema === null) { deps.notify(unavailable ?? 'Task tools are not ready.'); return null; }
  const modal = new TaskModal(app, deps, schema, input);
  modal.open();
  return modal;
}

const SAVE_REFUSED = 'Not saved. The notice says why.';

export class TaskModal extends Modal {
  private root: Root | null = null;
  private dirty = false;
  private asking = false;
  /** A save is on its way: the dialog stays as it is until it ends. */
  private saving = false;
  private closing = false;
  private model: TaskFormModel;
  private initial: TaskFormState = { title: '', values: {}, body: '' };
  /** For an edit: the note's frontmatter as the dialog read it, which a save is checked against. */
  private seen: Record<string, unknown> = {};

  constructor(app: App, private readonly deps: TaskModalDeps, private readonly schema: TaskSchema, private readonly input: TaskModalInput) {
    super(app);
    this.model = taskFormModel(schema, deps.vault().vault);
  }

  override onOpen(): void {
    this.modalEl.classList.add('vt-modal');
    // The title element directly: `setTitle` is newer than the oldest Obsidian the plugin runs on.
    this.titleEl.textContent = this.input.mode === 'create' ? 'New task' : 'Edit task';
    void this.load().catch((err: unknown) => {
      this.deps.notify(`Couldn't open the task: ${err instanceof Error ? err.message : String(err)}`);
      this.close();
    });
  }

  /** The note as it is: what an edit is compared with, and checked against when it is saved. */
  private async readNote(file: TFile): Promise<void> {
    const text = await this.app.vault.read(file);
    // The file itself, not Obsidian's cache of it: after a write the cache is a moment behind.
    const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
    this.seen = { ...((frontmatter === undefined ? null : parseYaml(frontmatter) as Record<string, unknown> | null) ?? {}) };
    const body = splitNote(text).body.replace(/^\s*\n/, '').trimEnd();
    this.initial = { title: file.basename, values: formValuesFrom(this.model, this.seen), body };
  }

  /** Read what the form starts with, then draw it. */
  private async load(): Promise<void> {
    if (this.input.mode === 'create') {
      const parts = partsIn(this.deps.now?.() ?? new Date(), this.deps.vault().timeZone);
      this.initial = { title: this.input.title ?? '', values: newTaskValues(this.schema, this.model, parts, this.input.preset), body: '' };
    } else {
      await this.readNote(this.input.file);
    }
    if (this.closing) return;
    this.root = createRoot(this.contentEl);
    this.render();
  }

  private render(): void {
    const vocabulary: ViewVocabulary = this.deps.vault().vault;
    this.root?.render(createElement(TaskForm, {
      mode: this.input.mode,
      model: this.model,
      initial: this.initial,
      search: (target, text) => linkCandidates(this.app, { typeKey: this.deps.typeKey, vocabulary: () => vocabulary }, target, text),
      onSave: state => this.saveHeld(state),
      onCancel: () => this.close(),
      ...(this.input.mode === 'edit' ? { onOpenNote: () => this.openNote() } : {}),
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
    if (this.input.mode !== 'edit') return;
    const file = this.input.file;
    this.close();
    if (this.closing) void this.app.workspace.getLeaf(false).openFile(file);
  }

  private saved(file: TFile): null {
    this.saving = false;
    this.dirty = false;
    this.close();
    this.input.onSaved?.(file);
    return null;
  }

  private async saveHeld(state: TaskFormState): Promise<string | null> {
    this.saving = true;
    try { return await this.save(state); } finally { this.saving = false; }
  }

  private async save(state: TaskFormState): Promise<string | null> {
    if (this.input.mode === 'create') {
      // What the form holds. A task made done gets its completed day from the writer (#841).
      const fields = givenFields(this.model, state.values);
      const created = await this.deps.writer.create({ title: state.title, fields, body: state.body });
      return created === null ? SAVE_REFUSED : this.saved(created.file);
    }
    const file = this.input.file;
    const fields = changedFields(this.schema, this.model, this.initial.values, state.values);
    const changedControls = Object.keys(fields);
    // A status change brings or removes the completed day in the writer (#841), judged by the
    // note as it is when it is written. A removed status is a change too: such a task is not done.
    const edit: TaskEdit = {
      fields,
      body: { was: this.initial.body, now: state.body },
      // Against the title the dialog showed, not the note's name now: a rename made elsewhere
      // meanwhile is not this dialog's to undo.
      title: { was: this.initial.title, now: state.title },
    };
    const result = await this.deps.writer.apply(file, edit, this.seen);
    if (result.ok) return this.saved(result.file);
    // Part of the edit landed before it failed. What it wrote is now what the note holds, so that
    // becomes what the next save is compared with and checked against (a field put back to its old
    // value is then a change again). Only what this save wrote: a field it did not touch keeps the
    // value the dialog read, so a change made to it elsewhere is still caught, not written over.
    if (result.applied.fields) {
      for (const [name, value] of Object.entries(fields)) {
        if (value === null || value === undefined) delete this.seen[name];
        else this.seen[name] = value;
      }
      const written = Object.fromEntries(changedControls.map(name => [name, state.values[name]]));
      this.initial = { ...this.initial, values: { ...this.initial.values, ...written } };
    }
    if (result.applied.body) this.initial = { ...this.initial, body: state.body };
    if (result.applied.fields || result.applied.body) this.render();
    return SAVE_REFUSED;
  }
}
