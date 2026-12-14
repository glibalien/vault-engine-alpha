import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/react';
import { DayModal, dayChoices } from '../../src/tasks/day-menu.js';

afterEach(() => { document.body.replaceChildren(); });

describe('the days a task menu offers (#814)', () => {
  it('are today, tomorrow and a week from today, across a month and a year', () => {
    expect(dayChoices('2026-12-28')).toEqual([
      { title: 'Today', day: '2026-12-28' }, { title: 'Tomorrow', day: '2026-12-29' }, { title: 'In a week', day: '2027-01-04' },
    ]);
  });
});

describe('"Pick a day…"', () => {
  /** The box open in the page, as Obsidian shows it. */
  function opened(current: string | null) {
    const done = vi.fn<(day: string | null) => void>();
    const modal = new DayModal({} as never, 'Due day', current, done);
    modal.open();
    document.body.appendChild(modal.containerEl);
    const form = modal.contentEl.querySelector('form') as HTMLFormElement;
    const input = form.querySelector('input') as HTMLInputElement;
    return { modal, done, form, input };
  }

  it('starts from the day the task has, and answers the day entered', () => {
    const { modal, done, form, input } = opened('2026-12-14');
    expect(modal.titleEl.textContent).toBe('Due day');
    expect([input.type, input.value, input.getAttribute('aria-label')]).toEqual(['date', '2026-12-14', 'Due day']);
    fireEvent.change(input, { target: { value: '2026-12-31' } });
    fireEvent.submit(form);
    expect(done).toHaveBeenCalledWith('2026-12-31');
    expect(modal.contentEl.childElementCount).toBe(0);
  });

  it('answers nothing when it is closed without a day, and does not close on an empty one', () => {
    const empty = opened(null);
    fireEvent.submit(empty.form);
    expect(empty.done).not.toHaveBeenCalled();
    empty.modal.close();
    expect(empty.done).toHaveBeenCalledWith(null);
  });
});
