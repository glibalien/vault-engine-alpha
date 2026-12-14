import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW_VOCABULARY } from '../src/view-vocabulary.js';
import {
  dayLabel, dayWord, dueLabel, fieldLinks, isOpenTask, isTask, linkName, openBlockers, priorityTone, shiftDay,
  taskChipState,
} from '../src/task-chip-state.js';

const v = DEFAULT_VIEW_VOCABULARY;
const task = (fields: Record<string, unknown>, types = ['task']) => ({ types, fields });

describe('task chip state: what a chip shows, by the vault map (#564)', () => {
  it('is a chip only for a task kind, by the map', () => {
    expect(isTask(task({}), v)).toBe(true);
    expect(isTask(task({}, ['person']), v)).toBe(false);
    expect(taskChipState(task({}, ['meeting']), v, '2026-12-12')).toBeNull();
    expect(taskChipState(task({}), { ...v, taskType: null }, '2026-12-12')).toBeNull();
    expect(isTask(task({}, ['todo']), { ...v, taskType: 'todo' })).toBe(true);
  });

  it('ticks to the tick value and unticks to the untick value, done by the done statuses', () => {
    const open = taskChipState(task({ status: 'open' }), v, '2026-12-12')!;
    expect(open).toMatchObject({ status: 'open', done: false, tickable: true, statusField: 'status', toggleTo: 'done' });
    const done = taskChipState(task({ status: 'done' }), v, '2026-12-12')!;
    expect(done).toMatchObject({ done: true, toggleTo: 'open' });
    // A vault whose tick value isn't a done status gets no box, as the List view.
    expect(taskChipState(task({ status: 'open' }), { ...v, taskTickStatus: 'closed' }, '2026-12-12')!.tickable).toBe(false);
  });

  it('reads the priority and the due day, overdue only when not done', () => {
    const chip = taskChipState(task({ status: 'open', priority: 'High', due: '2026-12-01' }), v, '2026-12-12')!;
    expect(chip).toMatchObject({ priority: 'High', priorityTone: 'high', due: '2026-12-01', overdue: true });
    expect(taskChipState(task({ status: 'done', due: '2026-12-01' }), v, '2026-12-12')!.overdue).toBe(false);
    expect(taskChipState(task({ status: 'open', due: '2026-12-12T09:00' }), v, '2026-12-12')!).toMatchObject({ due: '2026-12-12', overdue: false });
    expect(taskChipState(task({ status: 'open' }), { ...v, priorityField: null, dueField: null }, '2026-12-12')!)
      .toMatchObject({ priority: null, priorityTone: null, due: null });
  });

  it('ranks common priority words, and gives any other a neutral tone', () => {
    expect(['low', 'normal', 'High', 'critical', 'p2'].map(priorityTone)).toEqual(['low', 'normal', 'high', 'urgent', 'other']);
  });

  it('labels a due day short, with the year when it is another year', () => {
    expect(dueLabel('2026-12-15', '2026-12-12')).toBe('Dec 15');
    expect(dueLabel('2027-01-04', '2026-12-12')).toBe('Jan 4, 2027');
  });
});

