import { describe, expect, it } from 'vitest';
import { partsIn } from '../../src/tasks/day-time.js';
import {
  canAdd, changedFields, fieldLabel, fieldProblems, formProblems, formValuesFrom, givenFields, linkedDay, newTaskValues, noteFormModel, taskFormModel,
} from '../../src/tasks/form-model.js';
import type { TaskSchema } from '../../src/engine/task-schema.js';
import { MEETING, PROJECT, TASK_SCHEMA, VAULT } from './fixtures.js';

const PARTS = partsIn(new Date('2026-12-13T09:05:07Z'), 'UTC');
const MODEL = taskFormModel(TASK_SCHEMA, VAULT);

describe('taskFormModel: the dialog, from the task kind (#814)', () => {
  it("puts the vault map's status, priority, scheduled and due fields on top, in that order", () => {
    expect(MODEL.top).toEqual([
      { kind: 'choice', field: 'status', label: 'Status', options: ['open', 'in-progress', 'backlog', 'done', 'dropped'], required: true },
      { kind: 'choice', field: 'priority', label: 'Priority', options: ['low', 'normal', 'high'], required: false },
      { kind: 'day', field: 'scheduled', label: 'Scheduled', required: false },
      { kind: 'day', field: 'due', label: 'Due', required: false },
    ]);
  });

  it('then every other field in order, by its type, without stamps and the completed day', () => {
    expect(MODEL.rest).toEqual([
      { kind: 'link', field: 'project', label: 'Project', target: 'project', many: true, required: false },
      { kind: 'choices', field: 'context', label: 'Context', options: ['work', 'personal'], required: false },
      { kind: 'words', field: 'tags', label: 'Tags', required: false },
      { kind: 'link', field: 'blockedBy', label: 'Blocked by', target: 'task', many: true, required: false },
    ]);
  });

  it('fits a vault whose task fields are others: none on top that the kind lacks or the map leaves unnamed', () => {
    const schema: TaskSchema = {
      type: 'todo', directory: null, filenameTemplate: null,
      fields: [
        { name: 'state', type: 'enum', listItemType: null, required: false, defaultValue: 'todo', enumValues: ['todo', 'finished'], referenceTarget: null, label: 'Stage' },
        { name: 'owner', type: 'reference', listItemType: null, required: false, defaultValue: null, enumValues: null, referenceTarget: 'person', label: null },
        { name: 'effort', type: 'number', listItemType: null, required: false, defaultValue: null, enumValues: null, referenceTarget: null, label: null },
        { name: 'billable', type: 'boolean', listItemType: null, required: false, defaultValue: null, enumValues: null, referenceTarget: null, label: null },
        { name: 'review_step', type: 'string', listItemType: null, required: false, defaultValue: null, enumValues: null, referenceTarget: null, label: null },
      ],
    };
    const model = taskFormModel(schema, { ...VAULT, taskStatusField: 'state', priorityField: null, dueField: 'deadline' });
    expect(model.top).toEqual([{ kind: 'choice', field: 'state', label: 'Stage', options: ['todo', 'finished'], required: false }]);
    expect(model.rest.map(c => [c.kind, c.field, c.label])).toEqual([
      ['link', 'owner', 'Owner'], ['number', 'effort', 'Effort'], ['yesno', 'billable', 'Billable'], ['text', 'review_step', 'Review step'],
    ]);
  });

  it('labels a field by its own label, else by its name in words', () => {
    expect(fieldLabel({ name: 'blockedBy', label: null })).toBe('Blocked by');
    expect(fieldLabel({ name: 'people involved', label: null })).toBe('People involved');
    expect(fieldLabel({ name: 'due-date', label: null })).toBe('Due date');
    expect(fieldLabel({ name: 'x', label: 'Reviewer' })).toBe('Reviewer');
  });
});

