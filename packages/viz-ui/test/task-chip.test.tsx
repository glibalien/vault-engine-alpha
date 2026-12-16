// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VaultMarkdown } from '@vault/chat-ui/markdown';
import { DEFAULT_VIEW_VOCABULARY, type ViewVocabulary } from '../src/view-vocabulary.js';
import { TaskChip, TaskChipLinks, TaskChipProvider, type TaskChipSource } from '../src/TaskChip.js';
import { RefValue } from '../src/RefValue.js';
import type { TaskFacts } from '../src/task-chip-state.js';
import { noteTypesByName, type NoteType } from '../src/note-chip-state.js';

afterEach(() => cleanup());

function fakeSource(notes: Record<string, TaskFacts>, options: { vocabulary?: ViewVocabulary; details?: boolean; types?: NoteType[] } = {}) {
  let n = 0;
  const listeners = new Set<() => void>();
  const source = {
    version: () => n,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    vocabulary: () => options.vocabulary ?? DEFAULT_VIEW_VOCABULARY,
    timeZone: () => 'UTC',
    ...(options.details === undefined ? {} : { details: () => options.details === true }),
    ...(options.types === undefined ? {} : { types: () => noteTypesByName(options.types!) }),
    facts: (link: string) => notes[link] ?? null,
    setFields: vi.fn(async () => {}),
    openMenu: vi.fn(),
    /** A note changed: tell the chips. */
    change(link: string, facts: TaskFacts) { notes[link] = facts; n++; for (const l of listeners) l(); },
  };
  return source satisfies TaskChipSource & { change: unknown };
}

const TASK: TaskFacts = { types: ['task'], fields: { status: 'open', priority: 'high', due: '2020-01-02' } };

describe('TaskChip (#564)', () => {
  it('draws a task as a box, its title, a priority dot and its due day, overdue in red', () => {
    const source = fakeSource({ 'Call the buyer': TASK });
    render(<TaskChipProvider source={source}><TaskChip link="Call the buyer" label="Call the buyer" onOpen={() => {}} fallback={<a>plain</a>} /></TaskChipProvider>);
    const box = screen.getByRole('checkbox', { name: 'Mark Call the buyer done' });
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Call the buyer' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Priority high' }).className).toContain('vz-chip-priority-high');
    expect(document.querySelector('.vz-chip-due.overdue')?.textContent).toBe('Jan 2, 2020');
    expect(screen.queryByText('plain')).toBeNull();
  });

  it('is the plain link for anything but a task, and with no source', () => {
    const source = fakeSource({ Avery: { types: ['person'], fields: {} } });
    render(<TaskChipProvider source={source}><TaskChip link="Avery" label="Avery" onOpen={() => {}} fallback={<a>plain Avery</a>} /></TaskChipProvider>);
    expect(screen.getByText('plain Avery')).toBeTruthy();
    cleanup();
    render(<TaskChip link="Call the buyer" label="Call the buyer" onOpen={() => {}} fallback={<a>no source</a>} />);
    expect(screen.getByText('no source')).toBeTruthy();
  });

  it('ticks through the source, opens on the title, and opens the host menu on right-click', () => {
    const source = fakeSource({ 'Call the buyer': TASK });
    const onOpen = vi.fn();
    render(<TaskChipProvider source={source}><TaskChip link="Call the buyer" label="Call the buyer" onOpen={onOpen} fallback={null} /></TaskChipProvider>);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(source.setFields).toHaveBeenCalledWith('Call the buyer', undefined, { status: 'done' }, TASK);
    fireEvent.click(screen.getByRole('button', { name: 'Call the buyer' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(document.querySelector('.vz-chip')!, { clientX: 40, clientY: 60 });
    expect(source.openMenu).toHaveBeenCalledWith({ x: 40, y: 60 }, 'Call the buyer', undefined, TASK);
  });

  it('follows the source: a tick elsewhere shows at once', () => {
    const source = fakeSource({ 'Call the buyer': TASK });
    render(<TaskChipProvider source={source}><TaskChip link="Call the buyer" label="Call the buyer" onOpen={() => {}} fallback={null} /></TaskChipProvider>);
    act(() => source.change('Call the buyer', { types: ['task'], fields: { status: 'done' } }));
    expect((screen.getByRole('checkbox', { name: 'Mark Call the buyer not done' }) as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector('.vz-chip.done')).not.toBeNull();
  });

  it("draws a view cell's link to a task as a chip, and other links as before", () => {
    const source = fakeSource({ 'Call the buyer': TASK });
    const onOpenPreview = vi.fn();
    render(<TaskChipProvider source={source}><RefValue raw={['Call the buyer', 'Avery']} isRef onOpenPreview={onOpenPreview} /></TaskChipProvider>);
    expect(screen.getByRole('checkbox')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Avery' }));
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'Avery' });
    expect(document.querySelectorAll('.vz-chip')).toHaveLength(1);
  });

  it("draws the vault renderer's links to tasks as chips under TaskChipLinks, with the alias as the title", () => {
    const source = fakeSource({ 'Call the buyer': TASK });
    const onOpenPreview = vi.fn();
    render(<TaskChipProvider source={source}><TaskChipLinks>
      <VaultMarkdown text="Next: [[Call the buyer|the call]] and [[Avery]]." onOpenPreview={onOpenPreview} />
    </TaskChipLinks></TaskChipProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'the call' }));
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'Call the buyer' });
    expect(document.querySelectorAll('.vz-chip')).toHaveLength(1);
    expect(document.querySelector('button.wl-ref')?.textContent).toBe('Avery');
  });
});

