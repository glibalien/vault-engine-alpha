import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ViewVocabulary } from '@vault/viz-ui';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';
import { TaskRelations } from '../../src/tasks/relations.js';
import { CLOSED_SHOWN, LISTS_SETTLE_MS, TaskPanel } from '../../src/tasks/TaskPanel.js';
import { writeTaskFields, taskKind } from '../../src/tasks/task-writer.js';
import { fakeVault, frontmatterOf } from './fake-vault.js';
import { VAULT } from './fixtures.js';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const task = (fields: string) => `---\ntypes:\n  - task\n${fields}---\n`;
const NOTES = (): Record<string, string> => ({
  'Projects/Project Alpha.md': '---\ntypes:\n  - project\n---\n',
  'Notes/Empty.md': '',
  'People/Avery.md': '---\ntypes:\n  - person\n---\n',
  'Tasks/Plan the launch.md': task('status: open\nproject:\n  - "[[Project Alpha]]"\ndue: 2026-12-20\nblockedBy:\n  - "[[Book the room]]"\n  - "[[Avery]]"\n'),
  'Tasks/Book the room.md': task('status: open\nproject:\n  - "[[Plan the launch]]"\npriority: high\n'),
  'Tasks/Order the cake.md': task('status: backlog\nproject:\n  - "[[Plan the launch]]"\n'),
  'Tasks/Send invites.md': task('status: done\ncompletedDate: 2026-12-01\nproject:\n  - "[[Plan the launch]]"\n'),
  'Tasks/Overdue thing.md': task('status: open\nproject:\n  - "[[Project Alpha]]"\ndue: 2026-12-01\n'),
  'Tasks/Dropped thing.md': task('status: dropped\nproject:\n  - "[[Project Alpha]]"\n'),
});

