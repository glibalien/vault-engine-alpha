import { requiredByTypes } from '@vault/contract';
import { noteTypesByName, type NoteType } from '@vault/viz-ui';
import type { VaultPluginSettings } from '../settings.js';
import { unwrapEnvelope } from './client.js';
import { ReadIndex } from './read-index.js';
import { storedFields, taskSchemaFrom, type TaskField } from './task-schema-shape.js';
import { connectEngine } from './transport.js';
import type { CallFn } from './types.js';

/**
 * The types the vault defines (#869), with each one's icon and display name, which a chip draws,
 * and its fields, which a chip's menu and the "Edit fields" dialog are built from. Read with
 * `list-schemas` and `describe-schema`, the tools an AI caller has, and kept as last known, so
 * chips, menus and edits are right after a restart while Engine can't be reached.
 */

/** A field of a type the vault defines. `required` is whether the type alone requires it; a note of
 *  several types goes by what each says and what the vault's field says (requiredByTypes). */
export interface DefinedField extends TaskField {
  /** What the type says over the vault's field; null when it says nothing. */
  readonly requiredOverride: boolean | null;
  /** What the vault's field says. */
  readonly requiredByDefault: boolean;
}

/** A type the vault defines, as the plugin knows it. */
export interface DefinedType extends NoteType {
  /** Engine writes the notes of this type (wiki pages): nothing on one is the user's to edit here. */
  readonly managed: boolean;
  /** What a note of the type holds, in the schema's order; none for a managed type. */
  readonly fields: readonly DefinedField[];
}

export type DefinedTypes = ReadonlyMap<string, DefinedType>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const textOrNull = (value: unknown): string | null => typeof value === 'string' && value.trim() !== '' ? value : null;

/** The rows of a `list-schemas` answer that have a schema. A type that notes use and no schema defines
 *  is listed there too (`has_schema: false`) and is left out. */
function definedRows(rows: unknown): NoteType[] {
  if (!Array.isArray(rows)) throw new Error('Engine did not list its schemas');
  return rows.flatMap((row) => {
    if (!isRecord(row) || row['has_schema'] === false) return [];
    const name = textOrNull(row['name']);
    return name === null ? [] : [{ name, label: textOrNull(row['display_name']) ?? name, icon: textOrNull(row['icon']) }];
  });
}

/** A type's fields in a `describe-schema` answer read with its overrides. */
function definedFields(type: string, data: unknown): DefinedField[] {
  const { fields } = taskSchemaFrom(type, data);
  const raws = new Map((data as { fields: unknown[] }).fields.filter(isRecord).map(raw => [raw['name'], raw]));
  return fields.map((field): DefinedField => {
    const raw = raws.get(field.name);
    const override = raw?.['required_override'];
    const defined = raw?.['global_field'];
    return {
      ...field,
      requiredOverride: typeof override === 'boolean' ? override : null,
      requiredByDefault: isRecord(defined) ? defined['required'] === true : field.required,
    };
  });
}

/** A type's fields as the plugin stored them; null when that is not a list of them. */
function storedDefinedFields(raw: unknown): DefinedField[] | null {
  const fields = storedFields(raw);
  if (fields === null) return null;
  return fields.map((field, i): DefinedField => {
    const item = (raw as Array<Record<string, unknown>>)[i]!;
    const override = item['requiredOverride'];
    return { ...field, requiredOverride: typeof override === 'boolean' ? override : null, requiredByDefault: item['requiredByDefault'] === true };
  });
}

/** The types as the plugin stored them (last-known.ts); null when that is not a list of types. */
export function storedNoteTypes(raw: unknown): DefinedType[] | null {
  if (!Array.isArray(raw)) return null;
  const types: DefinedType[] = [];
  for (const item of raw) {
    const name = isRecord(item) ? textOrNull(item['name']) : null;
    if (name === null || !isRecord(item)) return null;
    const fields = storedDefinedFields(item['fields']);
    if (fields === null) return null;
    types.push({ name, label: textOrNull(item['label']) ?? name, icon: textOrNull(item['icon']), managed: item['managed'] === true, fields });
  }
  return types;
}

/**
 * The vault's types: one `list-schemas` read, and one `describe-schema` for each, which also says
 * whether Engine writes its notes (for a type with no fields too: a note can have another type
 * beside it). Throws when Engine answers either with an error, so a half-read list is never used; a
 * type deleted between the two is left out.
 */
