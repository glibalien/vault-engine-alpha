import { Modal, type App } from 'obsidian';
import { shiftDay } from '@vault/viz-ui';

/** The days a task menu offers for a due or scheduled day (#814), from today. */
export function dayChoices(today: string): Array<{ title: string; day: string }> {
  return [
    { title: 'Today', day: today },
    { title: 'Tomorrow', day: shiftDay(today, 1) },
    { title: 'In a week', day: shiftDay(today, 7) },
  ];
}

/** "Pick a day…": one date box. Resolves to the day picked (YYYY-MM-DD), or null when dismissed. */
export function pickDay(app: App, title: string, current: string | null): Promise<string | null> {
  return new Promise((resolve) => { new DayModal(app, title, current, resolve).open(); });
}

/** The box behind pickDay: a date and a button. `done` hears the day, or null when it is closed without one. */
export class DayModal extends Modal {
  private picked: string | null = null;

  constructor(app: App, private readonly heading: string, private readonly current: string | null, private readonly done: (day: string | null) => void) {
    super(app);
  }

  override onOpen(): void {
    this.titleEl.textContent = this.heading;
    const form = this.contentEl.appendChild(document.createElement('form'));
    form.className = 'vt-day-form';
    const input = form.appendChild(document.createElement('input'));
    input.type = 'date';
    input.className = 'vt-input';
    input.setAttribute('aria-label', this.heading);
    input.value = this.current ?? '';
    const save = form.appendChild(document.createElement('button'));
    save.type = 'submit';
    save.className = 'mod-cta';
    save.textContent = 'Set day';
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return;
      this.picked = input.value;
      this.close();
    });
    input.focus();
  }

  override onClose(): void {
    this.contentEl.replaceChildren();
    this.done(this.picked);
  }
}