describe('TaskChip: fuller chips and the completed day (#814)', () => {
  const NAMED: ViewVocabulary = { ...DEFAULT_VIEW_VOCABULARY, taskBlockedByField: 'blockedBy', taskCompletedField: 'completedDate' };
  const NOTES = (): Record<string, TaskFacts> => ({
    'Call the buyer': { types: ['task'], fields: { status: 'open', priority: 'high', due: '2026-12-13', scheduled: '2026-12-12', blockedBy: ['[[Send the deck]]', '[[Tasks/Book the room]]', '[[Avery]]'] } },
    'Send the deck': { types: ['task'], fields: { status: 'open' } },
    'Tasks/Book the room': { types: ['task'], fields: { status: 'done' } },
    Avery: { types: ['person'], fields: {} },
  });
  const chip = (source: TaskChipSource) =>
    render(<TaskChipProvider source={source}><TaskChip link="Call the buyer" label="Call the buyer" onOpen={() => {}} fallback={null} /></TaskChipProvider>);

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-12T12:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('is drawn exactly as before when the host asks for no details, whatever the vault names', () => {
    chip(fakeSource(NOTES()));
    const plain = document.querySelector('.vz-chip')!.outerHTML;
    cleanup();
    chip(fakeSource(NOTES(), { vocabulary: NAMED, details: false }));
    expect(document.querySelector('.vz-chip')!.outerHTML).toBe(plain);
    expect(plain).not.toContain('vz-chip-scheduled');
    expect(plain).not.toContain('vz-chip-blocked');
    expect(document.querySelector('.vz-chip-due')!.textContent).toBe('Dec 13');
  });

  it('with details shows the scheduled day, day words, and a mark naming what still blocks the task', () => {
    const source = fakeSource(NOTES(), { vocabulary: NAMED, details: true });
    chip(source);
    expect(document.querySelector('.vz-chip-scheduled')!.textContent).toBe('Today');
    expect(document.querySelector('.vz-chip-scheduled')!.getAttribute('title')).toBe('Scheduled 2026-12-12');
    expect(document.querySelector('.vz-chip-due')!.textContent).toBe('due tomorrow');
    const mark = document.querySelector('.vz-chip-blocked')!;
    expect(mark.textContent).toBe('blocked');
    // Only the task still to do: not the done one, not the person.
    expect(mark.getAttribute('title')).toBe('Blocked by: Send the deck');
    // The mark goes when the blocker is done.
    act(() => source.change('Send the deck', { types: ['task'], fields: { status: 'done' } }));
    expect(document.querySelector('.vz-chip-blocked')).toBeNull();
  });

  it("looks a task's blockers up from the task's own note, wherever its chip is drawn", () => {
    // Two notes named "Send the deck": the one beside the task is done, the one beside the chip is not.
    const byPath: Record<string, Record<string, TaskFacts>> = {
      'Notes/Today.md': { 'Send the deck': { types: ['task'], fields: { status: 'open' } } },
      'Tasks/Call the buyer.md': { 'Send the deck': { types: ['task'], fields: { status: 'done' } } },
    };
    const task: TaskFacts = { types: ['task'], fields: { status: 'open', blockedBy: ['[[Send the deck]]'] } };
    const base = fakeSource({}, { vocabulary: NAMED, details: true });
    const facts = vi.fn((link: string, sourcePath?: string) => link === 'Call the buyer' ? task : byPath[sourcePath ?? '']?.[link] ?? null);
    const draw = (source: TaskChipSource) => render(<TaskChipProvider source={source}>
      <TaskChip link="Call the buyer" sourcePath="Notes/Today.md" label="Call the buyer" onOpen={() => {}} fallback={null} />
    </TaskChipProvider>);
    draw({ ...base, facts, pathOf: (link: string) => link === 'Call the buyer' ? 'Tasks/Call the buyer.md' : undefined });
    expect(document.querySelector('.vz-chip-blocked')).toBeNull();
    expect(facts).toHaveBeenCalledWith('Send the deck', 'Tasks/Call the buyer.md');
    // A host that can't say where the task is looks from the chip's note, as a link there would.
    cleanup();
    draw({ ...base, facts });
    expect(document.querySelector('.vz-chip-blocked')).not.toBeNull();
  });

  it('with details but no blocked-by field named, shows no mark; a done task shows neither mark nor scheduled day', () => {
    chip(fakeSource(NOTES(), { details: true }));
    expect(document.querySelector('.vz-chip-blocked')).toBeNull();
    expect(document.querySelector('.vz-chip-scheduled')).not.toBeNull();
    cleanup();
    const notes = NOTES();
    notes['Call the buyer'] = { types: ['task'], fields: { ...notes['Call the buyer']!.fields, status: 'done' } };
    chip(fakeSource(notes, { vocabulary: NAMED, details: true }));
    expect(document.querySelector('.vz-chip-blocked')).toBeNull();
    expect(document.querySelector('.vz-chip-scheduled')).toBeNull();
    expect(document.querySelector('.vz-chip-due')!.textContent).toBe('due tomorrow');
  });

  it('a tick hands the host the status alone, whatever the vault names: the completed day is the writer\'s to add (#841)', () => {
    const notes = NOTES();
    const source = fakeSource(notes, { vocabulary: NAMED });
    chip(source);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(source.setFields).toHaveBeenLastCalledWith('Call the buyer', undefined, { status: 'done' }, notes['Call the buyer']);
    const done: TaskFacts = { types: ['task'], fields: { status: 'done', completedDate: '2026-12-01' } };
    act(() => source.change('Call the buyer', done));
    fireEvent.click(screen.getByRole('checkbox'));
    expect(source.setFields).toHaveBeenLastCalledWith('Call the buyer', undefined, { status: 'open' }, done);
  });
});

