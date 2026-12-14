import { describe, expect, it } from 'vitest';
import { completedDayChange, type TaskCompletionNames, type TaskStatusChange } from './task-completion.js';

const NAMES: TaskCompletionNames = { taskType: 'task', taskStatusField: 'status', taskDoneStatuses: ['done', 'shipped'], taskCompletedField: 'completedDate' };
const TODAY = '2026-12-13';
const change = (statusBefore: unknown, statusAfter: unknown, completedBefore: unknown = undefined, types: string[] = ['task']): TaskStatusChange =>
  ({ types, statusBefore, statusAfter, completedBefore, today: TODAY });

describe('completedDayChange: what a status change does to a task\'s completed day (#841)', () => {
  it('sets the day when a task becomes done, and when a new task is made done', () => {
    expect(completedDayChange(NAMES, change('open', 'done'))).toEqual({ field: 'completedDate', value: TODAY });
    expect(completedDayChange(NAMES, change(undefined, 'done'))).toEqual({ field: 'completedDate', value: TODAY });
    expect(completedDayChange(NAMES, change(' open ', ' done '))).toEqual({ field: 'completedDate', value: TODAY });
    // A day left over from an earlier completion is replaced: the task was done again today.
    expect(completedDayChange(NAMES, change('open', 'done', '2026-11-01'))).toEqual({ field: 'completedDate', value: TODAY });
  });

  it('removes the day when a task stops being done, and leaves alone a task that holds none', () => {
    expect(completedDayChange(NAMES, change('done', 'open', '2026-12-01'))).toEqual({ field: 'completedDate', value: null });
    expect(completedDayChange(NAMES, change('done', undefined, '2026-12-01'))).toEqual({ field: 'completedDate', value: null });
    expect(completedDayChange(NAMES, change('done', 'open'))).toBeNull();
    // Dropped without being done: no day, and a stale one goes.
    expect(completedDayChange(NAMES, change('open', 'dropped'))).toBeNull();
    expect(completedDayChange(NAMES, change('open', 'dropped', '2026-11-01'))).toEqual({ field: 'completedDate', value: null });
  });

  it('keeps the day between two done statuses, and gives one to a done task that had none', () => {
    expect(completedDayChange(NAMES, change('done', 'shipped', '2026-12-01'))).toBeNull();
    expect(completedDayChange(NAMES, change('done', 'shipped'))).toEqual({ field: 'completedDate', value: TODAY });
  });

  it('does nothing for a write that leaves the status as it was', () => {
    // An old done task with no day is not stamped because something else about it was edited.
    expect(completedDayChange(NAMES, change('done', 'done'))).toBeNull();
    expect(completedDayChange(NAMES, change('open', 'open', '2026-11-01'))).toBeNull();
    expect(completedDayChange(NAMES, change(undefined, undefined))).toBeNull();
    expect(completedDayChange(NAMES, change('', null))).toBeNull();
  });

  it('does nothing for a note that is no task: a project may share the status field', () => {
    expect(completedDayChange(NAMES, change('open', 'done', undefined, ['project']))).toBeNull();
    expect(completedDayChange(NAMES, change('open', 'done', undefined, []))).toBeNull();
    expect(completedDayChange(NAMES, change('open', 'done', undefined, ['project', 'task']))).not.toBeNull();
  });

  it('does nothing where the vault map names no task kind, no status field or no completed-day field', () => {
    for (const names of [
      { ...NAMES, taskType: null }, { ...NAMES, taskStatusField: null }, { ...NAMES, taskCompletedField: null },
      { ...NAMES, taskCompletedField: 'status' },
    ]) expect(completedDayChange(names, change('open', 'done'))).toBeNull();
    // No status means done to this vault: nothing is ever completed.
    expect(completedDayChange({ ...NAMES, taskDoneStatuses: [] }, change('open', 'done'))).toBeNull();
  });

  it('reads a status that is not text as no status', () => {
    expect(completedDayChange(NAMES, change(['done'], 'done'))).toEqual({ field: 'completedDate', value: TODAY });
    expect(completedDayChange(NAMES, change('open', { a: 1 }))).toBeNull();
  });
});
