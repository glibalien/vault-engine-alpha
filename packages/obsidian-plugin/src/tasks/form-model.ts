import type { VaultSettings } from '@vault/settings-registry';
import { choicesStandTogether } from '@vault/contract';
import { linkName, parseDayKey, type ViewVocabulary } from '@vault/viz-ui';
import type { EditableField } from '../engine/note-types.js';
import type { TaskField, TaskSchema } from '../engine/task-schema.js';
import { resolveDefault, type DayTimeParts } from './day-time.js';
import { isEmptyValue, taskFileName, writtenValue } from './new-task.js';

/**
 * The task dialog's form (#814), worked out from the task kind's schema so it fits any vault's
 * task fields: which control each field gets, what a new task starts with, what stops a save, and
 * which fields an edit changed. Pure; TaskForm.tsx draws it and task-modal.ts saves it.
 *
 * A note of any other type has the same form of its own type's fields (#869, noteFormModel), which
 * the "Edit fields" dialog draws and a chip's menu takes its quick choices from.
 */

/** Every control says whether its field is required: one that is cannot be saved empty. */
export type FormControl = { field: string; label: string; required: boolean } & (
  | { kind: 'choice'; options: string[] }
  /** `sets`: the options that can stand together, when not all of them can (EditableField). */
  | { kind: 'choices'; options: string[]; sets?: ReadonlyArray<readonly string[]> }
  /** `linked`: the day is held as a link to its daily note (`[[2026-12-15]]`). */
  | { kind: 'day'; linked?: true }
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

/** Whether a link field links to the daily note of a day: its schema fills it in with today's, by
 *  name (`$now`, or `$now:YYYY-MM-DD`, which is the same). To a person such a field is a day. */
const isLinkedDay = (field: TaskField): boolean => field.type === 'reference' && (field.defaultValue === '$now' || field.defaultValue === '$now:YYYY-MM-DD');

/** A day's daily note as a link field holds it: `[[2026-12-15]]`. */
export const dayLink = (day: string): string => `[[${day}]]`;

/** The day a linked-day field holds, YYYY-MM-DD: a link to the note a day names, or the day as text.
 *  Null for nothing, and for a link to any other note. */
export function linkedDay(raw: unknown): string | null {
  const text = asText(raw).trim();
  const name = linkName((/^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(text)?.[1] ?? text).trim());
  return /^\d{4}-\d{2}-\d{2}$/.test(name) ? parseDayKey(name) : null;
}

function controlFor(field: EditableField): FormControl {
  const base = { field: field.name, label: fieldLabel(field), required: field.required };
  switch (field.type) {
    case 'enum': return { kind: 'choice', ...base, options: field.enumValues ?? [] };
    case 'date': return { kind: 'day', ...base };
    case 'reference': return isLinkedDay(field) ? { kind: 'day', ...base, linked: true } : { kind: 'link', ...base, target: field.referenceTarget, many: false };
    case 'boolean': return { kind: 'yesno', ...base };
    case 'number': return { kind: 'number', ...base };
    case 'list':
      if (field.listItemType === 'enum') return { kind: 'choices', ...base, options: field.enumValues ?? [], ...(field.choiceSets ? { sets: field.choiceSets } : {}) };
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

/** A default that says when a note was made or its file changed: a time of day, or the file's own
 *  times. A field filled in with today alone is not one: a meeting's day starts as today too. */
function isMadeStamp(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /^\$(?:ctime|mtime)(?::|$)/.test(value) || (value.startsWith('$now:') && /HH|mm|ss/.test(value.replace(/\[[^\]]*\]/g, '')));
}

/**
 * The form for a note that is no task (#869), from the fields its types define. On top, the ones the
 * vault map has a meaning for: the status, the priority and the days. Then the others in the
 * schema's order, without the time stamps nobody fills in by hand.
 */
export function noteFormModel(fields: readonly EditableField[], v: ViewVocabulary): TaskFormModel {
  const byName = new Map(fields.map(field => [field.name, field]));
  const topNames = [...new Set([v.projectStatusField, v.taskStatusField, v.priorityField, v.dateField, v.scheduledField, v.dueField]
    .filter((name): name is string => name !== null && byName.has(name) && !isMadeStamp(byName.get(name)!.defaultValue)))];
  return {
    top: topNames.map(name => controlFor(byName.get(name)!)),
    rest: fields.filter(field => !topNames.includes(field.name) && !isMadeStamp(field.defaultValue)).map(controlFor),
  };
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
export function formValue(control: FormControl, raw: unknown): unknown {
  switch (control.kind) {
    case 'choices': case 'words': return asList(raw);
    case 'link': return control.many ? asList(raw) : asText(raw);
    case 'yesno': return asYesNo(raw);
    default: return asText(raw);
  }
}

/** Whether a choice can be added to the ones picked. Not when they could stand together before and
 *  would not after: Engine refuses such a list. A list that is wrong already is the user's to mend. */
export function canAdd(control: FormControl & { kind: 'choices' }, picked: readonly string[], choice: string): boolean {
  return control.sets === undefined || !choicesStandTogether(picked, control.sets) || choicesStandTogether([...picked, choice], control.sets);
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
  return [...(taskFileName(title) === '' ? ['A task needs a title.'] : []), ...fieldProblems(values, model)];
}

/**
 * What stops a save of the fields alone. Engine refuses a note without a field its kind requires,
 * so the form does first. With `before`, the values the note had, only for a field this form
 * emptied: a note that never had it can still have its other fields set.
 */
export function fieldProblems(values: FormValues, model: TaskFormModel, before?: FormValues): string[] {
  const problems: string[] = [];
  for (const control of formControls(model)) {
    const value = values[control.field];
    if (control.required && isEmptyValue(value) && !(before && isEmptyValue(before[control.field]))) problems.push(`${control.label} needs a value.`);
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
  schema: { readonly fields: readonly TaskField[] }, model: TaskFormModel, before: FormValues, after: FormValues,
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
