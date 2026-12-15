import type { VizSpec, ViewVocabulary } from '@vault/viz-ui';
import type { BoardClient } from '@vault/board-core';
import { addCard, type BoardCard } from '@vault/board-core';

/**
 * A starter Tasks board (#814): the views of tasks a task plugin ships, as board views, built from
 * the vault map's names. Its day filters follow today (`$today`, which Engine reads each time a
 * view asks, #843), so "Today" is about today on any day it is opened. It is a board like any other once made: its
 * views can be changed, removed or added to.
 */

export const TASKS_BOARD_NAME = 'Tasks';
/** Every view reads up to this many tasks: the most query-nodes returns. */
const LIMIT = 200;

const named = (...fields: Array<string | null>): string[] => fields.filter((f): f is string => f !== null);

/**
 * The board's views for a vault. Each is filtered to the task kind and left out when a name it
 * needs is none: no views at all without a task kind.
 *
 * - Today: tasks to do that are scheduled for today or earlier, or have no scheduled day and are
 *   due today, earlier, or never.
 * - Upcoming: tasks to do scheduled in the next seven days, in sections by day.
 * - Overdue: tasks not done whose due day has passed.
 * - By project: tasks to do, in sections by the project field.
 * - Board: tasks not done, in columns by status.
 * - Calendar: tasks not done, by scheduled day (or due day when the vault has no scheduled field).
 *
 * "To do" is an active or blocked status; "not done" adds the backlog statuses.
 */
export function tasksBoardViews(v: ViewVocabulary): VizSpec[] {
  if (v.taskType === null) return [];
  const types = [v.taskType];
  const status = v.taskStatusField;
  const toDo = [...v.taskActiveStatuses, ...v.taskBlockedStatuses];
  const notDone = [...toDo, ...v.taskBacklogStatuses];
  const withStatus = (values: readonly string[]): Record<string, unknown> =>
    status !== null && values.length > 0 ? { [status]: { one_of: [...new Set(values)] } } : {};
  const { scheduledField: scheduled, dueField: due, priorityField: priority, taskProjectField: project } = v;
  const tomorrow = '$today+1d';
  // Highest priority first, by what the values mean (#846: urgent above low, not by spelling).
  const highestFirst = priority === null ? {} : { column_sort: { field: priority, order: 'desc' as const } };
  const views: VizSpec[] = [];

  if (scheduled !== null || due !== null) {
    // Scheduled by today; or not scheduled, and due by today or not due at all.
    const dueByToday = due === null ? null : { any: [{ fields: { [due]: { exists: false } } }, { fields: { [due]: { lt: tomorrow } } }] };
    const where = scheduled === null
      ? { fields: { [due as string]: { lt: tomorrow } } }
      : { any: [
          { fields: { [scheduled]: { lt: tomorrow } } },
          dueByToday === null ? { fields: { [scheduled]: { exists: false } } } : { all: [{ fields: { [scheduled]: { exists: false } } }, dueByToday] },
        ] };
    views.push({
      kind: 'list', title: 'Today', query: { types, fields: withStatus(toDo), where, limit: LIMIT }, display_fields: named(priority, due),
      ...highestFirst,
    });
  }
  const upcoming = scheduled ?? due;
  if (upcoming !== null) {
    views.push({
      kind: 'list', title: 'Upcoming', group_by: upcoming,
      query: { types, fields: { ...withStatus(toDo), [upcoming]: { gte: '$today', lt: '$today+8d' } }, limit: LIMIT },
      display_fields: named(priority, upcoming === due ? null : due),
      ...highestFirst,
    });
  }
  if (due !== null) {
    views.push({
      kind: 'list', title: 'Overdue',
      query: { types, fields: { ...withStatus(notDone), [due]: { lt: '$today' } }, limit: LIMIT },
      display_fields: named(due, priority),
      // Oldest first (#846).
      column_sort: { field: due, order: 'asc' },
    });
  }
  if (project !== null) {
    views.push({
      kind: 'list', title: 'By project', group_by: project,
      query: { types, fields: withStatus(toDo), limit: LIMIT }, display_fields: named(priority, scheduled, due),
    });
  }
  if (status !== null) {
    views.push({
      kind: 'kanban', title: 'Board', group_by: status,
      query: { types, fields: withStatus(notDone), limit: LIMIT }, display_fields: named(priority, due),
    });
  }
  const dated = scheduled ?? due;
  if (dated !== null) {
    views.push({
      kind: 'calendar', title: 'Calendar', date_field: dated,
      query: { types, fields: withStatus(notDone), limit: LIMIT }, display_fields: named(priority),
    });
  }
  return views;
}

export type TasksBoardResult =
  | { made: true; views: number; id: string }
  | { made: false; reason: 'exists'; id: string }
  | { made: false; reason: 'no-task-kind' };

/**
 * Save the Tasks board, unless the vault names no task kind or a board of that name is there
 * already: a second one would only confuse, and the first may have been changed since.
 */
export async function makeTasksBoard(client: Pick<BoardClient, 'list' | 'save'>, v: ViewVocabulary, makeId: () => string): Promise<TasksBoardResult> {
  const views = tasksBoardViews(v);
  if (views.length === 0) return { made: false, reason: 'no-task-kind' };
  const there = (await client.list()).find(board => board.name.trim().toLowerCase() === TASKS_BOARD_NAME.toLowerCase());
  if (there) return { made: false, reason: 'exists', id: there.id };
  const cards = views.reduce<BoardCard[]>((all, spec) => addCard(all, spec, makeId), []);
  const { id } = await client.save({ name: TASKS_BOARD_NAME, cards });
  return { made: true, views: views.length, id };
}