describe('TaskChip: chips for every type (#869)', () => {
  const TYPES: NoteType[] = [{ name: 'person', label: 'Person', icon: '👤' }, { name: 'project', label: 'Project', icon: '🎯' }, { name: 'task', label: 'Task', icon: '✅' }];
  const NOTES = (): Record<string, TaskFacts> => ({
    'Call the buyer': TASK,
    Avery: { types: ['person'], fields: {} },
    'Project Alpha': { types: ['project'], fields: { status: 'in-progress' } },
    Scratch: { types: ['jotting'], fields: {} },
  });
  const chip = (source: TaskChipSource, link: string) => render(<TaskChipProvider source={source}>
    <TaskChip link={link} label={link} onOpen={() => {}} fallback={<a href="#x">{link}</a>} />
  </TaskChipProvider>);

  it("puts the plain link in a chip with its type's icon, and a project's status", () => {
    const source = fakeSource(NOTES(), { types: TYPES });
    chip(source, 'Project Alpha');
    const drawn = document.querySelector('.vz-note-chip')!;
    expect(drawn.getAttribute('data-icon')).toBe('🎯');
    expect(drawn.getAttribute('data-detail')).toBe('in-progress');
    expect(drawn.getAttribute('title')).toBe('Project Alpha: Project, in-progress');
    expect(drawn.innerHTML).toBe('<a href="#x">Project Alpha</a>');
    // It has no box, and follows the note.
    expect(screen.queryByRole('checkbox')).toBeNull();
    act(() => source.change('Project Alpha', { types: ['project'], fields: { status: 'done' } }));
    expect(document.querySelector('.vz-note-chip')!.getAttribute('data-detail')).toBe('done');
  });

  it('opens on a click on the icon, as on the link inside it, once', () => {
    const onOpen = vi.fn();
    render(<TaskChipProvider source={fakeSource(NOTES(), { types: TYPES })}>
      <TaskChip link="Avery" label="Avery" onOpen={onOpen} fallback={<button onClick={onOpen}>Avery</button>} />
    </TaskChipProvider>);
    fireEvent.click(document.querySelector('.vz-note-chip')!);
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Avery' }));
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("opens the host's menu on right-click", () => {
    const notes = NOTES();
    const source = fakeSource(notes, { types: TYPES });
    chip(source, 'Avery');
    fireEvent.contextMenu(document.querySelector('.vz-note-chip')!, { clientX: 4, clientY: 8 });
    expect(source.openMenu).toHaveBeenCalledWith({ x: 4, y: 8 }, 'Avery', undefined, notes['Avery']);
  });

  it("leaves a task its own chip, and a note of no defined type its plain link", () => {
    const source = fakeSource(NOTES(), { types: TYPES });
    chip(source, 'Call the buyer');
    expect(screen.getByRole('checkbox')).toBeTruthy();
    expect(document.querySelector('.vz-note-chip')).toBeNull();
    cleanup();
    chip(source, 'Scratch');
    expect(document.querySelector('.vz-note-chip, .vz-chip')).toBeNull();
    expect(screen.getByText('Scratch').tagName).toBe('A');
  });

  it('draws a view cell and a chat reply the same way', () => {
    const source = fakeSource(NOTES(), { types: TYPES });
    const onOpenPreview = vi.fn();
    render(<TaskChipProvider source={source}>
      <RefValue raw={['Avery', 'Scratch']} isRef onOpenPreview={onOpenPreview} />
      <TaskChipLinks><VaultMarkdown text="Ask [[Avery|Av]]." onOpenPreview={onOpenPreview} /></TaskChipLinks>
    </TaskChipProvider>);
    const drawn = [...document.querySelectorAll('.vz-note-chip')];
    expect(drawn.map(el => el.textContent)).toEqual(['Avery', 'Av']);
    fireEvent.click(screen.getByRole('button', { name: 'Av' }));
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'Avery' });
  });
});
