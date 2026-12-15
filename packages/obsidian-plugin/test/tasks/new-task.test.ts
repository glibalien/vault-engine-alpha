import { describe, expect, it } from 'vitest';
import { parseYaml, stringifyYaml } from 'obsidian';
import { partsIn } from '../../src/tasks/day-time.js';
import {
  availableName, creationFields, cutTitle, fitsFileName, isEmptyValue, MAX_NAME_BYTES, taskFileName, taskNoteText, newTaskFileName,
} from '../../src/tasks/new-task.js';
import type { TaskSchema } from '../../src/engine/task-schema.js';
import { TASK_SCHEMA } from './fixtures.js';

const PARTS = partsIn(new Date('2026-12-13T09:05:07Z'), 'UTC');

describe('taskFileName: a title as a file name (#814)', () => {
  it("replaces the characters Engine replaces, each with a dash", () => {
    expect(taskFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a-b-c-d-e-f-g-h-i-j');
    expect(taskFileName('Call: the buyer?')).toBe('Call- the buyer-');
  });

  it('removes what would break a link to the note', () => {
    expect(taskFileName('Fix #12 [urgent] ^now')).toBe('Fix 12 urgent now');
  });

  it('closes up white space and drops dots and spaces at either end', () => {
    expect(taskFileName('  Send   the\tdeck  ')).toBe('Send the deck');
    expect(taskFileName('...Later. ')).toBe('Later');
    expect(taskFileName('v1.2 notes')).toBe('v1.2 notes');
  });

  it('is empty when nothing is left', () => {
    expect(taskFileName('')).toBe('');
    expect(taskFileName(' # . ')).toBe('');
  });
});

describe('cutTitle and fitsFileName: a name a file system takes', () => {
  it('leaves a title that fits alone', () => {
    expect(cutTitle('Call the buyer')).toBe('Call the buyer');
    expect(fitsFileName('Call the buyer')).toBe(true);
  });

  it('counts bytes, not characters', () => {
    expect(fitsFileName('x'.repeat(MAX_NAME_BYTES))).toBe(true);
    expect(fitsFileName('x'.repeat(MAX_NAME_BYTES + 1))).toBe(false);
    expect(fitsFileName('é'.repeat(121))).toBe(false);          // two bytes each
    expect(new TextEncoder().encode(cutTitle('é'.repeat(150))).length).toBeLessThanOrEqual(MAX_NAME_BYTES);
  });

  it('cuts at a word in the second half, else where it must', () => {
    const words = `${'word '.repeat(60)}end`;
    const cut = cutTitle(words);
    expect(words.startsWith(`${cut} `)).toBe(true);
    expect(cut.endsWith('word')).toBe(true);
    expect(cutTitle(`start ${'x'.repeat(300)}`)).toBe(`start ${'x'.repeat(194)}`);
  });
});

describe('availableName: a title that is taken gets a number', () => {
  it('is the name itself when free, else the first free number from 2', () => {
    const taken = new Set(['Call the buyer', 'Call the buyer 2']);
    expect(availableName('Send the deck', n => taken.has(n))).toBe('Send the deck');
    expect(availableName('Call the buyer', n => taken.has(n))).toBe('Call the buyer 3');
  });

  it('gives up past 99', () => {
    expect(availableName('Call the buyer', () => true)).toBeNull();
    const all = new Set(['T', ...Array.from({ length: 97 }, (_, i) => `T ${i + 2}`)]);   // T, T 2 … T 98
    expect(availableName('T', n => all.has(n))).toBe('T 99');
  });
});

describe("creationFields: a new task's fields, from the schema", () => {
  it('gives every field its default, required or not, with $now as the day or time', () => {
    expect(creationFields(TASK_SCHEMA, {}, PARTS)).toEqual([
      ['status', 'open'],
      ['priority', 'normal'],
      ['date', '[[2026-12-13]]'],                 // a link field's default is written as a link
      ['scheduled', '2026-12-13'],
      ['dateCreated', '2026-12-13T09:05:07'],
    ]);
  });

  it('takes a given value over a default, and leaves a field given as empty out whatever its default', () => {
    const fields = Object.fromEntries(creationFields(TASK_SCHEMA, { status: 'done', scheduled: '', priority: null, due: '2026-12-20' }, PARTS));
    expect(fields).toMatchObject({ status: 'done', due: '2026-12-20' });
    expect(fields).not.toHaveProperty('scheduled');
    expect(fields).not.toHaveProperty('priority');
  });

  it('writes link fields as links, wrapped once, and a list field as a list', () => {
    const fields = Object.fromEntries(creationFields(TASK_SCHEMA, {
      project: ['Project Alpha', '[[Project Beta]]', ' '], blockedBy: 'Send the deck', context: 'work', tags: ['a', 'b'],
    }, PARTS));
    expect(fields['project']).toEqual(['[[Project Alpha]]', '[[Project Beta]]']);
    expect(fields['blockedBy']).toEqual(['[[Send the deck]]']);
    expect(fields['context']).toEqual(['work']);
    expect(fields['tags']).toEqual(['a', 'b']);
  });

  it("keeps the schema's order, with given fields the schema lacks last, in the order given", () => {
    const names = creationFields(TASK_SCHEMA, { zebra: 1, due: '2026-12-20', apple: 'x', empty: '' }, PARTS).map(([name]) => name);
    expect(names).toEqual(['status', 'priority', 'date', 'scheduled', 'due', 'dateCreated', 'zebra', 'apple']);
  });

  it('counts only nothing as empty: zero and false are values', () => {
    expect([null, undefined, '', '  ', []].every(isEmptyValue)).toBe(true);
    expect([0, false, 'x', ['x'], {}].some(isEmptyValue)).toBe(false);
  });
});

describe('taskNoteText: the note as it is written', () => {
  const fields = creationFields(TASK_SCHEMA, { project: ['Project Alpha'] }, PARTS);

  it('puts the type key first, as a list, then the fields in order, with no body', () => {
    const text = taskNoteText('types', ['task'], fields, '', stringifyYaml);
    expect(text).toBe([
      '---',
      'types:',
      '  - task',
      'status: open',
      'priority: normal',
      'project:',
      '  - "[[Project Alpha]]"',
      'date: "[[2026-12-13]]"',
      'scheduled: 2026-12-13',
      'dateCreated: 2026-12-13T09:05:07',
      '---',
      '',
    ].join('\n'));
  });

  it('puts the body after a blank line, trimmed, with a closing newline', () => {
    const text = taskNoteText('kind', ['todo'], [['status', 'open']], '\n\nBring the contract.\n\n- and a pen\n\n', stringifyYaml);
    expect(text).toBe('---\nkind:\n  - todo\nstatus: open\n---\n\nBring the contract.\n\n- and a pen\n');
  });

  it('never writes the type key twice', () => {
    const text = taskNoteText('types', ['task'], [['types', ['note']], ['status', 'open']], '', stringifyYaml);
    expect(parseYaml(text.slice(4, text.lastIndexOf('---')))).toEqual({ types: ['task'], status: 'open' });
  });
});

describe('a new task beside the one a task plugin makes (#814)', () => {
  // The comparison #814 asked for. A task plugin's own note for the title "Buy milk", with the same
  // defaults (status open, priority normal, scheduled today), holds: status, priority, scheduled,
  // dateCreated, dateModified, its type key as plain text, and an id. Here: the kind's own fields in
  // the schema's order, the type key first as a list, the daily-note link the schema requires, and
  // no dateModified or id, which nothing in the suite reads.
  it('holds the same values under the same names, in Engine\'s shape', () => {
    const text = taskNoteText('types', ['task'], creationFields(TASK_SCHEMA, {}, PARTS), '', stringifyYaml);
    const frontmatter = parseYaml(text.slice(4, text.lastIndexOf('---'))) as Record<string, unknown>;
    expect(Object.keys(frontmatter)).toEqual(['types', 'status', 'priority', 'date', 'scheduled', 'dateCreated']);
    expect(frontmatter).toEqual({
      types: ['task'], status: 'open', priority: 'normal', date: '[[2026-12-13]]',
      scheduled: '2026-12-13', dateCreated: '2026-12-13T09:05:07',
    });
  });

  it('a kind with no defaults gets the type key alone', () => {
    const bare: TaskSchema = { type: 'todo', directory: null, filenameTemplate: null, fields: [] };
    expect(taskNoteText('types', ['todo'], creationFields(bare, {}, PARTS), '', stringifyYaml)).toBe('---\ntypes:\n  - todo\n---\n');
  });
});

describe('newTaskFileName: a new task note\'s name, by title or by the kind\'s template (#845)', () => {
  it('is the title made safe when the kind has no template', () => {
    expect(newTaskFileName(null, 'Call: the buyer?', {}, '2026-12-13')).toEqual({ name: 'Call- the buyer-' });
  });

  it('fills the template as create-node does, drops its `.md` and makes the result safe the same way', () => {
    expect(newTaskFileName('{date} - {title}.md', 'Call: the buyer', {}, '2026-12-13')).toEqual({ name: '2026-12-13 - Call- the buyer' });
    expect(newTaskFileName('{client}/{title}.md', 'Kickoff', { client: 'Acme' }, '2026-12-13')).toEqual({ name: 'Acme-Kickoff' });
  });

  it('names the fields a template needs and the task lacks', () => {
    expect(newTaskFileName('{client} - {title}.md', 'Kickoff', {}, '2026-12-13')).toEqual({ missing: ['client'] });
  });
});
