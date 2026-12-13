import { calendarZone, dayKeyInZone, parseDayKey } from './calendar-grid.js';
import { fieldText } from './viz-state.js';
import { taskCheckboxOn, type ViewVocabulary } from './view-vocabulary.js';

/**
 * What a task chip shows for a link (#564), from the note the link names and the vault map: whether
 * it is a task at all (its types hold the map's task kind), its status and whether that is done, its
 * priority and due day. The rules are the List view's: done is the status being one of the done
 * statuses, exactly, and the box can be ticked only when the map's tick values can work
 * (taskCheckboxOn). A chip for anything but a task is the plain link.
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
  const due = v.dueField === null ? null : parseDayKey(facts.fields[v.dueField], calendarZone(timeZone));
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
  };
}

/** A due day as the chip shows it: `Dec 15`, with the year when it isn't this year's. */
export function dueLabel(due: string, today: string): string {
  const [y, m, d] = due.split('-').map(Number) as [number, number, number];
  const sameYear = due.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, d)));
}
