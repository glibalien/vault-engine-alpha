import type { App } from 'obsidian';
import {
  calendarZone, fieldLinks, fieldText, isTask, parseDayKey, priorityTone,
  type PriorityTone, type TaskFacts, type ViewVocabulary,
} from '@vault/viz-ui';
import type { ObsidianTaskChips } from '../chips/task-chips.js';

/**
 * How tasks relate to notes and to each other (#814), for the task panel: which tasks are filed
 * under a note (the vault map's project field), and which tasks wait on which (its blocked-by
 * field). Worked out from what Obsidian has read, so the panel works offline and follows an edit
 * at once. Nothing is stored: a relationship is the link written in the task note.
 */

export interface TaskNote {
  path: string;
  facts: TaskFacts;
}

export interface Relations {
  /** Every task, by path. */
  tasks: ReadonlyMap<string, TaskNote>;
  /** The tasks whose project field links to a note, by that note's path. For a task, its subtasks. */
  tasksOf: ReadonlyMap<string, readonly string[]>;
  /** The notes a task's blocked-by field links to, by the task's path. */
  blockersOf: ReadonlyMap<string, readonly string[]>;
  /** The tasks whose blocked-by field links to a note, by that note's path. */
  blocking: ReadonlyMap<string, readonly string[]>;
}

const NONE: readonly string[] = [];
export const EMPTY_RELATIONS: Relations = { tasks: new Map(), tasksOf: new Map(), blockersOf: new Map(), blocking: new Map() };

function add(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else if (!list.includes(value)) list.push(value);
}

/**
 * The relationships among `notes` (every note; the ones that are no task are skipped). `resolve`
 * turns a link written in the note at `from` into the path of the note it opens, or null. A link
 * that opens nothing, and a task's link to itself, relate nothing. With a field unnamed in the
 * vault map, its relationships are empty.
 */
export function buildRelations(
  notes: Iterable<TaskNote>, resolve: (link: string, from: string) => string | null, v: ViewVocabulary,
): Relations {
  const tasks = new Map<string, TaskNote>();
  const tasksOf = new Map<string, string[]>();
  const blockersOf = new Map<string, string[]>();
  const blocking = new Map<string, string[]>();
  for (const note of notes) {
    if (!isTask(note.facts, v)) continue;
    tasks.set(note.path, note);
    const linked = (field: string | null): string[] => field === null ? [] : fieldLinks(note.facts.fields[field])
      .map(link => resolve(link, note.path)).filter((path): path is string => path !== null && path !== note.path);
    for (const parent of linked(v.taskProjectField)) add(tasksOf, parent, note.path);
    for (const blocker of linked(v.taskBlockedByField)) { add(blockersOf, note.path, blocker); add(blocking, blocker, note.path); }
  }
  return { tasks, tasksOf, blockersOf, blocking };
}

export const related = (map: ReadonlyMap<string, readonly string[]>, path: string): readonly string[] => map.get(path) ?? NONE;

/** Where a task's status puts it in a list: to do now, for later, or finished with. */
export type TaskGroup = 'open' | 'backlog' | 'closed';

/** Open: an active or blocked status, or one the vault map doesn't list. Backlog: a backlog status.
 *  Closed: done, or ignored (dropped). */
export function taskGroup(facts: TaskFacts, v: ViewVocabulary): TaskGroup {
  const status = v.taskStatusField === null ? '' : fieldText(facts.fields[v.taskStatusField]).trim();
  if (v.taskDoneStatuses.includes(status) || v.taskIgnoredStatuses.includes(status)) return 'closed';
  return v.taskBacklogStatuses.includes(status) ? 'backlog' : 'open';
}

const TONE_RANK: Readonly<Record<PriorityTone, number>> = { urgent: 0, high: 1, normal: 2, other: 3, low: 4 };

export interface SortableTask { title: string; facts: TaskFacts }

/**
 * The order of tasks in a list: overdue first, then by due day, by scheduled day, by priority
 * (highest first), by title. A task with no day comes after those that have one.
 */
export function compareTasks(a: SortableTask, b: SortableTask, v: ViewVocabulary, today: string, timeZone: string | null = null): number {
  const zone = calendarZone(timeZone);
  const day = (task: SortableTask, field: string | null): string | null => field === null ? null : parseDayKey(task.facts.fields[field], zone);
  const byDay = (x: string | null, y: string | null): number => x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
  const dueA = day(a, v.dueField), dueB = day(b, v.dueField);
  const overdue = (due: string | null): number => due !== null && due < today ? 0 : 1;
  const rank = (task: SortableTask): number => {
    const value = v.priorityField === null ? '' : fieldText(task.facts.fields[v.priorityField]).trim();
    return value === '' ? TONE_RANK.other : TONE_RANK[priorityTone(value)];
  };
  return overdue(dueA) - overdue(dueB)
    || byDay(dueA, dueB)
    || byDay(day(a, v.scheduledField), day(b, v.scheduledField))
    || rank(a) - rank(b)
    || a.title.localeCompare(b.title);
}

/** Most recently completed first; a task with no completed day after those that have one, by title. */
export function compareCompleted(a: SortableTask, b: SortableTask, v: ViewVocabulary, timeZone: string | null = null): number {
  const zone = calendarZone(timeZone);
  const day = (task: SortableTask): string | null => v.taskCompletedField === null ? null : parseDayKey(task.facts.fields[v.taskCompletedField], zone);
  const x = day(a), y = day(b);
  return x === y ? a.title.localeCompare(b.title) : x === null ? 1 : y === null ? -1 : x > y ? -1 : 1;
}

/**
 * The relationships as of the chips' current version: read from Obsidian's cache when a panel
 * asks, and again only after something a chip shows has changed. A pass reads every note's cached
 * frontmatter once; nothing runs while no panel is open.
 */
export class TaskRelations {
  private at = -1;
  private relations: Relations = EMPTY_RELATIONS;

  constructor(private readonly app: App, private readonly chips: ObsidianTaskChips) {}

  current(): Relations {
    const version = this.chips.version();
    if (version === this.at) return this.relations;
    const notes = this.app.vault.getMarkdownFiles().map(file => ({ path: file.path, facts: this.chips.factsOf(file) }));
    this.relations = buildRelations(notes, (link, from) => this.chips.resolve(link, from)?.path ?? null, this.chips.vocabulary());
    this.at = version;
    return this.relations;
  }
}