export async function readNoteTypes(call: CallFn): Promise<DefinedType[]> {
  const env = unwrapEnvelope<unknown>(await call({ name: 'list-schemas', arguments: {} }));
  if (!env.ok) throw new Error(env.error?.message ?? 'Engine did not list its schemas');
  const types = await Promise.all(definedRows(env.data).map(async (type): Promise<DefinedType | null> => {
    const described = unwrapEnvelope<unknown>(await call({ name: 'describe-schema', arguments: { name: type.name, include: ['overrides'] } }));
    if (!described.ok) {
      if (described.error?.code === 'NOT_FOUND') return null;
      throw new Error(described.error?.message ?? `Engine did not describe “${type.name}”`);
    }
    const fields = definedFields(type.name, described.data);
    const metadata = (described.data as Record<string, unknown>)['metadata'];
    const managed = isRecord(metadata) && metadata['engine_managed'] === true;
    return { ...type, managed, fields: managed ? [] : fields };
  }));
  return types.filter(type => type !== null);
}

/** Read the types over a short-lived connection. */
export async function readNoteTypesOver(settings: Pick<VaultPluginSettings, 'engineUrl' | 'token'>): Promise<DefinedType[]> {
  const conn = await connectEngine(settings.engineUrl, settings.token);
  try { return await readNoteTypes(conn.call); } finally { await conn.close().catch(() => {}); }
}

/** The vault's types, known without waiting (ReadIndex); none until a read or a stored copy. */
export class NoteTypesIndex extends ReadIndex<readonly DefinedType[]> {
  private listed: readonly DefinedType[] | null = null;
  private named: DefinedTypes = new Map();

  constructor(read: () => Promise<readonly DefinedType[]>, now: () => number = Date.now) {
    super(read, [], now);
  }

  /** The last known types, by name. The same map until a read changes them. */
  readonly byName = (): DefinedTypes => {
    const types = this.current();
    if (types !== this.listed) { this.listed = types; this.named = noteTypesByName(types); }
    return this.named;
  };
}

/** A field as it may be edited on one note, whose types it was joined from. */
export interface EditableField extends TaskField {
  /** For a list of choices the note's types list differently: each type's own. Only choices one type
   *  lists all of can stand together (choicesStandTogether). Absent when every one is open to all. */
  choiceSets?: ReadonlyArray<readonly string[]>;
}

/** What makes a note's fields editable or not, besides the types the vault defines. */
export interface FieldRule {
  types: DefinedTypes;
  /** The vault map's wiki kind, whose pages Engine writes; null: none. */
  wikiType: string | null;
  /** The frontmatter key that holds a note's types: never one of its fields. */
  typeKey: string;
}

/**
 * The fields the user may edit on a note of `types` (#869): those the schemas of its types define.
 * Null when the note is not one to edit: it has no type the vault defines, or one of its types is
 * Engine's to write. The rule is the owner's (root AGENTS.md), and the plugin's one writer asks it
 * again about the note as it is when it writes.
 *
 * A note can have several types. A field more than one of them has is listed once, and takes the
 * values any of them does, as Engine accepts them; whether it is required is Engine's rule
 * (requiredByTypes).
 */
export function editableFields(types: readonly string[], rule: FieldRule): EditableField[] | null {
  const defined = types.flatMap((name) => { const type = rule.types.get(name); return type ? [type] : []; });
  if (defined.length === 0 || defined.some(type => type.managed) || (rule.wikiType !== null && types.includes(rule.wikiType))) return null;
  const claims = new Map<string, DefinedField[]>();
  for (const field of defined.flatMap(type => type.fields)) {
    if (field.name !== rule.typeKey) claims.set(field.name, [...claims.get(field.name) ?? [], field]);
  }
  return [...claims.values()].map((of): EditableField => {
    const { requiredOverride: _override, requiredByDefault, ...field } = of[0]!;
    const sets = of.map(claim => claim.enumValues ?? []);
    const values = [...new Set(sets.flat())];
    const apart = field.listItemType === 'enum' && sets.some(listed => new Set(listed).size !== values.length);
    return {
      ...field,
      label: of.map(claim => claim.label).find(label => label !== null) ?? null,
      required: requiredByTypes(requiredByDefault, of.map(claim => claim.requiredOverride)),
      enumValues: values.length === 0 ? null : values,
      ...(apart ? { choiceSets: sets } : {}),
    };
  });
}
