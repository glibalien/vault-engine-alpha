import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VIEW_VOCABULARY, isVizSpec, vizQueryArgs, type ViewVocabulary, type VizSpec } from '@vault/viz-ui';
import { makeTasksBoard, tasksBoardViews } from '../../src/boards/tasks-board.js';

/** A vault that names its task fields: the defaults, plus a project field. */
const V: ViewVocabulary = { ...DEFAULT_VIEW_VOCABULARY, taskProjectField: 'project' };
const titles = (views: VizSpec[]) => views.map(view => view.title);
const view = (views: VizSpec[], title: string) => views.find(v => v.title === title)!;

describe('tasksBoardViews: a starter Tasks board from the vault map (#814)', () => {
  const views = tasksBoardViews(V);

  it('has six views, each a valid view of the task kind reading up to 200 tasks', () => {
    expect(titles(views)).toEqual(['Today', 'Upcoming', 'Overdue', 'By project', 'Board', 'Calendar']);
    for (const spec of views) {
      expect(isVizSpec(spec), spec.title).toBe(true);
      expect(spec.query['types'], spec.title).toEqual(['task']);
      expect(spec.query['limit'], spec.title).toBe(200);
    }
  });

  it('Today: to do, and scheduled by today, or unscheduled and due by today or never', () => {
    expect(view(views, 'Today')).toEqual({
      kind: 'list', title: 'Today', display_fields: ['priority', 'due'],
      // Highest priority first (#846).
      column_sort: { field: 'priority', order: 'desc' },
      query: {
        types: ['task'], limit: 200,
        fields: { status: { one_of: ['open', 'in-progress', 'blocked'] } },
        where: { any: [
          { fields: { scheduled: { lt: '$today+1d' } } },
          { all: [{ fields: { scheduled: { exists: false } } }, { any: [{ fields: { due: { exists: false } } }, { fields: { due: { lt: '$today+1d' } } }] }] },
        ] },
      },
    });
  });

  it('Upcoming, Overdue and By project filter by days that follow today and group as a list can', () => {
    expect(view(views, 'Upcoming')).toMatchObject({
      kind: 'list', group_by: 'scheduled', column_sort: { field: 'priority', order: 'desc' },
      query: { fields: { status: { one_of: ['open', 'in-progress', 'blocked'] }, scheduled: { gte: '$today', lt: '$today+8d' } } },
    });
    expect(view(views, 'Overdue')).toMatchObject({
      kind: 'list', display_fields: ['due', 'priority'], column_sort: { field: 'due', order: 'asc' },
      query: { fields: { status: { one_of: ['open', 'in-progress', 'blocked', 'backlog'] }, due: { lt: '$today' } } },
    });
    expect(view(views, 'By project')).toMatchObject({ kind: 'list', group_by: 'project', display_fields: ['priority', 'scheduled', 'due'] });
  });

  it('Board is a kanban by status and Calendar plots the scheduled day', () => {
    expect(view(views, 'Board')).toMatchObject({ kind: 'kanban', group_by: 'status', query: { fields: { status: { one_of: ['open', 'in-progress', 'blocked', 'backlog'] } } } });
    expect(view(views, 'Calendar')).toMatchObject({ kind: 'calendar', date_field: 'scheduled' });
  });

  it("uses the vault's own names and status values", () => {
    const other = tasksBoardViews({
      ...V, taskType: 'todo', taskStatusField: 'state', taskActiveStatuses: ['todo', 'doing'], taskBlockedStatuses: ['waiting'],
      taskBacklogStatuses: ['someday'], dueField: 'deadline', scheduledField: 'planned', priorityField: null, taskProjectField: 'part of',
    });
    expect(view(other, 'Today').query).toMatchObject({ types: ['todo'], fields: { state: { one_of: ['todo', 'doing', 'waiting'] } } });
    expect(JSON.stringify(view(other, 'Today').query['where'])).toContain('"planned":{"lt":"$today+1d"}');
    expect(view(other, 'Overdue')).toMatchObject({ display_fields: ['deadline'], column_sort: { field: 'deadline', order: 'asc' }, query: { fields: { deadline: { lt: '$today' } } } });
    // No priority field: no priority order.
    expect(view(other, 'Today').column_sort).toBeUndefined();
    expect(view(other, 'By project').group_by).toBe('part of');
  });

  it('leaves out a view whose field the vault does not name', () => {
    expect(tasksBoardViews({ ...V, taskType: null })).toEqual([]);
    expect(titles(tasksBoardViews({ ...V, taskProjectField: null }))).toEqual(['Today', 'Upcoming', 'Overdue', 'Board', 'Calendar']);
    expect(titles(tasksBoardViews({ ...V, dueField: null }))).toEqual(['Today', 'Upcoming', 'By project', 'Board', 'Calendar']);
    expect(titles(tasksBoardViews({ ...V, scheduledField: null, dueField: null }))).toEqual(['By project', 'Board']);
    // No status field: nothing to filter or make columns by.
    const noStatus = tasksBoardViews({ ...V, taskStatusField: null });
    expect(titles(noStatus)).toEqual(['Today', 'Upcoming', 'Overdue', 'By project', 'Calendar']);
    expect(view(noStatus, 'Overdue').query['fields']).toEqual({ due: { lt: '$today' } });
  });

  it('with no scheduled field, Today and Upcoming go by the due day', () => {
    const byDue = tasksBoardViews({ ...V, scheduledField: null });
    expect(view(byDue, 'Today').query['where']).toEqual({ fields: { due: { lt: '$today+1d' } } });
    expect(view(byDue, 'Upcoming')).toMatchObject({ group_by: 'due', display_fields: ['priority'], query: { fields: { due: { gte: '$today', lt: '$today+8d' } } } });
    expect(view(byDue, 'Calendar').date_field).toBe('due');
    // With no due field, Today is the scheduled day alone.
    const noDue = tasksBoardViews({ ...V, dueField: null });
    expect(view(noDue, 'Today').query['where']).toEqual({ any: [{ fields: { scheduled: { lt: '$today+1d' } } }, { fields: { scheduled: { exists: false } } }] });
  });

  it('every view sends its day filters as saved: Engine reads them, in the owner\'s time zone (#843)', () => {
    for (const spec of views) {
      const saved = JSON.stringify(spec.query);
      const sent = JSON.stringify(vizQueryArgs(spec, V));
      // What a view about a day holds is what it sends, and no view sends a date of this device's.
      expect((sent.match(/\$today[^"]*/g) ?? []).sort(), spec.title).toEqual((saved.match(/\$today[^"]*/g) ?? []).sort());
      expect(sent, spec.title).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    }
    expect(JSON.stringify(vizQueryArgs(view(views, 'Upcoming'), V))).toContain('"scheduled":{"gte":"$today","lt":"$today+8d"}');
  });
});

