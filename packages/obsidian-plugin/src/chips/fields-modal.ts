import type { App, TFile } from 'obsidian';
import type { ViewVocabulary } from '@vault/viz-ui';
import { editableFields, type EditableField, type FieldRule } from '../engine/note-types.js';
import { noteTypes } from '../engine/type-key.js';
import { linkCandidates, type NoteCandidate } from '../tasks/candidates.js';
import { changedFields, formControls, formValuesFrom, noteFormModel } from '../tasks/form-model.js';
import { FormModal } from '../tasks/form-modal.js';
import { frontmatterIn } from '../tasks/frontmatter.js';
import type { TaskFormState } from '../tasks/TaskForm.js';

/**
 * "Edit fields" (#869): the fields of a note of any type the vault defines, in one dialog built from
 * its schema. Only its fields: its text, its name and its types are changed in the note itself.
 *
 * It reads the note's file and saves where the chip it was opened from writes (`write`): the note
 * itself from a note, through Engine from a chat or a board (the owner's line, #840).
 */
export interface FieldsModalDeps {
  rule(): FieldRule | null;
  vocabulary(): ViewVocabulary;
  /** Write fields; a null removes one. Rejects, saying why, when nothing was written. */
  write(file: TFile, fields: Readonly<Record<string, unknown>>, seen: Readonly<Record<string, unknown>>): Promise<void>;
  notify(message: string): void;
}

export class FieldsModal extends FormModal {
  protected override readonly mode = 'edit';
  protected override readonly fieldsOnly = true;
  protected override readonly heading: string;
  private fields: readonly EditableField[] = [];
  /** The note's frontmatter as the dialog read it, which a save is checked against. */
  private seen: Record<string, unknown> = {};

  constructor(app: App, private readonly deps: FieldsModalDeps, private readonly file: TFile) {
    super(app);
    this.heading = file.basename;
  }

  protected override couldNotOpen(why: string): void { this.deps.notify(`Couldn't open “${this.file.basename}”: ${why}`); }
  protected override note(): TFile { return this.file; }

  protected override async read(): Promise<TaskFormState | null> {
    // The file itself, not Obsidian's cache of it: after a write the cache is a moment behind.
    this.seen = frontmatterIn(await this.app.vault.read(this.file));
    const rule = this.deps.rule();
    this.fields = rule === null ? [] : editableFields(noteTypes(this.seen[rule.typeKey]), rule) ?? [];
    this.model = noteFormModel(this.fields, this.deps.vocabulary());
    if (formControls(this.model).length === 0) {
      this.deps.notify(`“${this.file.basename}” has no fields to edit.`);
      return null;
    }
    return { title: this.file.basename, values: formValuesFrom(this.model, this.seen), body: '' };
  }

  protected override search(target: string | null, text: string): NoteCandidate[] {
    const typeKey = this.deps.rule()?.typeKey ?? 'types';
    return linkCandidates(this.app, { typeKey: () => typeKey, vocabulary: () => this.deps.vocabulary() }, target, text);
  }

  protected override async save(state: TaskFormState): Promise<string | null> {
    const fields = changedFields({ fields: this.fields }, this.model, this.initial.values, state.values);
    try {
      if (Object.keys(fields).length > 0) await this.deps.write(this.file, fields, this.seen);
    } catch (err) {
      return `Not saved: ${err instanceof Error ? err.message : String(err)}`;
    }
    this.closeSaved();
    return null;
  }
}