function setup(notes: Record<string, string> = NOTES(), vocabulary: ViewVocabulary = VAULT) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-13T09:00:00Z'));
  const vault = fakeVault(notes);
  const chips = new ObsidianTaskChips(vault.app as never, {
    vault: () => ({ vocabulary, timeZone: 'UTC' }), typeKey: () => 'types', notify: vi.fn(),
    write: (file, fields, seen) => writeTaskFields(vault.app as never, file, fields, seen, taskKind('types', vocabulary, 'UTC')),
  });
  const relations = new TaskRelations(vault.app as never, chips);
  const handlers = { onEdit: vi.fn(), onNew: vi.fn(), onOpen: vi.fn() };
  const panel = (path: string | null) => (
    <TaskPanel note={path === null ? null : { path, title: path.replace(/^.*\//, '').replace(/\.md$/, '') }} chips={chips} relations={relations} {...handlers} />);
  const show = (path: string | null) => render(panel(path));
  const section = (name: string) => within(screen.getByRole('heading', { name: new RegExp(`^${name}`) }).closest('section')!);
  const chipsIn = (scope: ReturnType<typeof within>): Array<string | null> =>
    scope.queryAllByRole('button').map((b: HTMLElement) => b.textContent).filter((t: string | null) => t !== 'New task' && t !== 'New subtask');
  return { vault, chips, relations, handlers, show, panel, section, chipsIn };
}

describe("the task panel: a note's tasks beside the note (#814)", () => {
  it('lists the tasks filed under a note: to do first (overdue on top), then later, then finished ones folded', () => {
    const { show, section, chipsIn } = setup();
    show('Projects/Project Alpha.md');
    const tasks = section('Tasks for this note');
    expect(screen.getByRole('heading', { name: /Tasks for this note/ }).textContent).toBe('Tasks for this note 3');
    expect(chipsIn(tasks)).toEqual(['Overdue thing', 'Plan the launch', 'Dropped thing']);
    expect(tasks.getByText('Done and dropped').closest('details')!.open).toBe(false);
    // A note that is no task has no task of its own on top, and blocks nothing.
    expect(screen.queryByRole('button', { name: 'Edit…' })).toBeNull();
    expect(screen.queryByRole('heading', { name: /Blocked by|Blocking/ })).toBeNull();
  });

  it("on a task: its own chip, what it waits on, what waits on it, and its subtasks", () => {
    const { show, section, chipsIn, handlers } = setup();
    show('Tasks/Plan the launch.md');
    expect(screen.getByRole('checkbox', { name: 'Mark Plan the launch done' })).toBeTruthy();
    // A blocker that is a task is a chip; one that is another kind of note is its link.
    const blockedBy = section('Blocked by');
    expect(chipsIn(blockedBy)).toEqual(['Book the room']);
    expect(blockedBy.getByText('Avery').tagName).toBe('A');
    expect(section('Blocking').getByText('None')).toBeTruthy();
    const subtasks = section('Subtasks');
    expect(screen.getByRole('heading', { name: /Subtasks/ }).textContent).toBe('Subtasks 3');
    expect(chipsIn(subtasks)).toEqual(['Book the room', 'Order the cake', 'Send invites']);
    expect(subtasks.getByText('Later').textContent).toBe('Later 1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit…' }));
    expect(handlers.onEdit).toHaveBeenCalledWith('Tasks/Plan the launch.md');
    fireEvent.click(subtasks.getByRole('button', { name: 'New subtask' }));
    expect(handlers.onNew).toHaveBeenCalledWith('Tasks/Plan the launch.md');
    fireEvent.click(blockedBy.getByRole('button', { name: 'Book the room' }));
    expect(handlers.onOpen).toHaveBeenCalledWith('Tasks/Book the room.md');
  });

  it('shows what a task blocks', () => {
    const { show, section, chipsIn } = setup();
    show('Tasks/Book the room.md');
    expect(chipsIn(section('Blocking'))).toEqual(['Plan the launch']);
    expect(section('Blocked by').getByText('None')).toBeTruthy();
    expect(section('Subtasks').getByText('None')).toBeTruthy();
  });

  it('a note other than a task shows what it blocks only when it blocks something', () => {
    const { show, section, chipsIn } = setup();
    show('People/Avery.md');
    expect(chipsIn(section('Blocking'))).toEqual(['Plan the launch']);
    expect(section('Tasks for this note').getByText('None')).toBeTruthy();
  });

  it('a tick in the panel writes the note, and the row moves to the finished group a moment later', async () => {
    const { vault, chips, show, section, chipsIn } = setup();
    show('Tasks/Plan the launch.md');
    fireEvent.click(section('Subtasks').getByRole('checkbox', { name: 'Mark Book the room done' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(frontmatterOf(vault.notes.get('Tasks/Book the room.md')!)).toMatchObject({ status: 'done', completedDate: '2026-12-13' });
    // Obsidian reads the file back; the lists follow after their pause.
    act(() => { chips.fileChanged('Tasks/Book the room.md'); });
    act(() => { vi.advanceTimersByTime(LISTS_SETTLE_MS + 10); });
    const subtasks = section('Subtasks');
    expect(subtasks.getByText('Done and dropped').textContent).toBe('Done and dropped 2');
    // Most recently completed first.
    expect(chipsIn(subtasks).slice(-2)).toEqual(['Book the room', 'Send invites']);
  });

  it('follows the note it is given', () => {
    const { show, panel, section, chipsIn, handlers } = setup();
    const { rerender } = show('Notes/Empty.md');
    expect(section('Tasks for this note').getByText('None')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    expect(handlers.onNew).toHaveBeenCalledWith('Notes/Empty.md');
    rerender(panel('Projects/Project Alpha.md'));
    expect(chipsIn(section('Tasks for this note'))).toEqual(['Overdue thing', 'Plan the launch', 'Dropped thing']);
    rerender(panel('Tasks/Book the room.md'));
    expect(screen.getByRole('heading', { name: /Subtasks/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /Tasks for this note/ })).toBeNull();
  });

  it('lists the thirty most recent finished tasks and says there are more', () => {
    const notes: Record<string, string> = { 'Projects/Project Alpha.md': '---\ntypes:\n  - project\n---\n' };
    for (let i = 1; i <= 40; i++) notes[`Tasks/Done ${String(i).padStart(2, '0')}.md`] = task(`status: done\ncompletedDate: 2026-11-${String((i % 28) + 1).padStart(2, '0')}\nproject:\n  - "[[Project Alpha]]"\n`);
    const { show, section } = setup(notes);
    show('Projects/Project Alpha.md');
    const tasks = section('Tasks for this note');
    expect(tasks.getAllByRole('checkbox', { hidden: true })).toHaveLength(CLOSED_SHOWN);
    expect(tasks.getByText(`The ${CLOSED_SHOWN} most recent of 40.`)).toBeTruthy();
  });

  it('says what is missing instead of listing nothing', () => {
    const none = setup();
    none.show(null);
    expect(screen.getByText('Open a note to see its tasks.')).toBeTruthy();
    cleanup();
    const unnamed = setup(NOTES(), { ...VAULT, taskProjectField: null, taskBlockedByField: null });
    unnamed.show('Projects/Project Alpha.md');
    expect(screen.getByText(/names no project field and no blocked-by field/)).toBeTruthy();
    cleanup();
    const noKind = setup(NOTES(), { ...VAULT, taskType: null });
    noKind.show('Projects/Project Alpha.md');
    expect(screen.getByText(/names no task kind/)).toBeTruthy();
  });

  it('shows only the lists whose field the vault map names', () => {
    const projectsOnly = setup(NOTES(), { ...VAULT, taskBlockedByField: null });
    projectsOnly.show('Tasks/Plan the launch.md');
    expect(screen.queryByRole('heading', { name: /Blocked by|Blocking/ })).toBeNull();
    expect(screen.getByRole('heading', { name: /Subtasks/ })).toBeTruthy();
    cleanup();
    const blockersOnly = setup(NOTES(), { ...VAULT, taskProjectField: null });
    blockersOnly.show('Tasks/Plan the launch.md');
    expect(screen.queryByRole('heading', { name: /Subtasks/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New subtask' })).toBeNull();
    expect(screen.getByRole('heading', { name: /Blocked by/ })).toBeTruthy();
  });
});

describe('TaskRelations: worked out again only after something changed', () => {
  it('reads the vault once per change, however often it is asked', () => {
    const { vault, chips, relations } = setup();
    const files = vi.spyOn(vault.app.vault, 'getMarkdownFiles');
    const first = relations.current();
    expect(relations.current()).toBe(first);
    expect(files).toHaveBeenCalledTimes(1);
    chips.changed();
    expect(relations.current()).not.toBe(first);
    expect(files).toHaveBeenCalledTimes(2);
  });
});
