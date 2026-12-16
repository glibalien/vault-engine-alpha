import { describe, expect, it, vi } from 'vitest';
import { editableFields, NoteTypesIndex, readNoteTypes, storedNoteTypes, type DefinedField, type DefinedType, type FieldRule } from '../../src/engine/note-types.js';
import { MEETING, PERSON, PROJECT, TYPES, WIKI } from '../tasks/fixtures.js';

/** A list-schemas answer: three schemas, and a type notes use that has none. */
const ROWS = [
  { name: 'person', display_name: 'Person', icon: '👤', filename_template: null, default_directory: 'People', has_schema: true, node_count: 3, claim_count: 0 },
  { name: 'project', display_name: null, icon: null, filename_template: null, default_directory: 'Projects', has_schema: true, node_count: 2, claim_count: 2 },
  { name: 'wiki', display_name: 'Wiki', icon: null, filename_template: null, default_directory: 'Wikis', has_schema: true, node_count: 0, claim_count: 1 },
  { name: 'jotting', display_name: null, icon: null, filename_template: null, default_directory: null, has_schema: false, node_count: 9, claim_count: null },
];
const STATUS = { name: 'status', type: 'enum', required: true, default_value: 'open', enum_values: ['open', 'done'], ui: null, required_override: true, global_field: { required: false } };
const DESCRIBED: Record<string, unknown> = {
  person: { name: 'person', metadata: null, fields: [] },
  project: { name: 'project', metadata: null, fields: [STATUS, { name: 'shape', type: 'hologram' }] },
  wiki: { name: 'wiki', metadata: { engine_managed: true }, fields: [{ name: 'wiki_status', type: 'enum', enum_values: ['current'] }] },
};
const STATUS_FIELD: DefinedField = {
  name: 'status', type: 'enum', listItemType: null, required: true, defaultValue: 'open', enumValues: ['open', 'done'], referenceTarget: null, label: null,
  requiredOverride: true, requiredByDefault: false,
};
const answer = (payload: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(payload) }] }) as never;

/** An Engine that answers list-schemas with `rows`, and describe-schema from `described`. */
const engine = (rows: unknown, described: Record<string, unknown> = DESCRIBED) => vi.fn(async (tool: { name: string; arguments: Record<string, unknown> }) => {
  if (tool.name === 'list-schemas') return answer({ ok: true, data: rows, warnings: [] });
  const data = described[String(tool.arguments['name'])];
  return answer(data === undefined ? { ok: false, error: { code: 'NOT_FOUND', message: 'no such schema' }, warnings: [] } : { ok: true, data, warnings: [] });
});

describe("the vault's types (#869)", () => {
  it('are the rows with a schema, each with its fields, named by their display name or their own', async () => {
    const call = engine(ROWS);
    expect(await readNoteTypes(call)).toEqual([
      { name: 'person', label: 'Person', icon: '👤', managed: false, fields: [] },
      // A field of a kind the plugin doesn't know is left out.
      { name: 'project', label: 'project', icon: null, managed: false, fields: [STATUS_FIELD] },
      // A type whose notes Engine writes is known as such, and its fields are nobody's to edit.
      { name: 'wiki', label: 'Wiki', icon: null, managed: true, fields: [] },
    ]);
    expect(call.mock.calls.slice(1).map(([tool]) => tool.arguments)).toEqual(['person', 'project', 'wiki'].map(name => ({ name, include: ['overrides'] })));
  });

  it('are known to be written by Engine also when they have no fields: a note can have another type beside it', async () => {
    const types = await readNoteTypes(engine(ROWS, { ...DESCRIBED, person: { name: 'person', metadata: { engine_managed: true }, fields: [] } }));
    expect(types.find(type => type.name === 'person')!.managed).toBe(true);
    expect(editableFields(['project', 'person'], { types: new Map(types.map(type => [type.name, type])), wikiType: null, typeKey: 'types' })).toBeNull();
  });

  it('are read whole or not at all; one deleted while they are read is left out', async () => {
    expect((await readNoteTypes(engine(ROWS, { person: DESCRIBED['person'], wiki: DESCRIBED['wiki'] }))).map(type => type.name)).toEqual(['person', 'wiki']);
    await expect(readNoteTypes(async () => answer({ ok: false, error: { code: 'INTERNAL', message: 'no' }, warnings: [] }))).rejects.toThrow('no');
    await expect(readNoteTypes(engine({}))).rejects.toThrow('Engine did not list its schemas');
    await expect(readNoteTypes(engine(ROWS, { ...DESCRIBED, project: { name: 'project' } }))).rejects.toThrow();
    // An Engine from before the flag and the count listed schemas only.
    expect((await readNoteTypes(engine([{ name: 'project', display_name: 'Project', icon: '🎯' }]))).map(type => type.fields.length)).toEqual([1]);
  });

  it('come back from the stored copy as they were, and not at all from anything else', () => {
    expect(storedNoteTypes(JSON.parse(JSON.stringify(TYPES)))).toEqual(TYPES);
    for (const bad of [undefined, null, {}, [null], [{ icon: '👤' }], [{ name: 'person', label: 'Person', icon: null }]]) expect(storedNoteTypes(bad)).toBeNull();
  });

  it('are looked up by name, in one map until a read changes them', async () => {
    const index = new NoteTypesIndex(async () => TYPES);
    expect(index.byName().size).toBe(0);
    await index.load();
    const named = index.byName();
    expect(named.get('person')).toEqual(PERSON);
    expect(index.byName()).toBe(named);
  });

  it('stay as last known when the connection changes, until the new Engine answers', async () => {
    const read = vi.fn<() => Promise<DefinedType[]>>().mockResolvedValueOnce(TYPES).mockRejectedValue(new Error('offline'));
    const index = new NoteTypesIndex(read);
    await index.load();
    index.forget();
    expect(read).toHaveBeenCalledTimes(1);       // forgetting alone reads nothing
    expect(index.isFromEngine()).toBe(false);
    await index.load();
    expect(index.byName().get('person')).toEqual(PERSON);
  });
});