describe('the values a form holds', () => {
  it("a new task starts with the schema's defaults for the fields shown, and what the caller presets", () => {
    expect(newTaskValues(TASK_SCHEMA, MODEL, PARTS)).toEqual({
      status: 'open', priority: 'normal', scheduled: '2026-12-13', due: '', project: [], context: [], tags: [], blockedBy: [],
    });
    expect(newTaskValues(TASK_SCHEMA, MODEL, PARTS, { project: ['[[Project Alpha]]'], scheduled: '' })).toMatchObject({
      project: ['[[Project Alpha]]'], scheduled: '', status: 'open',
    });
  });

  it('reads an existing note as it is written, links quoted or not', () => {
    const values = formValuesFrom(MODEL, {
      types: ['task'], status: 'in-progress', due: '2026-12-20', project: ['[[Project Alpha]]', [['Project Beta']]],
      context: 'work', tags: ['a'], blockedBy: [['Send the deck']], dateCreated: '2026-12-01T10:00:00',
    });
    expect(values).toEqual({
      status: 'in-progress', priority: '', scheduled: '', due: '2026-12-20',
      project: ['[[Project Alpha]]', '[[Project Beta]]'], context: ['work'], tags: ['a'], blockedBy: ['[[Send the deck]]'],
    });
  });

  it('reads a yes/no field written as a word the way Engine does, and leaves one untouched alone', () => {
    const field = (name: string, required = false) => ({ name, type: 'boolean' as const, listItemType: null, required, defaultValue: null, enumValues: null, referenceTarget: null, label: null });
    const schema: TaskSchema = { ...TASK_SCHEMA, fields: [field('billable', true), field('urgent'), field('agreed'), field('odd')] };
    const model = taskFormModel(schema, VAULT);
    const note = { billable: 'false', urgent: ' Yes ', agreed: true, odd: 'maybe' };
    const values = formValuesFrom(model, note);
    expect(values).toEqual({ billable: 'no', urgent: 'yes', agreed: 'yes', odd: '' });
    // A required one written as a word stops nothing, and nothing untouched is rewritten.
    expect(formProblems('T', values, model)).toEqual([]);
    expect(changedFields(schema, model, values, values)).toEqual({});
    // One the user changes is written as true or false, or removed.
    expect(changedFields(schema, model, values, { ...values, billable: 'yes', urgent: '' })).toEqual({ billable: true, urgent: null });
  });

  it('gives a new task every shown field, an emptied one as empty so no default comes back', () => {
    const values = { ...newTaskValues(TASK_SCHEMA, MODEL, PARTS), scheduled: '', tags: ['a'] };
    expect(givenFields(MODEL, values)).toEqual({
      status: 'open', priority: 'normal', scheduled: '', due: '', project: '', context: '', tags: ['a'], blockedBy: '',
    });
  });
});

describe('formProblems: what stops a save', () => {
  const values = newTaskValues(TASK_SCHEMA, MODEL, PARTS);

  it('is nothing for a titled task', () => {
    expect(formProblems('Call the buyer', values, MODEL)).toEqual([]);
  });

  it('asks for a title a file can be named by, and for a required choice', () => {
    expect(formProblems('  ', values, MODEL)).toEqual(['A task needs a title.']);
    expect(formProblems('#', values, MODEL)).toEqual(['A task needs a title.']);
    expect(formProblems('Call the buyer', { ...values, status: '', priority: '' }, MODEL)).toEqual(['Status needs a value.']);
  });

  it('asks for a value in any field the kind requires, whatever its control', () => {
    const required = (name: string, type: TaskSchema['fields'][number]['type'], more: Partial<TaskSchema['fields'][number]> = {}) =>
      ({ name, type, listItemType: null, required: true, defaultValue: null, enumValues: null, referenceTarget: null, label: null, ...more });
    const schema: TaskSchema = { ...TASK_SCHEMA, fields: [...TASK_SCHEMA.fields,
      required('owner', 'reference', { referenceTarget: 'person' }), required('reviewers', 'list', { listItemType: 'reference' }),
      required('agreed', 'boolean'), required('estimate', 'number'), required('summary', 'string'), required('start', 'date'),
    ] };
    const model = taskFormModel(schema, VAULT);
    const empty = newTaskValues(schema, model, PARTS);
    expect(formProblems('T', empty, model)).toEqual([
      'Owner needs a value.', 'Reviewers needs a value.', 'Agreed needs a value.', 'Estimate needs a value.', 'Summary needs a value.', 'Start needs a value.',
    ]);
    expect(formProblems('T', { ...empty, owner: '[[Avery]]', reviewers: ['[[Avery]]'], agreed: 'no', estimate: '0', summary: 'x', start: '2026-12-13' }, model)).toEqual([]);
    // A required field nobody fills in by hand (its default is a stamp) is not in the form, so it stops nothing.
    expect(formProblems('T', newTaskValues(TASK_SCHEMA, MODEL, PARTS), MODEL)).toEqual([]);
  });

  it('asks for a number in a number field', () => {
    const schema: TaskSchema = { ...TASK_SCHEMA, fields: [...TASK_SCHEMA.fields, { name: 'effort', type: 'number', listItemType: null, required: false, defaultValue: null, enumValues: null, referenceTarget: null, label: null }] };
    const model = taskFormModel(schema, VAULT);
    expect(formProblems('T', { ...values, effort: 'lots' }, model)).toEqual(['Effort needs a number.']);
    expect(formProblems('T', { ...values, effort: '3.5' }, model)).toEqual([]);
    expect(formProblems('T', { ...values, effort: '' }, model)).toEqual([]);
  });
});

