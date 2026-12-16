import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ViewVocabulary } from '@vault/viz-ui';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';
import { NoteRelations } from '../../src/related/relations.js';
import { LISTS_SETTLE_MS, MORE_SHOWN, NOTES_SHOWN, RelatedPanel, TASKS_SHOWN } from '../../src/related/RelatedPanel.js';
import { writeTaskFields, taskKind } from '../../src/tasks/task-writer.js';
import { fakeVault, frontmatterOf } from '../tasks/fake-vault.js';
import { TYPES, VAULT } from '../tasks/fixtures.js';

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

function setup(notes: Record<string, string> = NOTES(), vocabulary: ViewVocabulary = VAULT, more: { tools?: boolean; types?: typeof TYPES } = {}) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-13T09:00:00Z'));
  const vault = fakeVault(notes);
  const types = new Map((more.types ?? TYPES).map(type => [type.name, type]));
  const chips = new ObsidianTaskChips(vault.app as never, {
    vault: () => ({ vocabulary, timeZone: 'UTC' }), typeKey: () => 'types', notify: vi.fn(), types: () => types,
    write: (file, fields, seen) => writeTaskFields(vault.app as never, file, fields, seen, taskKind('types', vocabulary, 'UTC')),
  });
  const relations = new NoteRelations(vault.app as never, chips, () => types);
  const handlers = { onEdit: vi.fn(), onNew: vi.fn(), onOpen: vi.fn() };
  const panel = (path: string | null) => (
    <RelatedPanel tools={more.tools ?? true} note={path === null ? null : { path, title: path.replace(/^.*\//, '').replace(/\.md$/, '') }} chips={chips} relations={relations} {...handlers} />);
  const show = (path: string | null) => render(panel(path));
  const section = (name: string) => within(screen.getByRole('heading', { name: new RegExp(`^${name}`) }).closest('section')!);
  const chipsIn = (scope: ReturnType<typeof within>): Array<string | null> =>
    scope.queryAllByRole('button').map((b: HTMLElement) => b.textContent).filter((t: string | null) => t !== 'New task' && t !== 'New subtask');
  return { vault, chips, relations, handlers, show, panel, section, chipsIn };
}

describe("the related-notes panel: a note's tasks beside the note (#814)", () => {
  it('lists the tasks filed under a note: to do first (overdue on top), then later, then finished ones folded', () => {
    const { show, section, chipsIn } = setup();
    show('Projects/Project Alpha.md');
    const tasks = section('Tasks');
    expect(screen.getByRole('heading', { name: /^Tasks/ }).textContent).toBe('Tasks 3');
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
    expect(section('Tasks').getByText('None')).toBeTruthy();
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

  it('starts with its own name, above the lists: a sidebar tab shows only an icon', () => {
    const { show, panel } = setup();
    const first = () => screen.getAllByRole('heading')[0]!;
    const { rerender, container } = show('Projects/Project Alpha.md');
    for (const path of ['Projects/Project Alpha.md', 'Tasks/Plan the launch.md', 'Notes/Empty.md', null]) {
      rerender(panel(path));
      expect(first().textContent).toBe('Related notes');
      expect(container.querySelector('.vt-panel')!.firstElementChild).toBe(first());
    }
  });

  it('follows the note it is given', () => {
    const { show, panel, section, chipsIn, handlers } = setup();
    const { rerender } = show('Notes/Empty.md');
    expect(section('Tasks').getByText('None')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    expect(handlers.onNew).toHaveBeenCalledWith('Notes/Empty.md');
    rerender(panel('Projects/Project Alpha.md'));
    expect(chipsIn(section('Tasks'))).toEqual(['Overdue thing', 'Plan the launch', 'Dropped thing']);
    rerender(panel('Tasks/Book the room.md'));
    expect(screen.getByRole('heading', { name: /Subtasks/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /^Tasks/ })).toBeNull();
  });

  it('lists the thirty most recent finished tasks, and the rest when asked', () => {
    const notes: Record<string, string> = { 'Projects/Project Alpha.md': '---\ntypes:\n  - project\n---\n' };
    for (let i = 1; i <= 40; i++) notes[`Tasks/Done ${String(i).padStart(2, '0')}.md`] = task(`status: done\ncompletedDate: 2026-11-${String((i % 28) + 1).padStart(2, '0')}\nproject:\n  - "[[Project Alpha]]"\n`);
    const { show, section } = setup(notes);
    show('Projects/Project Alpha.md');
    const tasks = section('Tasks');
    expect(tasks.getAllByRole('checkbox', { hidden: true })).toHaveLength(TASKS_SHOWN);
    fireEvent.click(tasks.getByText('Show 10 more'));
    expect(tasks.getAllByRole('checkbox', { hidden: true })).toHaveLength(40);
    expect(tasks.queryByText(/^Show/)).toBeNull();
  });

  it('asks for a note when there is none, and needs no name in the vault map to list something', () => {
    const none = setup();
    none.show(null);
    expect(screen.getByText('Open a note to see its related notes.')).toBeTruthy();
    cleanup();
    // With neither field named, the tasks that link to the note are still its tasks; none can be filed under it.
    const unnamed = setup(NOTES(), { ...VAULT, taskProjectField: null, taskBlockedByField: null });
    unnamed.show('Projects/Project Alpha.md');
    expect(unnamed.chipsIn(unnamed.section('Tasks'))).toEqual(['Overdue thing', 'Plan the launch', 'Dropped thing']);
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    cleanup();
    // With no task kind they are notes like any other: here, of no type the vault defines.
    const noKind = setup(NOTES(), { ...VAULT, taskType: null });
    noKind.show('Projects/Project Alpha.md');
    expect(screen.getAllByRole('heading', { level: 4 }).map(h => h.textContent)).toEqual(['Other 3']);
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

const typed = (type: string, rest = '', fields = '') => `---\ntypes:\n  - ${type}\n${fields}---\n${rest}`;
const LINKED = (): Record<string, string> => ({
  'Projects/Project Alpha.md': typed('project', 'With [[Avery]] and [[Loose jotting]]. See [[Read the brief]].'),
  'People/Avery.md': typed('person'),
  'People/Blake.md': typed('person', 'Runs [[Project Alpha]].'),
  'Meetings/Standup.md': typed('meeting', '', 'date: "[[2026-12-10]]"\nproject:\n  - "[[Project Alpha]]"\n'),
  'Meetings/Kickoff.md': typed('meeting', 'On [[Project Alpha|the launch]], with [[Harper]].', 'date: 2026-12-12\n'),
  'Meetings/Undated.md': typed('meeting', '[[Project Alpha]]'),
  'People/Harper.md': typed('person'),
  'Notes/Loose jotting.md': 'No type, and links back to [[Project Alpha]].',
  'Tasks/Plan the launch.md': task('status: open\nproject:\n  - "[[Project Alpha]]"\ndue: 2026-12-20\n'),
  'Tasks/Read the brief.md': task('status: open\ndue: 2026-12-01\n'),
  'Tasks/Mention only.md': task('status: done\n') + 'About [[Project Alpha]].',
});

describe('the related-notes panel: every note linked to or from the note (#870)', () => {
  const headings = () => screen.getAllByRole('heading', { level: 4 }).map(h => h.textContent);
  const names = (scope: ReturnType<typeof within>) => [...scope.queryAllByRole('listitem', { hidden: true })].map(li => li.textContent);

  it('is grouped by type: tasks first, then the types by name, then the notes of no type', () => {
    const { show, section } = setup(LINKED());
    show('Projects/Project Alpha.md');
    expect(headings()).toEqual(['Tasks 3', '📅 Meeting 3', '👤 Person 2', 'Other 1']);
    // The task filed under the note comes first, though one that is only mentioned is overdue.
    expect(names(section('Tasks')).map(text => text!.replace(/Dec.*/, ''))).toEqual(['Plan the launch', 'Read the brief', 'Mention only']);
    expect(names(section('.*Meeting'))).toEqual(['Kickoff', 'Standup', 'Undated']);
    // Linked from the note, or to it: one list. A note linked to one of those is not related.
    expect(names(section('.*Person'))).toEqual(['Avery', 'Blake']);
    expect(screen.queryByText('Harper')).toBeNull();
    // Linked both ways and listed once; with no type it is the plain link.
    const loose = section('Other').getByText('Loose jotting');
    expect(loose.closest('.vz-note-chip')).toBeNull();
    expect(section('.*Meeting').getByText('Kickoff').closest('.vz-note-chip')!.getAttribute('data-detail')).toBe('Dec 12');
  });

  it('opens the note a row names', () => {
    const { show, handlers } = setup(LINKED());
    show('Projects/Project Alpha.md');
    fireEvent.click(screen.getByText('Avery'));
    expect(handlers.onOpen).toHaveBeenCalledWith('People/Avery.md');
  });

  it('on a task, repeats nothing that is in its own lists above', () => {
    const { show, section } = setup({
      ...NOTES(),
      'Tasks/Plan the launch.md': task('status: open\nproject:\n  - "[[Project Alpha]]"\nblockedBy:\n  - "[[Book the room]]"\n  - "[[Avery]]"\n') + 'Ask [[Avery]] and [[Overdue thing]].',
    });
    show('Tasks/Plan the launch.md');
    expect(headings()).toEqual(['Blocked by 2', 'Blocking 0', 'Subtasks 3', 'Other tasks 1', '🎯 Project 1']);
    expect(names(section('Other tasks'))[0]).toContain('Overdue thing');
  });

  it('shows a few of a long list, and more when asked, and starts short again on another note', () => {
    const notes = LINKED();
    for (let i = 0; i < 1_200; i++) notes[`Archive/Meeting ${String(i).padStart(4, '0')}.md`] = typed('meeting', '[[Avery]]');
    const { show, panel, section } = setup(notes);
    const { rerender } = show('People/Avery.md');
    expect(headings()).toEqual(['Tasks 0', '📅 Meeting 1,200', '🎯 Project 1']);
    expect(names(section('.*Meeting'))).toHaveLength(NOTES_SHOWN);
    fireEvent.click(screen.getByRole('button', { name: `Show ${MORE_SHOWN} more of 1,190` }));
    expect(names(section('.*Meeting'))).toHaveLength(NOTES_SHOWN + MORE_SHOWN);
    rerender(panel('Projects/Project Alpha.md'));
    rerender(panel('People/Avery.md'));
    expect(names(section('.*Meeting'))).toHaveLength(NOTES_SHOWN);
  });

  it('has no buttons for tasks with Task tools off, and no empty list of them', () => {
    const { show, panel } = setup(LINKED(), VAULT, { tools: false });
    const { rerender } = show('Projects/Project Alpha.md');
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    rerender(panel('Tasks/Plan the launch.md'));
    expect(screen.queryByRole('button', { name: /Edit|New subtask/ })).toBeNull();
    rerender(panel('People/Harper.md'));
    expect(headings()).toEqual(['📅 Meeting 1']);
  });

  it('says so when nothing is related', () => {
    const { show } = setup({ 'Notes/Alone.md': 'Nothing here.' }, VAULT, { tools: false });
    show('Notes/Alone.md');
    expect(screen.getByText('No related notes.')).toBeTruthy();
  });

  it('lists the notes by link alone until the types are known', () => {
    const { show } = setup(LINKED(), VAULT, { types: [] });
    show('Projects/Project Alpha.md');
    expect(headings()).toEqual(['Tasks 3', 'Other 6']);
  });
});

describe('NoteRelations: worked out again only after something changed', () => {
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
