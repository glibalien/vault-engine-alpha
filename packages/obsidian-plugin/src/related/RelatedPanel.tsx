import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { TaskChip, TaskChipProvider, todayKey, typeGlyph, type NoteType, type ViewVocabulary } from '@vault/viz-ui';
import type { ObsidianTaskChips } from '../chips/task-chips.js';
import { compareCompleted, compareTasks, groupNotes, related, taskGroup, titleOf, type NoteRelations, type Relations } from './relations.js';

/**
 * The related-notes panel (#814, #870): beside the note being edited, every note linked to or from
 * it, grouped by type. Tasks come first, the ones filed under the note before the ones that only
 * mention it; and a task has what it waits on, what waits on it and its subtasks on top. It replaces
 * the blocks a task plugin draws inside a note: nothing here is in the editor, so nothing here can
 * move the text being typed. Rows are chips, so a tick or a menu choice is the chip's, and works
 * without Engine.
 */

export interface RelatedPanelProps {
  /** The note being edited; null when there is none. */
  note: { path: string; title: string } | null;
  chips: ObsidianTaskChips;
  relations: NoteRelations;
  /** Whether tasks can be made and edited here: the "Task tools" setting. */
  tools: boolean;
  /** Open the task dialog on a task. */
  onEdit(path: string): void;
  /** Open the task dialog for a new task filed under a note. */
  onNew(parentPath: string): void;
  /** Open a note. */
  onOpen(path: string): void;
}

/** How long the lists wait after a change before they are worked out again: typing in a note
 *  changes Obsidian's cache every couple of seconds, and a pass reads every note. */
export const LISTS_SETTLE_MS = 300;
/** How many rows a list shows at first: of tasks, and of notes of any other type. A note can have
 *  more than a thousand others linked to it. */
export const TASKS_SHOWN = 30;
export const NOTES_SHOWN = 10;
/** How many rows "Show more" adds. */
export const MORE_SHOWN = 50;

/** `value`, a moment after it last changed. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (Object.is(value, settled)) return undefined;
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, settled, ms]);
  return settled;
}

function Row({ path, onOpen }: { path: string; onOpen(path: string): void }) {
  const title = titleOf(path);
  const open = () => onOpen(path);
  return (
    <li className="vt-panel-row">
      <TaskChip link={path} label={title} onOpen={open}
        fallback={<a className="internal-link" href={path} onClick={(e) => { e.preventDefault(); open(); }}>{title}</a>} />
    </li>
  );
}

/** Notes as chips: the first `shown`, and a button for more. */
function Rows({ paths, shown, onOpen }: { paths: readonly string[]; shown: number; onOpen(path: string): void }) {
  const [more, setMore] = useState(0);
  const left = paths.length - shown - more;
  return (
    <>
      <ul className="vt-panel-list">{paths.slice(0, shown + more).map(path => <Row key={path} path={path} onOpen={onOpen} />)}</ul>
      {left > 0 && (
        <button type="button" className="vt-panel-more" onClick={() => setMore(more + MORE_SHOWN)}>
          {left > MORE_SHOWN ? `Show ${MORE_SHOWN} more of ${left.toLocaleString()}` : `Show ${left} more`}
        </button>
      )}
    </>
  );
}

function Section({ title, type, count, action, children }: { title: string; type?: NoteType | undefined; count: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="vt-panel-section">
      <header className="vt-panel-head">
        <h4 className="vt-panel-title">
          {type && <span className="vt-panel-icon" aria-hidden="true">{typeGlyph(type.icon)} </span>}
          {title} <span className="vt-panel-count">{count.toLocaleString()}</span>
        </h4>
        {action}
      </header>
      {count === 0 ? <p className="vt-panel-none">None</p> : children}
    </section>
  );
}

/** Tasks: to do first, then for later, then finished ones folded away. In each, the tasks in `filed`
 *  come before the others. */
function TaskGroups({ paths, filed, relations, v, timeZone, onOpen }: {
  paths: readonly string[]; filed: ReadonlySet<string>; relations: Relations; v: ViewVocabulary; timeZone: string | null; onOpen(path: string): void;
}) {
  const today = todayKey(timeZone);
  const tasks = paths.flatMap((path) => { const note = relations.tasks.get(path); return note ? [{ path, title: titleOf(path), facts: note.facts }] : []; });
  type Task = typeof tasks[number];
  const list = (group: ReturnType<typeof taskGroup>, compare: (a: Task, b: Task) => number): string[] => tasks
    .filter(task => taskGroup(task.facts, v) === group)
    .sort((a, b) => Number(filed.has(b.path)) - Number(filed.has(a.path)) || compare(a, b)).map(task => task.path);
  const open = list('open', (a, b) => compareTasks(a, b, v, today, timeZone));
  const backlog = list('backlog', (a, b) => compareTasks(a, b, v, today, timeZone));
  const closed = list('closed', (a, b) => compareCompleted(a, b, v, timeZone));
  return (
    <>
      {open.length > 0 && <Rows paths={open} shown={TASKS_SHOWN} onOpen={onOpen} />}
      {backlog.length > 0 && (
        <>
          <h5 className="vt-panel-sub">Later <span className="vt-panel-count">{backlog.length}</span></h5>
          <Rows paths={backlog} shown={TASKS_SHOWN} onOpen={onOpen} />
        </>
      )}
      {closed.length > 0 && (
        <details className="vt-panel-closed">
          <summary>Done and dropped <span className="vt-panel-count">{closed.length}</span></summary>
          <Rows paths={closed} shown={TASKS_SHOWN} onOpen={onOpen} />
        </details>
      )}
    </>
  );
}