describe('fuller chips: the scheduled day and what blocks a task (#814)', () => {
  const named = { ...v, taskBlockedByField: 'blockedBy' };

  it('reads the scheduled day like the due day, and nothing when the vault names no such field', () => {
    expect(taskChipState(task({ status: 'open', scheduled: '2026-12-14' }), v, '2026-12-12')!.scheduled).toBe('2026-12-14');
    expect(taskChipState(task({ status: 'open', scheduled: '2026-12-14T09:30' }), v, '2026-12-12')!.scheduled).toBe('2026-12-14');
    expect(taskChipState(task({ status: 'open' }), v, '2026-12-12')!.scheduled).toBeNull();
    expect(taskChipState(task({ status: 'open', scheduled: '2026-12-14' }), { ...v, scheduledField: null }, '2026-12-12')!.scheduled).toBeNull();
  });

  it('reads the blocked-by links only when the vault names that field', () => {
    const facts = task({ status: 'open', blockedBy: ['[[Send the deck]]', '[[Tasks/Book the room|the room]]'] });
    expect(taskChipState(facts, v, '2026-12-12')!.blockedBy).toEqual([]);
    expect(taskChipState(facts, named, '2026-12-12')!.blockedBy).toEqual(['Send the deck', 'Tasks/Book the room']);
  });

  it('reads the links a field holds, however they are written', () => {
    expect(fieldLinks('[[Send the deck]]')).toEqual(['Send the deck']);
    expect(fieldLinks('[[Send the deck|the deck]]')).toEqual(['Send the deck']);
    expect(fieldLinks('[[Send the deck#Next steps]]')).toEqual(['Send the deck#Next steps']);
    expect(fieldLinks('Send the deck')).toEqual(['Send the deck']);
    expect(fieldLinks(['[[A]]', 'B', '[[A]]'])).toEqual(['A', 'B']);
    // An unquoted link as YAML reads it, alone and in a list.
    expect(fieldLinks([['A']])).toEqual(['A']);
    expect(fieldLinks([[['A']], '[[B]]'])).toEqual(['A', 'B']);
    // Anything else is no link.
    expect(fieldLinks({ uid: '[[A]]' })).toEqual([]);
    expect(fieldLinks([{ uid: '[[A]]' }, 7, null, ''])).toEqual([]);
    expect(fieldLinks(7)).toEqual([]);
    expect(fieldLinks(undefined)).toEqual([]);
    expect(fieldLinks('[[ ]]')).toEqual([]);
  });

  it('names a link by its note, without folder or heading', () => {
    expect(['Send the deck', 'Tasks/Send the deck', 'Tasks/Send the deck.md', 'Send the deck#Next steps', 'A^block'].map(linkName))
      .toEqual(['Send the deck', 'Send the deck', 'Send the deck', 'Send the deck', 'A']);
  });

  it('counts a blocker only while it is a task still to do', () => {
    const notes: Record<string, ReturnType<typeof task>> = {
      Open: task({ status: 'open' }), Waiting: task({ status: 'blocked' }), Someday: task({ status: 'backlog' }),
      Done: task({ status: 'done' }), Dropped: task({ status: 'dropped' }), Person: task({}, ['person']),
    };
    expect(openBlockers(['Open', 'Waiting', 'Someday', 'Done', 'Dropped', 'Person', 'Nobody'], link => notes[link] ?? null, v))
      .toEqual(['Open', 'Waiting', 'Someday']);
    expect(isOpenTask(task({ status: '' }), v)).toBe(true);
    expect(isOpenTask(task({}), { ...v, taskStatusField: null })).toBe(true);
    expect(isOpenTask(task({ status: 'open' }, ['note']), v)).toBe(false);
  });

  it('writes Today, Tomorrow and Yesterday for those days when asked, and the date otherwise', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(['2026-12-12', '2026-12-13', '2026-12-11', '2026-12-14'].map(day => dayWord(day, '2026-12-12')))
      .toEqual(['Today', 'Tomorrow', 'Yesterday', null]);
    expect(dayLabel('2026-12-13', '2026-12-12', true)).toBe('Tomorrow');
    expect(dayLabel('2026-12-13', '2026-12-12', false)).toBe('Dec 13');
    expect(dayLabel('2026-12-20', '2026-12-12', true)).toBe('Dec 20');
  });
});

describe('what a status change does to the completed day is not decided here (#841)', () => {
  it('viz-ui exports no rule for it: the note\'s writer applies the one in @vault/contract', async () => {
    const exported = Object.keys(await import('../src/index.js'));
    expect(exported.filter(name => /taskStatusFields|completedDay/i.test(name))).toEqual([]);
  });
});
