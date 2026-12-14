import type { VaultSettings } from '@vault/settings-registry';
import type { TaskField, TaskSchema } from '../engine/task-schema.js';
import { resolveDefault, type DayTimeParts } from './day-time.js';
import { isEmptyValue, taskFileName, writtenValue } from './new-task.js';

/**
 * The task dialog's form (#814), worked out from the task kind's schema so it fits any vault's
 * task fields: which control each field gets, what a new task starts with, what stops a save, and
 * which fields an edit changed. Pure; TaskForm.tsx draws it and task-modal.ts saves it.
 */

/** Every control says whether its field is required: one that is cannot be saved empty. */
export type FormControl = { field: string; label: string; required: boolean } & (
  | { kind: 'choice'; options: string[] }
  | { kind: 'choices'; options: string[] }
  | { kind: 'day' }
  | { kind: 'link'; target: string | null; many: boolean }
  | { kind: 'words' }
  | { kind: 'text' | 'number' | 'yesno' }
);

export interface TaskFormModel {
  /** The fields the vault map names, in this order: status, priority, scheduled day, due day. */
  top: FormControl[];
  /** Every other field of the kind, in the schema's order. */
  rest: FormControl[];
}

/** A form's values by field: text for one value ('' for none), a list for several. A link is held
 *  as it is written (`[[Note]]`), a yes/no as 'yes', 'no' or ''. */
export type FormValues = Record<string, unknown>;