const NO_PATHS: ReadonlySet<string> = new Set();

/** What the panel lists for a note, worked out from its relationships. */
function listsFor(path: string, chips: ObsidianTaskChips, relations: NoteRelations) {
  const all = relations.current();
  const v = chips.vocabulary();
  const own = all.tasks.has(path);
  const filed = related(all.tasksOf, path);
  const blockedBy = own ? related(all.blockersOf, path) : [];
  const blocking = related(all.blocking, path);
  // A note in one of these lists is not repeated below them. The tasks filed under a note that is no
  // task are its Tasks, and stay there also when they wait on it.
  const above = new Set([...blockedBy, ...blocking, ...filed]);
  const below = relations.linkedTo(path).filter(other => !above.has(other));
  return {
    all, v, own, filed, blockedBy, blocking,
    tasks: [...(own ? [] : filed), ...below.filter(other => all.tasks.has(other))],
    groups: groupNotes(below.filter(other => !all.tasks.has(other)), other => chips.facts(other), chips.beside.types?.() ?? new Map(), v, chips.timeZone()),
  };
}

/** The panel's name, as its first line: a sidebar tab shows only an icon, and without this the first
 *  list's heading, "Tasks", reads as the name of the panel. */
const Title = () => <h3 className="vt-panel-name">Related notes</h3>;

export function RelatedPanel({ note, chips, relations, tools, onEdit, onNew, onOpen }: RelatedPanelProps) {
  const version = useSyncExternalStore(chips.subscribe, chips.version);
  // The lists follow a moment behind; each row's chip follows at once, by itself.
  const settled = useSettled(version, LISTS_SETTLE_MS);
  const path = note?.path ?? null;
  // `settled` is when, not what: the relationships are read from Obsidian again after it changes.
  const lists = useMemo(() => path === null ? null : listsFor(path, chips, relations), [path, chips, relations, settled]);

  if (note === null || lists === null) return <div className="vt-panel"><Title /><p className="vt-panel-none">Open a note to see its related notes.</p></div>;

  const { all, v, own, filed, blockedBy, blocking, tasks, groups } = lists;
  const timeZone = chips.timeZone();
  const taskType = v.taskType === null ? undefined : chips.beside.types?.()?.get(v.taskType);
  const newTask = tools && v.taskType !== null && v.taskProjectField !== null && (
    <button type="button" className="vt-panel-new" onClick={() => onNew(note.path)}>{own ? 'New subtask' : 'New task'}</button>
  );
  const taskGroups = (paths: readonly string[], first: ReadonlySet<string>) => (
    <TaskGroups paths={paths} filed={first} relations={all} v={v} timeZone={timeZone} onOpen={onOpen} />
  );
  const showBlocking = v.taskBlockedByField !== null && (own || blocking.length > 0);
  const showTasks = tasks.length > 0 || (!own && newTask !== false);
  const nothing = !own && !showBlocking && !showTasks && groups.length === 0;

  return (
    <TaskChipProvider source={chips.beside}>
      {/* Another note starts with its lists as short as they come. */}
      <div className="vt-panel" key={note.path}>
        <Title />
        {own && (
          <div className="vt-panel-own">
            <TaskChip link={note.path} label={note.title} onOpen={() => onOpen(note.path)} fallback={<span>{note.title}</span>} />
            {tools && <button type="button" className="vt-panel-edit" onClick={() => onEdit(note.path)}>Edit…</button>}
          </div>
        )}
        {own && v.taskBlockedByField !== null && (
          <Section title="Blocked by" count={blockedBy.length}><Rows paths={blockedBy} shown={TASKS_SHOWN} onOpen={onOpen} /></Section>
        )}
        {showBlocking && (
          <Section title="Blocking" count={blocking.length}><Rows paths={blocking} shown={TASKS_SHOWN} onOpen={onOpen} /></Section>
        )}
        {own && v.taskProjectField !== null && (
          <Section title="Subtasks" count={filed.length} action={newTask}>{taskGroups(filed, NO_PATHS)}</Section>
        )}
        {showTasks && (
          <Section title={own ? 'Other tasks' : 'Tasks'} type={taskType} count={tasks.length} action={own ? undefined : newTask}>
            {taskGroups(tasks, new Set(filed))}
          </Section>
        )}
        {groups.map(({ type, paths }) => (
          <Section key={type?.name ?? ''} title={type?.label ?? 'Other'} type={type ?? undefined} count={paths.length}>
            <Rows paths={paths} shown={NOTES_SHOWN} onOpen={onOpen} />
          </Section>
        ))}
        {nothing && <p className="vt-panel-none">No related notes.</p>}
      </div>
    </TaskChipProvider>
  );
}
