/**
 * What a change of a task's status does to its completed day (#841).
 *
 * The vault map may name a field that holds the day a task was done (`taskCompletedField`). The
 * rule: a task whose status becomes a done status gets that day; one whose status becomes any
 * other loses it. It is applied by whoever writes the note: the Engine for a status set through a
 * tool (`update-node`, `batch-mutate`, `create-node`), the Obsidian plugin for a status it writes
 * into a task note itself. Both call this one function. A status typed into a note by hand gets
 * no day: the Engine's watcher reads files and never writes them.
 */

/** The vault map's names the rule reads. Every one may be none. */
export interface TaskCompletionNames {
  taskType: string | null;
  taskStatusField: string | null;
  taskDoneStatuses: readonly string[];
  taskCompletedField: string | null;
}

export interface TaskStatusChange {
  /** The note's kinds, as the write leaves them. */
  types: readonly string[];
  /** The status the note held before the write; nothing for a new note or one that had none. */
  statusBefore: unknown;
  /** The status the write leaves; nothing when it removes the status. */
  statusAfter: unknown;
  /** What the completed-day field held before the write. */
  completedBefore: unknown;
  /** The day the write is made, YYYY-MM-DD, in the zone the caller takes days in. */
  today: string;
}

/** The field to write and its value; a null value removes the field. */
export interface CompletedDayChange {
  field: string;
  value: string | null;
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';

/**
 * The write that follows a task's status change, or null when none does.
 *
 * - Nothing follows for a note that is no task, a vault that names no status field or no
 *   completed-day field, or a write that leaves the status as it was.
 * - A status that becomes done sets the day to `today`, unless the task was done already and
 *   holds a day: moving between two done statuses keeps the day it was completed.
 * - Any other status removes the day when the task holds one. A task dropped without being done
 *   was not completed, so it keeps none.
 *
 * A caller that sets the completed-day field itself in the same write does not ask: its value
 * stands.
 */
export function completedDayChange(names: TaskCompletionNames, change: TaskStatusChange): CompletedDayChange | null {
  const { taskType, taskStatusField: statusField, taskCompletedField: field } = names;
  if (taskType === null || statusField === null || field === null || field === statusField) return null;
  if (!change.types.includes(taskType)) return null;
  const before = text(change.statusBefore);
  const after = text(change.statusAfter);
  if (before === after) return null;
  const holdsDay = text(change.completedBefore) !== '';
  if (names.taskDoneStatuses.includes(after)) {
    return names.taskDoneStatuses.includes(before) && holdsDay ? null : { field, value: change.today };
  }
  return holdsDay ? { field, value: null } : null;
}
