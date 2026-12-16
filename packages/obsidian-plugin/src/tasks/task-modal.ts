import { parseYaml, type App, type TFile } from 'obsidian';
import type { VaultSettings } from '@vault/settings-registry';
import type { ViewVocabulary } from '@vault/viz-ui';
import type { TaskSchema } from '../engine/task-schema.js';
import { linkCandidates, type NoteCandidate } from './candidates.js';
import { partsIn } from './day-time.js';
import { FormModal } from './form-modal.js';
import { changedFields, formValuesFrom, givenFields, newTaskValues, taskFormModel, type FormValues } from './form-model.js';
import type { TaskFormState } from './TaskForm.js';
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

export class TaskModal extends FormModal {
  protected override readonly heading: string;
  protected override readonly mode: 'create' | 'edit';
  /** For an edit: the note's frontmatter as the dialog read it, which a save is checked against. */
  private seen: Record<string, unknown> = {};

  constructor(app: App, private readonly deps: TaskModalDeps, private readonly schema: TaskSchema, private readonly input: TaskModalInput) {
    super(app);
    this.mode = input.mode;
    this.heading = input.mode === 'create' ? 'New task' : 'Edit task';
    this.model = taskFormModel(schema, deps.vault().vault);
  }

  protected override couldNotOpen(why: string): void { this.deps.notify(`Couldn't open the task: ${why}`); }

  /** The note as it is: what an edit is compared with, and checked against when it is saved. */
  private async readNote(file: TFile): Promise<TaskFormState> {
    const text = await this.app.vault.read(file);
    // The file itself, not Obsidian's cache of it: after a write the cache is a moment behind.
    const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
    this.seen = { ...((frontmatter === undefined ? null : parseYaml(frontmatter) as Record<string, unknown> | null) ?? {}) };
    const body = splitNote(text).body.replace(/^\s*\n/, '').trimEnd();
    return { title: file.basename, values: formValuesFrom(this.model, this.seen), body };
  }

  protected override async read(): Promise<TaskFormState> {
    if (this.input.mode === 'edit') return this.readNote(this.input.file);
    const parts = partsIn(this.deps.now?.() ?? new Date(), this.deps.vault().timeZone);
    return { title: this.input.title ?? '', values: newTaskValues(this.schema, this.model, parts, this.input.preset), body: '' };
  }

  protected override search(target: string | null, text: string): NoteCandidate[] {
    const vocabulary: ViewVocabulary = this.deps.vault().vault;
    return linkCandidates(this.app, { typeKey: this.deps.typeKey, vocabulary: () => vocabulary }, target, text);
  }

  protected override note(): TFile | null { return this.input.mode === 'edit' ? this.input.file : null; }

  private saved(file: TFile): null {
    this.closeSaved();
    this.input.onSaved?.(file);
    return null;
  }

  protected override async save(state: TaskFormState): Promise<string | null> {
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
