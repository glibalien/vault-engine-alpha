// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VaultMarkdown } from '@vault/chat-ui/markdown';
import { DEFAULT_VIEW_VOCABULARY } from '../src/view-vocabulary.js';
import { TaskChip, TaskChipLinks, TaskChipProvider, type TaskChipSource } from '../src/TaskChip.js';
import { RefValue } from '../src/RefValue.js';
import type { TaskFacts } from '../src/task-chip-state.js';

afterEach(() => cleanup());

function fakeSource(notes: Record<string, TaskFacts>) {
  let n = 0;
  const listeners = new Set<() => void>();
  const source = {
    version: () => n,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    vocabulary: () => DEFAULT_VIEW_VOCABULARY,
    timeZone: () => null,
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
