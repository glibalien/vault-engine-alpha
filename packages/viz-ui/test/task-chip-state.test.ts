import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW_VOCABULARY } from '../src/view-vocabulary.js';
import { dueLabel, isTask, priorityTone, taskChipState } from '../src/task-chip-state.js';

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
