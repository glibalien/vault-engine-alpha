import { Menu } from 'obsidian';
import { calendarZone, parseDayKey, todayKey, type ViewVocabulary } from '@vault/viz-ui';
import type { EditableField } from '../engine/note-types.js';
import { dayChoices } from '../tasks/day-menu.js';
import { canAdd, dayLink, formControls, formValue, linkedDay, noteFormModel, type FormControl } from '../tasks/form-model.js';

/**
 * A menu's quick changes to a note's fields (#869), worked out from the fields its type defines, so
 * each type has its own: a value of a list of choices, choices ticked on and off, a yes/no switched,
 * a day. Every other field (people, a company, a text, tags) takes more than a click, and is in the
 * "Edit fields" dialog.
 *
 * In a menu of our own the status shows its values at once. Every other field, and in Obsidian's
 * already long menus the status too, opens a second menu where the first was: Obsidian's public menu
 * has no submenus.
 */

/** Where a menu is shown: a point, and the window it is in when that is not the active one. */
export interface MenuPoint { x: number; y: number; doc?: Document }

export interface FieldMenu {
  /** The note's fields, as its types define them (editableFields). */
  fields: readonly EditableField[];
  /** What the note holds, as it is shown. */
  values: Readonly<Record<string, unknown>>;
  vocabulary: ViewVocabulary;
  /** The zone days are taken in; null: the viewer's. */
  timeZone: string | null;
  at: MenuPoint;
  /** Change one field; null removes it. */
  set(field: string, value: unknown): void;
  /** Open the dialog for all of the fields. */
  edit(): void;
  pickDay?(title: string, current: string | null): Promise<string | null>;
}

const show = (menu: Menu, at: MenuPoint): void => { menu.showAtPosition({ x: at.x, y: at.y }, at.doc); };
const texts = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];

/** A time written with its zone names another day for some readers: the dialog shows it as it is, and
 *  the note is the place to change it. */
const ZONED = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i;

/** The fields a click or two can change, in the form's order. */
export function quickControls(menu: Pick<FieldMenu, 'fields' | 'values' | 'vocabulary'>): FormControl[] {
  return formControls(noteFormModel(menu.fields, menu.vocabulary)).filter((control) => {
    switch (control.kind) {
      case 'choice': case 'choices': return control.options.length > 0;
      case 'yesno': return true;
      case 'day': return !ZONED.test(String(menu.values[control.field] ?? '').trim());
      default: return false;
    }
  });
}

/** Add a note's field items to a menu. `section` is given for a menu that is not ours, and is the
 *  part of it they go in; without it they are set apart with lines. */
export function addFieldItems(menu: Menu, of: FieldMenu, section?: string): void {
  if (of.fields.length === 0) return;
  const add = (build: Parameters<Menu['addItem']>[0]) => menu.addItem((item) => { if (section !== undefined) item.setSection(section); build(item); });
  add(item => item.setTitle('Edit fields…').setIcon('sliders-horizontal').onClick(() => of.edit()));
  if (section === undefined) menu.addSeparator();
  const statuses = [of.vocabulary.projectStatusField, of.vocabulary.taskStatusField];
  for (const control of quickControls(of)) {
    if (control.kind === 'choice' && section === undefined && statuses.includes(control.field)) {
      add(item => item.setTitle(control.label).setIsLabel(true));
      addChoices(add, control, of);
      menu.addSeparator();
    } else if (control.kind === 'yesno') {
      const on = formValue(control, of.values[control.field]) === 'yes';
      add(item => item.setTitle(control.label).setChecked(on).onClick(() => of.set(control.field, !on)));
    } else {
      add(item => item.setTitle(`${control.label}…`)
        .setIcon(control.kind === 'day' ? 'calendar' : control.kind === 'choices' ? 'list-checks' : 'list')
        .onClick(() => openFieldMenu(control, of)));
    }
  }
  if (section === undefined) menu.addSeparator();
}

/** The values one field takes, and one the note holds that its type doesn't list (any more). */
function addChoices(add: (build: Parameters<Menu['addItem']>[0]) => void, control: FormControl & { kind: 'choice' }, of: FieldMenu): void {
  const current = String(formValue(control, of.values[control.field]));
  for (const value of current === '' || control.options.includes(current) ? control.options : [...control.options, current]) {
    add(item => item.setTitle(value).setChecked(value === current).onClick(() => { if (value !== current) of.set(control.field, value); }));
  }
}

/** The second menu, for one field. */
function openFieldMenu(control: FormControl, of: FieldMenu): void {
  if (control.kind === 'day') {
    const raw = of.values[control.field];
    const current = control.linked ? linkedDay(raw) : parseDayKey(raw, calendarZone(of.timeZone));
    openDayMenu({
      at: of.at, title: control.label, current, timeZone: of.timeZone, pickDay: of.pickDay, clear: !control.required && raw !== undefined && raw !== null && raw !== '',
      set: day => of.set(control.field, day === null ? null : control.linked ? dayLink(day) : withTimeOf(raw, day)),
    });
    return;
  }
  const menu = new Menu();
  const add = (build: Parameters<Menu['addItem']>[0]) => menu.addItem(build);
  add(item => item.setTitle(control.label).setIsLabel(true));
  if (control.kind === 'choice') {
    addChoices(add, control, of);
    if (!control.required && formValue(control, of.values[control.field]) !== '') {
      menu.addSeparator();
      add(item => item.setTitle('Clear').setIcon('x').onClick(() => of.set(control.field, null)));
    }
  }
  if (control.kind === 'choices') {
    const picked = texts(formValue(control, of.values[control.field]));
    for (const value of [...control.options, ...picked.filter(item => !control.options.includes(item))]) {
      const on = picked.includes(value);
      const next = on ? picked.filter(item => item !== value) : [...picked, value];
      // Engine refuses a note without any when its type requires one, and choices that can't stand together.
      const off = on ? control.required && next.length === 0 : !canAdd(control, picked, value);
      add(item => item.setTitle(value).setChecked(on).setDisabled(off)
        .onClick(() => { if (!off) of.set(control.field, next.length === 0 ? null : next); }));
    }
  }
  show(menu, of.at);
}

/** A day put in the place of the one a value holds: a time of day written after it stays. */
function withTimeOf(raw: unknown, day: string): string {
  const time = typeof raw === 'string' ? /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)$/.exec(raw.trim())?.[1] : undefined;
  return `${day}${time ?? ''}`;
}

/** The days to set a field to: today, tomorrow, in a week, any day, and none when it can be cleared. */
export function openDayMenu(of: {
  at: MenuPoint; title: string; current: string | null; timeZone: string | null; clear: boolean;
  set(day: string | null): void; pickDay?: FieldMenu['pickDay'] | undefined;
}): void {
  const set = (day: string) => { if (day !== of.current) of.set(day); };
  const menu = new Menu();
  menu.addItem(item => item.setTitle(of.title).setIsLabel(true));
  for (const choice of dayChoices(todayKey(of.timeZone))) {
    menu.addItem(item => item.setTitle(choice.title).setChecked(choice.day === of.current).onClick(() => set(choice.day)));
  }
  const pickDay = of.pickDay;
  if (pickDay) {
    menu.addItem(item => item.setTitle('Pick a day…').onClick(() => {
      void pickDay(of.title, of.current).then((day) => { if (day !== null) set(day); });
    }));
  }
  if (of.clear) {
    menu.addSeparator();
    menu.addItem(item => item.setTitle('Clear').setIcon('x').onClick(() => of.set(null)));
  }
  show(menu, of.at);
}