describe('changedFields: what an edit writes', () => {
  const before = formValuesFrom(MODEL, {
    status: 'open', priority: 'high', scheduled: '2026-12-13', project: ['[[Project Alpha]]', '[[Project Beta]]'], tags: ['a', 'b'],
  });

  it('is nothing for an untouched form, and for the same several values in another order', () => {
    expect(changedFields(TASK_SCHEMA, MODEL, before, { ...before })).toEqual({});
    expect(changedFields(TASK_SCHEMA, MODEL, before, { ...before, project: ['[[Project Beta]]', '[[Project Alpha]]'], tags: ['b', 'a'] })).toEqual({});
  });

  it('holds each changed field as it is written, and null for one that was emptied', () => {
    expect(changedFields(TASK_SCHEMA, MODEL, before, {
      ...before, status: 'done', priority: '', scheduled: '', due: '2026-12-20',
      project: ['[[Project Alpha]]'], tags: [], blockedBy: ['Send the deck'], context: ['work'],
    })).toEqual({
      status: 'done', priority: null, scheduled: null, due: '2026-12-20',
      project: ['[[Project Alpha]]'], tags: null, blockedBy: ['[[Send the deck]]'], context: ['work'],
    });
  });

  it('writes a number as a number and a yes/no as true or false', () => {
    const extra = (name: string, type: 'number' | 'boolean') => ({ name, type, listItemType: null, required: false, defaultValue: null, enumValues: null, referenceTarget: null, label: null });
    const schema: TaskSchema = { ...TASK_SCHEMA, fields: [...TASK_SCHEMA.fields, extra('effort', 'number'), extra('billable', 'boolean')] };
    const model = taskFormModel(schema, VAULT);
    const was = formValuesFrom(model, { effort: 2, billable: true });
    expect(was).toMatchObject({ effort: '2', billable: 'yes' });
    expect(changedFields(schema, model, was, { ...was, effort: '3.5', billable: 'no' })).toEqual({ effort: 3.5, billable: false });
    expect(changedFields(schema, model, was, { ...was, effort: '', billable: '' })).toEqual({ effort: null, billable: null });
  });
});

describe('noteFormModel: the form of a note that is no task (#869)', () => {
  const model = noteFormModel(PROJECT.fields, VAULT);

  it("has a control for each of its type's fields, the status first, and none for a time stamp", () => {
    expect(model.top.map(control => control.field)).toEqual(['status']);
    expect(model.rest.map(control => [control.field, control.kind])).toEqual([
      ['people', 'link'], ['context', 'choices'], ['size', 'choice'], ['billable', 'yesno'], ['starts', 'day'], ['budget', 'number'], ['tags', 'words'],
    ]);
  });

  it('a link to the daily note of a day is a day, and is written as that link', () => {
    const meeting = noteFormModel(MEETING.fields, VAULT);
    expect(meeting.top).toEqual([{ kind: 'day', field: 'date', label: 'Date', required: true, linked: true }]);
    const before = formValuesFrom(meeting, { date: '[[2026-12-15]]' });
    expect(changedFields(MEETING, meeting, before, before)).toEqual({});
    expect(changedFields(MEETING, meeting, before, { ...before, date: '[[2026-12-16]]' })).toEqual({ date: '[[2026-12-16]]' });
  });

  it('stops a save that would empty a required field, and not one of a note that never had it', () => {
    const before = formValuesFrom(model, { status: 'open' });
    expect(fieldProblems({ ...before, status: 'done' }, model, before)).toEqual([]);
    const had = formValuesFrom(model, { context: ['work'] });
    expect(fieldProblems({ ...had, context: [] }, model, had)).toEqual(['Context needs a value.']);
    expect(fieldProblems({ ...before, budget: 'a lot' }, model, before)).toEqual(['Budget needs a number.']);
  });
});

describe('linkedDay: the day a daily-note link names', () => {
  it('reads a link by name, by path, with other text, unquoted, and the day alone; no other note', () => {
    for (const raw of ['[[2026-12-15]]', '[[Daily Notes/2026-12-15]]', '[[2026-12-15|Tuesday]]', [['2026-12-15']], '2026-12-15']) expect(linkedDay(raw)).toBe('2026-12-15');
    for (const raw of [undefined, null, '', '[[Kickoff]]', '[[2026-12-15 Kickoff]]', '[[2026-02-30]]']) expect(linkedDay(raw)).toBeNull();
  });
});

describe('canAdd: choices that can stand together', () => {
  const control = (sets?: string[][]) => ({ kind: 'choices' as const, field: 'context', label: 'Context', required: false, options: ['a', 'b', 'c'], ...(sets ? { sets } : {}) });

  it('takes any choice, unless the note\'s types list their own: then only ones one type lists all of', () => {
    expect(canAdd(control(), ['a'], 'c')).toBe(true);
    const apart = control([['a', 'b'], ['b', 'c']]);
    expect(['b', 'c'].map(choice => canAdd(apart, ['a'], choice))).toEqual([true, false]);
    expect(canAdd(apart, [], 'c')).toBe(true);
    // A note that holds such a mix already can still be changed.
    expect(canAdd(apart, ['a', 'c'], 'b')).toBe(true);
  });
});