describe('editableFields: what the user may edit on a note, by its types (#869)', () => {
  const rule = (types: DefinedType[] = TYPES, more: Partial<FieldRule> = {}): FieldRule =>
    ({ types: new Map(types.map(type => [type.name, type])), wikiType: 'wiki', typeKey: 'types', ...more });
  const names = (types: string[], by = rule()) => editableFields(types, by)?.map(field => field.name) ?? null;

  it('is the fields its type defines, and none for a type with no fields', () => {
    const own = PROJECT.fields.map(({ requiredOverride: _override, requiredByDefault: _default, ...field }) => field);
    expect(editableFields(['project'], rule())).toEqual(own);
    expect(names(['person'])).toEqual([]);
  });

  it('is nothing at all for a note with no defined type, and for one Engine writes', () => {
    for (const types of [[], ['jotting'], ['wiki'], ['project', 'wiki']]) expect(names(types)).toBeNull();
    // The vault map's wiki kind, whether or not its schema says who writes it.
    expect(names(['handbook'], rule([{ ...WIKI, name: 'handbook', managed: false }], { wikiType: 'handbook' }))).toBeNull();
    expect(names(['wiki'], rule([{ ...WIKI, managed: true }], { wikiType: null }))).toBeNull();
  });

  it('never offers the key that holds the types, even when a schema has a field of that name', () => {
    expect(names(['project'], rule(TYPES, { typeKey: 'status' }))).not.toContain('status');
  });

  it('joins the fields of several types: each once, with the values any type takes', () => {
    const status = PROJECT.fields.find(field => field.name === 'status')!;
    const trip: DefinedType = { ...PROJECT, name: 'trip', fields: [{ ...status, required: true, label: 'State', enumValues: ['open', 'booked'] }, { ...status, name: 'route' }] };
    const joined = editableFields(['project', 'jotting', 'trip', 'meeting'], rule([...TYPES, trip]))!;
    expect(joined.map(field => field.name)).toEqual([...PROJECT.fields.map(field => field.name), 'route', ...MEETING.fields.map(field => field.name)]);
    expect(joined.find(field => field.name === 'status')).toMatchObject({ label: 'State', enumValues: ['open', 'in-progress', 'done', 'booked'] });
  });

  it("requires a field of several types by Engine's rule: what the types that say something agree on, else the vault's field", () => {
    const status = PROJECT.fields.find(field => field.name === 'status')!;
    const of = (name: string, requiredOverride: boolean | null, requiredByDefault: boolean): DefinedType =>
      ({ ...PROJECT, name, fields: [{ ...status, required: requiredOverride ?? requiredByDefault, requiredOverride, requiredByDefault }] });
    const required = (a: boolean | null, b: boolean | null, byDefault: boolean) =>
      editableFields(['a', 'b'], rule([of('a', a, byDefault), of('b', b, byDefault)]))![0]!.required;
    expect(required(true, null, false)).toBe(true);
    expect(required(null, true, false)).toBe(true);
    expect(required(false, null, true)).toBe(false);
    expect([required(true, false, false), required(true, false, true)]).toEqual([false, true]);
  });

  it('keeps apart the choices of types that list their own for a field of several, and only there', () => {
    const context = PROJECT.fields.find(field => field.name === 'context')!, size = PROJECT.fields.find(field => field.name === 'size')!;
    const of = (name: string, values: string[]): DefinedType => ({ ...PROJECT, name, fields: [{ ...context, enumValues: values }, { ...size, enumValues: values }] });
    const [several, one] = editableFields(['a', 'b'], rule([of('a', ['x', 'y']), of('b', ['y', 'z'])]))!;
    expect(several).toMatchObject({ enumValues: ['x', 'y', 'z'], choiceSets: [['x', 'y'], ['y', 'z']] });
    // One value needs only one type that lists it.
    expect(one).toMatchObject({ enumValues: ['x', 'y', 'z'] });
    expect(one).not.toHaveProperty('choiceSets');
    expect(editableFields(['a', 'b'], rule([of('a', ['x', 'y']), of('b', ['y', 'x'])]))![0]).not.toHaveProperty('choiceSets');
  });
});
