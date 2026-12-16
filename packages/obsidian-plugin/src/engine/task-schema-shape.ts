import { unwrapEnvelope } from './client.js';
import type { CallFn } from './types.js';

/**
 * The task kind's schema as the plugin's task tools read it (#814): the fields a task has, in
 * Engine's order, with what each takes and its default. Read with `describe-schema`, the tool an
 * AI caller has, and kept as last known so a task can be made while Engine can't be reached.
 *
 * The fields of every other type are read the same way (#869, note-types.ts), so a field is one
 * thing whatever note it is on.
 */

export type TaskFieldType = 'string' | 'number' | 'date' | 'boolean' | 'reference' | 'enum' | 'list';
const FIELD_TYPES: readonly TaskFieldType[] = ['string', 'number', 'date', 'boolean', 'reference', 'enum', 'list'];

export interface TaskField {
  name: string;
  type: TaskFieldType;
  /** What a list holds; null for any other type, and for a list Engine names no item type for. */
  listItemType: Exclude<TaskFieldType, 'list'> | null;
  required: boolean;
  /** The default Engine's schema gives the field; null when it has none. */
  defaultValue: unknown;
  /** The values an enum (or a list of enums) takes; null when the field is neither. */
  enumValues: string[] | null;
  /** The kind of note a reference links to; null when any, or when the field is no reference. */
  referenceTarget: string | null;
  label: string | null;
}

export interface TaskSchema {
  /** The kind this was read for (the vault map's task kind at the time). */
  type: string;
  /** The folder new notes of the kind go in; null for the vault's root. */
  directory: string | null;
  /** Engine's file-name template for the kind; null when it has none. */
  filenameTemplate: string | null;
  /** The kind's fields, in the schema's order. */
  fields: TaskField[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const textOrNull = (value: unknown): string | null => typeof value === 'string' && value.trim() !== '' ? value : null;
const fieldType = (value: unknown): TaskFieldType | null =>
  FIELD_TYPES.includes(value as TaskFieldType) ? value as TaskFieldType : null;

/** One field of a describe-schema payload; null for a field of a type the plugin doesn't know. */
function taskFieldFrom(raw: unknown): TaskField | null {
  if (!isRecord(raw) || typeof raw['name'] !== 'string' || raw['name'] === '') return null;
  const type = fieldType(raw['type']);
  if (type === null) return null;
  const item = type === 'list' ? fieldType(raw['list_item_type']) : null;
  const enumValues = Array.isArray(raw['enum_values']) ? raw['enum_values'].filter((v): v is string => typeof v === 'string') : null;
  return {
    name: raw['name'],
    type,
    listItemType: item === null || item === 'list' ? null : item,
    required: raw['required'] === true,
    defaultValue: raw['default_value'] ?? null,
    enumValues,
    referenceTarget: textOrNull(raw['reference_target']),
    label: textOrNull(raw['label']),
  };
}

/**
 * The schema in a describe-schema payload, read for `type`. A field of a type the plugin doesn't
 * know is left out. Throws when the payload is no schema (no list of fields).
 */
export function taskSchemaFrom(type: string, data: unknown): TaskSchema {
  if (!isRecord(data) || !Array.isArray(data['fields'])) throw new Error('Engine did not describe the task kind');
  return {
    type,
    directory: textOrNull(data['default_directory']),
    filenameTemplate: textOrNull(data['filename_template']),
    fields: data['fields'].flatMap((raw): TaskField[] => { const field = taskFieldFrom(raw); return field ? [field] : []; }),
  };
}

/** A list of fields as the plugin stored it (last-known.ts), checked one by one; null when it is not one. */
export function storedFields(raw: unknown): TaskField[] | null {
  if (!Array.isArray(raw)) return null;
  const fields: TaskField[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item['name'] !== 'string' || item['name'] === '') return null;
    const type = fieldType(item['type']);
    if (type === null) return null;
    const listItem = item['listItemType'] === null || item['listItemType'] === undefined ? null : fieldType(item['listItemType']);
    fields.push({
      name: item['name'],
      type,
      listItemType: listItem === null || listItem === 'list' ? null : listItem,
      required: item['required'] === true,
      defaultValue: item['defaultValue'] ?? null,
      enumValues: Array.isArray(item['enumValues']) ? item['enumValues'].filter((v): v is string => typeof v === 'string') : null,
      referenceTarget: textOrNull(item['referenceTarget']),
      label: textOrNull(item['label']),
    });
  }
  return fields;
}

/** A schema as the plugin stored it (last-known.ts), checked field by field; null when it is not one. */
export function storedTaskSchema(raw: unknown): TaskSchema | null {
  if (!isRecord(raw) || typeof raw['type'] !== 'string' || raw['type'] === '') return null;
  const fields = storedFields(raw['fields']);
  if (fields === null) return null;
  return { type: raw['type'], directory: textOrNull(raw['directory']), filenameTemplate: textOrNull(raw['filenameTemplate']), fields };
}

/** One describe-schema read. Null when Engine has no schema of that name; throws on any other failure. */
export async function readTaskSchema(call: CallFn, type: string): Promise<TaskSchema | null> {
  const env = unwrapEnvelope<unknown>(await call({ name: 'describe-schema', arguments: { name: type } }));
  if (!env.ok) {
    if (env.error?.code === 'NOT_FOUND') return null;
    throw new Error(env.error?.message ?? 'Engine did not describe the task kind');
  }
  return taskSchemaFrom(type, env.data);
}
