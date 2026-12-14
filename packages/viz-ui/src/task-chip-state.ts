import { calendarZone, dayKeyInZone, parseDayKey } from './calendar-grid.js';
import { fieldText } from './viz-state.js';
import { taskCheckboxOn, type ViewVocabulary } from './view-vocabulary.js';

/**
 * What a task chip shows for a link (#564), from the note the link names and the vault map: whether
 * it is a task at all (its types hold the map's task kind), its status and whether that is done, its
 * priority and due day. The rules are the List view's: done is the status being one of the done
 * statuses, exactly, and the box can be ticked only when the map's tick values can work
 * (taskCheckboxOn). A chip for anything but a task is the plain link.
 *
 * Also here (#814): the scheduled day and the tasks a task is blocked by, which a host can ask
 * chips to show. What a status change does to a task's completed day is not decided here: a
 * view sends the status, and whoever writes the note applies the rule (Engine on a tool write,
 * the Obsidian plugin's writer on a note it writes itself; `completedDayChange` in
 * `@vault/contract`, #841).
 */

/** A note as a host knows it: its types and its fields by name, as stored (frontmatter, or Engine's). */
export interface TaskFacts {
  readonly types: readonly string[];
  readonly fields: Readonly<Record<string, unknown>>;
}

/** How a priority value is drawn: a dot by rank, `other` for a value the chip has no rank for. */
export type PriorityTone = 'low' | 'normal' | 'high' | 'urgent' | 'other';

export interface TaskChipState {
  /** The status value, as text; empty when none. */
  readonly status: string;
  readonly done: boolean;
  /** The vault map's tick values can work, so the chip has a box. */
  readonly tickable: boolean;
  /** The status field, and the value a click on the box writes to it. */
  readonly statusField: string | null;
  readonly toggleTo: string;
  readonly priority: string | null;
  readonly priorityTone: PriorityTone | null;
  /** The due day, YYYY-MM-DD, and whether it is before today. */
  readonly due: string | null;
  readonly overdue: boolean;
  /** The scheduled day, YYYY-MM-DD; null when the task has none or the vault names no such field. */
  readonly scheduled: string | null;
  /** The notes the task's blocked-by field links to, as written; empty when the vault names no
   *  such field. Whether any of them still blocks it is the reader's to look up (openBlockers). */
  readonly blockedBy: readonly string[];
}

/** Common priority words by rank. Vaults name priorities their own way; a value not here gets a
 *  neutral dot and its name on hover. */
const PRIORITY_TONES: Readonly<Record<string, PriorityTone>> = {
  lowest: 'low', low: 'low', minor: 'low', trivial: 'low',
  normal: 'normal', medium: 'normal', moderate: 'normal', default: 'normal',
  high: 'high', major: 'high', important: 'high',
  highest: 'urgent', urgent: 'urgent', critical: 'urgent', blocker: 'urgent', asap: 'urgent',
};

export function priorityTone(value: string): PriorityTone {
  return PRIORITY_TONES[value.trim().toLowerCase()] ?? 'other';
}

/** Today's YYYY-MM-DD in the configured zone (the viewer's when none), as the calendar takes days. */
export function todayKey(timeZone: string | null, now: Date = new Date()): string {
  return dayKeyInZone(now, calendarZone(timeZone));
}

/** Whether the note is a task by the vault map: one of its types is the map's task kind. */
export function isTask(facts: TaskFacts, v: ViewVocabulary): boolean {
  return v.taskType !== null && facts.types.includes(v.taskType);
}

/** The chip for a note, or null when the note is no task (the link stays a link). */
export function taskChipState(facts: TaskFacts, v: ViewVocabulary, today: string, timeZone: string | null = null): TaskChipState | null {
  if (!isTask(facts, v)) return null;
  const statusField = v.taskStatusField;
  const status = statusField === null ? '' : fieldText(facts.fields[statusField]).trim();
  const done = statusField !== null && v.taskDoneStatuses.includes(status);
  const priorityRaw = v.priorityField === null ? '' : fieldText(facts.fields[v.priorityField]).trim();
  const zone = calendarZone(timeZone);
  const due = v.dueField === null ? null : parseDayKey(facts.fields[v.dueField], zone);
  return {
    status,
    done,
    tickable: taskCheckboxOn(v),
    statusField,
    toggleTo: done ? v.taskUntickStatus : v.taskTickStatus,
    priority: priorityRaw === '' ? null : priorityRaw,
    priorityTone: priorityRaw === '' ? null : priorityTone(priorityRaw),
    due,
    overdue: due !== null && !done && due < today,
    scheduled: v.scheduledField === null ? null : parseDayKey(facts.fields[v.scheduledField], zone),
    blockedBy: v.taskBlockedByField === null ? [] : fieldLinks(facts.fields[v.taskBlockedByField]),
  };
}

