import { calendarZone, parseDayKey } from './calendar-grid.js';
import { dayLabel, linkName, type TaskFacts } from './task-chip-state.js';
import { fieldText } from './viz-state.js';
import type { ViewVocabulary } from './view-vocabulary.js';

/**
 * What a link to a note that is no task shows as a chip (#869): the icon of the note's type before
 * the link, and after it a project's status or a meeting's day. The link itself stays the link it
 * was, so it opens, wraps and is hovered as before: a chip for a person sits in the middle of a
 * sentence, and has to read as part of it.
 *
 * Which types there are, with their icons and names, is the vault's to say (its schemas); which of
 * them are projects and meetings, and the fields that hold a status and a day, the vault map's. A
 * note with no type, or only types with no schema, gets no chip.
 */

/** A type the vault defines (it has a schema), as a chip names it. */
export interface NoteType {
  readonly name: string;
  /** The schema's display name, else the type's own. */
  readonly label: string;
  /** The schema's icon as it is written there; null when it has none. */
  readonly icon: string | null;
}

/** The types the vault defines, by name. */
export type NoteTypes = ReadonlyMap<string, NoteType>;

/** The types as chips look them up, each as it was given: a host may know more of a type than a
 *  chip draws. */
export function noteTypesByName<T extends NoteType>(types: Iterable<T>): ReadonlyMap<string, T> {
  return new Map([...types].map(type => [type.name, type]));
}

/** The glyph for a type whose schema has no icon, or one that is no glyph. */
export const PLAIN_TYPE_ICON = '◇';

/**
 * A schema's icon as a chip can draw it. A schema holds any text ("an icon identifier"): an emoji
 * or another symbol is drawn as it is, and a name such as `lucide-user`, which would need that icon
 * set, is drawn as the plain glyph.
 */
export function typeGlyph(icon: string | null): string {
  const text = icon?.trim() ?? '';
  return text === '' || /[A-Za-z]/.test(text) || text.length > 16 ? PLAIN_TYPE_ICON : text;
}

export interface NoteChipState {
  /** The type's glyph. */
  readonly icon: string;
  /** The type's name as a person reads it. */
  readonly type: string;
  /** A project's status, a meeting's day as the chip shows it; null when the note has neither. */
  readonly detail: string | null;
}

/** When a chip is drawn, for a meeting's day: today, the zone days are taken in (null: the
 *  viewer's), and whether Today, Tomorrow and Yesterday are written as words. */
export interface ChipDays {
  readonly today: string;
  readonly timeZone: string | null;
  readonly words: boolean;
}

const LINK = /^\s*\[\[([^\]|]+)(?:\|[^\]]*)?\]\]\s*$/;
const ISO_START = /^\d{4}-\d{2}-\d{2}/;

/** The day a date field holds: a date, or a link to the daily note named by one (`[[2026-12-14]]`),
 *  which is how many vaults date a note. The first, when it holds several. */
export function fieldDay(raw: unknown, zone: string): string | null {
  let first: unknown = raw;
  // A list, or an unquoted link as YAML reads it: a one-item list holding a one-item list of text.
  let nested = 0;
  while (Array.isArray(first)) { first = first[0]; nested++; }
  if (typeof first === 'string') {
    const link = LINK.exec(first)?.[1] ?? (nested > 1 ? first : null);
    // Only a name that starts with the day: "Kickoff 3" is no date, though a runtime may read one.
    if (link !== null) { const name = linkName(link.trim()); return ISO_START.test(name) ? parseDayKey(name.slice(0, 10), zone) : null; }
  }
  return parseDayKey(first, zone);
}

/**
 * The chip for a note that is no task, by the first of its types the vault defines; null when none
 * is. Whether the note is a task is the caller's to ask first: a task has its own chip.
 */
export function noteChipState(facts: TaskFacts, v: ViewVocabulary, types: NoteTypes, days: ChipDays): NoteChipState | null {
  const type = facts.types.map(name => types.get(name)).find(found => found !== undefined);
  if (type === undefined) return null;
  const is = (kind: string | null): boolean => kind !== null && facts.types.includes(kind);
  const status = is(v.projectType) && v.projectStatusField !== null ? fieldText(facts.fields[v.projectStatusField]).trim() : '';
  const day = is(v.meetingType) && v.dateField !== null ? fieldDay(facts.fields[v.dateField], calendarZone(days.timeZone)) : null;
  const detail = [status, day === null ? '' : dayLabel(day, days.today, days.words)].filter(text => text !== '').join(' · ');
  return { icon: typeGlyph(type.icon), type: type.label, detail: detail === '' ? null : detail };
}

/** The class of a link, or an element around one, that is a chip for a note that is no task. */
export const NOTE_CHIP_CLASS = 'vz-note-chip';

/**
 * The attributes that make a link, or an element around it, its chip. The stylesheet draws the icon
 * and the detail from them, so every host draws one chip, whether it makes the element with React,
 * in a rendered note or in an editor, and text copied from a note holds neither.
 */
export function noteChipAttributes(link: string, chip: NoteChipState): Record<string, string> {
  return {
    class: NOTE_CHIP_CLASS,
    'data-icon': chip.icon,
    ...(chip.detail === null ? {} : { 'data-detail': chip.detail }),
    title: `${linkName(link)}: ${chip.type}${chip.detail === null ? '' : `, ${chip.detail}`}`,
  };
}