/** A field's name as a label: its own label, else its name in words (`blockedBy`: "Blocked by"). */
export function fieldLabel(field: Pick<TaskField, 'name' | 'label'>): string {
  if (field.label !== null) return field.label;
  const words = field.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function controlFor(field: TaskField): FormControl {
  const base = { field: field.name, label: fieldLabel(field), required: field.required };
  switch (field.type) {
    case 'enum': return { kind: 'choice', ...base, options: field.enumValues ?? [] };
    case 'date': return { kind: 'day', ...base };
    case 'reference': return { kind: 'link', ...base, target: field.referenceTarget, many: false };
    case 'boolean': return { kind: 'yesno', ...base };
    case 'number': return { kind: 'number', ...base };
    case 'list':
      if (field.listItemType === 'enum') return { kind: 'choices', ...base, options: field.enumValues ?? [] };
      if (field.listItemType === 'reference') return { kind: 'link', ...base, target: field.referenceTarget, many: true };
      return { kind: 'words', ...base };
    default: return { kind: 'text', ...base };
  }
}

/** A default Engine fills in by itself at the moment a note is made (`$now`, `$ctime`, `$mtime`). */
const isStamp = (value: unknown): boolean => typeof value === 'string' && /^\$(?:now|ctime|mtime)(?::|$)/.test(value);

/**
 * The form for a task kind. On top, each when the schema has it: the status, priority, scheduled
 * and due fields the vault map names. Then every other field in the schema's order, except the
 * ones nobody fills in by hand: a field whose default is a time stamp, and the completed-day
 * field, which a status change sets.
 */
export function taskFormModel(schema: TaskSchema, v: VaultSettings): TaskFormModel {
  const byName = new Map(schema.fields.map(field => [field.name, field]));
  const topNames = [...new Set([v.taskStatusField, v.priorityField, v.scheduledField, v.dueField]
    .filter((name): name is string => name !== null && byName.has(name)))];
  const top = topNames.map(name => controlFor(byName.get(name)!));
  const rest = schema.fields
    .filter(field => !topNames.includes(field.name) && field.name !== v.taskCompletedField && !isStamp(field.defaultValue))
    .map(controlFor);
  return { top, rest };
}

export const formControls = (model: TaskFormModel): FormControl[] => [...model.top, ...model.rest];

/** An unquoted `[[A]]` as YAML reads it: a one-item list holding a one-item list of text. */
function nestedLink(value: unknown): string | null {
  return Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1
    && typeof value[0][0] === 'string' ? `[[${value[0][0]}]]` : null;
}
const asText = (value: unknown): string =>
  value === null || value === undefined ? '' : typeof value === 'string' ? value : nestedLink(value) ?? String(value);
const asList = (value: unknown): string[] => {
  if (isEmptyValue(value)) return [];
  const whole = nestedLink(value);
  const items: unknown[] = whole !== null ? [whole] : Array.isArray(value) ? value : [value];
  return items.map(asText).filter(text => text.trim() !== '');
};

/** A yes/no field as a note may hold it: true or false, or one of the words Engine reads as
 *  them (`"true"`, `"yes"`, `"false"`, `"no"`, in any case). Anything else is no answer. */
function asYesNo(raw: unknown): 'yes' | 'no' | '' {
  const word = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
  return word === true || word === 'true' || word === 'yes' ? 'yes' : word === false || word === 'false' || word === 'no' ? 'no' : '';
}

/** A control's value read from a note's field, as the form holds it. */
function formValue(control: FormControl, raw: unknown): unknown {
  switch (control.kind) {
    case 'choices': case 'words': return asList(raw);
    case 'link': return control.many ? asList(raw) : asText(raw);
    case 'yesno': return asYesNo(raw);
    default: return asText(raw);
  }
}

/** The form's values for an existing note, from its frontmatter. */
export function formValuesFrom(model: TaskFormModel, frontmatter: Readonly<Record<string, unknown>>): FormValues {
  return Object.fromEntries(formControls(model).map(control => [control.field, formValue(control, frontmatter[control.field])]));
}

/** The form's values for a new task: each shown field's default, then what the caller presets. */
export function newTaskValues(schema: TaskSchema, model: TaskFormModel, parts: DayTimeParts, preset: FormValues = {}): FormValues {
  const byName = new Map(schema.fields.map(field => [field.name, field]));
  return Object.fromEntries(formControls(model).map((control) => {
    const raw = Object.hasOwn(preset, control.field) ? preset[control.field] : resolveDefault(byName.get(control.field)?.defaultValue ?? null, parts);
    return [control.field, formValue(control, raw)];
  }));
}

/** A form value as its field holds it: a number as a number, a yes/no as true or false. */
function fieldValue(control: FormControl, value: unknown): unknown {
  if (control.kind === 'number') return isEmptyValue(value) ? null : Number(value);
  if (control.kind === 'yesno') return value === 'yes' ? true : value === 'no' ? false : null;
  return value;
}

/**
 * The form as the fields a new task is given: every shown field, an emptied one as empty, so that
 * what the form holds is what is written (a cleared scheduled day writes none, whatever the
 * schema's default).
 */
export function givenFields(model: TaskFormModel, values: FormValues): Record<string, unknown> {
  return Object.fromEntries(formControls(model).map((control) => {
    const value = fieldValue(control, values[control.field]);
    return [control.field, isEmptyValue(value) ? '' : value];
  }));
}

/** What stops a save, in words; empty when nothing does. */
export function formProblems(title: string, values: FormValues, model: TaskFormModel): string[] {
  const problems: string[] = [];
  if (taskFileName(title) === '') problems.push('A task needs a title.');
  for (const control of formControls(model)) {
    const value = values[control.field];
    // Engine refuses a note without a field its kind requires, so the form does first.
    if (control.required && isEmptyValue(value)) problems.push(`${control.label} needs a value.`);
    if (control.kind === 'number' && !isEmptyValue(value) && !Number.isFinite(Number(value))) problems.push(`${control.label} needs a number.`);
  }
  return problems;
}

/** A value as it is compared: several values in any order are the same values. */
function comparable(control: FormControl, value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(item => String(item).trim()).filter(item => item !== '').sort());
  const many = control.kind === 'choices' || control.kind === 'words' || (control.kind === 'link' && control.many);
  return many ? '[]' : String(value ?? '').trim();
}

/**
 * The fields an edit changed, as they are to be written: a reference as a link, a list as a list,
 * and null for a field that was emptied. A field left as it was is not in the result, so saving
 * an untouched form writes nothing.
 */
export function changedFields(
  schema: TaskSchema, model: TaskFormModel, before: FormValues, after: FormValues,
): Record<string, unknown> {
  const byName = new Map(schema.fields.map(field => [field.name, field]));
  const changed: Record<string, unknown> = {};
  for (const control of formControls(model)) {
    if (comparable(control, before[control.field]) === comparable(control, after[control.field])) continue;
    const value = fieldValue(control, after[control.field]);
    const field = byName.get(control.field);
    const written = isEmptyValue(value) ? null : field ? writtenValue(field, value) : value;
    changed[control.field] = isEmptyValue(written) ? null : written;
  }
  return changed;
}