/** An unquoted `[[A]]` as YAML reads it: a one-item list holding a one-item list of text. */
function nestedLink(value: unknown): string | null {
  return Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1
    && typeof value[0][0] === 'string' ? value[0][0] : null;
}

/** One written link's target: `[[A]]` and `[[A|shown]]` are `A`, a bare name is itself. */
function linkTarget(text: string): string | null {
  const trimmed = text.trim();
  const inner = /^\[\[(.*)\]\]$/.exec(trimmed)?.[1] ?? trimmed;
  const bar = inner.indexOf('|');
  const target = (bar === -1 ? inner : inner.slice(0, bar)).trim();
  return target === '' ? null : target;
}

/**
 * The notes a field's value links to, as written, for a host to resolve: `[[A]]`, `[[A|shown]]`
 * (the target, without what it shows), a bare name, or a list of those. A heading or block part
 * (`A#Next`) is kept; a host's link resolution drops it. Anything else (a number, a map) is none.
 */
export function fieldLinks(raw: unknown): string[] {
  const whole = nestedLink(raw);
  const items: unknown[] = whole !== null ? [whole] : Array.isArray(raw) ? raw : [raw];
  const links = items.flatMap((item): string[] => {
    const text = typeof item === 'string' ? item : nestedLink(item);
    const target = text === null ? null : linkTarget(text);
    return target === null ? [] : [target];
  });
  return [...new Set(links)];
}

/** A link's note name as a person reads it: no folder, no heading or block part. */
export function linkName(link: string): string {
  const path = link.replace(/[#^].*$/, '').replace(/\.md$/i, '');
  return path.slice(path.lastIndexOf('/') + 1) || link;
}

/** Whether the note is a task still to do: neither done nor ignored (dropped) by the vault map. */
export function isOpenTask(facts: TaskFacts, v: ViewVocabulary): boolean {
  if (!isTask(facts, v)) return false;
  if (v.taskStatusField === null) return true;
  const status = fieldText(facts.fields[v.taskStatusField]).trim();
  return !v.taskDoneStatuses.includes(status) && !v.taskIgnoredStatuses.includes(status);
}

/**
 * The links among `blockedBy` that still block: each names a task the host knows that is still to
 * do. A link to a note the host doesn't know, or to anything but a task, blocks nothing.
 */
export function openBlockers(
  blockedBy: readonly string[], lookup: (link: string) => TaskFacts | null, v: ViewVocabulary,
): string[] {
  return blockedBy.filter((link) => {
    const facts = lookup(link);
    return facts !== null && isOpenTask(facts, v);
  });
}

/** The day `days` after a YYYY-MM-DD day (before it, when negative). */
export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** `Today`, `Tomorrow` or `Yesterday` when `day` is one of them; else null. */
export function dayWord(day: string, today: string): 'Today' | 'Tomorrow' | 'Yesterday' | null {
  if (day === today) return 'Today';
  if (day === shiftDay(today, 1)) return 'Tomorrow';
  if (day === shiftDay(today, -1)) return 'Yesterday';
  return null;
}

/** A day as a chip shows it. With `words`: Today, Tomorrow and Yesterday for those days; any other
 *  day, and every day without `words`, as dueLabel writes it. */
export function dayLabel(day: string, today: string, words: boolean): string {
  return (words ? dayWord(day, today) : null) ?? dueLabel(day, today);
}

/** A due day as the chip shows it: `Dec 15`, with the year when it isn't this year's. */
export function dueLabel(due: string, today: string): string {
  const [y, m, d] = due.split('-').map(Number) as [number, number, number];
  const sameYear = due.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, d)));
}