describe('makeTasksBoard', () => {
  const client = (existing: string[] = []) => ({
    list: vi.fn(async () => existing.map((name, i) => ({ id: `b${i}`, name, updated_at: 0, card_count: 1 }))),
    save: vi.fn(async (_input: { name: string; cards: Array<{ card_id: string; spec: unknown; layout: { order: number } }> }) => ({ id: 'new' })),
  });
  let n = 0;
  const makeId = () => `card-${++n}`;

  it('saves one board named Tasks with the views in order', async () => {
    const c = client(['Reading']);
    expect(await makeTasksBoard(c as never, V, makeId)).toEqual({ made: true, views: 6, id: 'new' });
    const saved = c.save.mock.calls[0]![0];
    expect(saved.name).toBe('Tasks');
    expect(saved.cards.map(card => [(card.spec as VizSpec).title, card.layout.order])).toEqual(
      [['Today', 0], ['Upcoming', 1], ['Overdue', 2], ['By project', 3], ['Board', 4], ['Calendar', 5]]);
    expect(new Set(saved.cards.map(card => card.card_id)).size).toBe(6);
  });

  it('makes no second board of that name, and none without a task kind', async () => {
    const there = client(['tasks ']);
    expect(await makeTasksBoard(there as never, V, makeId)).toEqual({ made: false, reason: 'exists', id: 'b0' });
    expect(there.save).not.toHaveBeenCalled();
    const none = client();
    expect(await makeTasksBoard(none as never, { ...V, taskType: null }, makeId)).toEqual({ made: false, reason: 'no-task-kind' });
    expect(none.list).not.toHaveBeenCalled();
  });
});
