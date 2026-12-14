import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { TaskChip, TaskChipProvider, isTask, todayKey, type ViewVocabulary } from '@vault/viz-ui';
import type { ObsidianTaskChips } from '../chips/task-chips.js';
import { compareCompleted, compareTasks, related, taskGroup, type Relations, type TaskRelations } from './relations.js';

/**
 * The task panel (#814): beside the note being edited, the tasks filed under it and, for a task,
 * what it waits on and what waits on it. It replaces the blocks a task plugin draws inside a note:
 * nothing here is in the editor, so nothing here can move the text being typed. Rows are task
 * chips, so a tick or a menu choice is the chip's, and works without Engine.
 */

export interface TaskPanelProps {
  /** The note being edited; null when there is none. */
  note: { path: string; title: string } | null;
  chips: ObsidianTaskChips;
  relations: TaskRelations;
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
/** How many finished tasks the folded group lists. */
export const CLOSED_SHOWN = 30;

const titleOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');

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

function Section({ title, count, action, children }: { title: string; count: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="vt-panel-section">
      <header className="vt-panel-head">
        <h4 className="vt-panel-title">{title} <span className="vt-panel-count">{count}</span></h4>
        {action}
      </header>
      {count === 0 ? <p className="vt-panel-none">None</p> : children}
    </section>
  );
}

/** A note's tasks: to do first, then for later, then finished ones folded away. */
function TaskGroups({ paths, relations, v, today, timeZone, onOpen }: {
  paths: readonly string[]; relations: Relations; v: ViewVocabulary; today: string; timeZone: string | null; onOpen(path: string): void;
}) {
  const tasks = paths.flatMap((path) => { const note = relations.tasks.get(path); return note ? [{ path, title: titleOf(path), facts: note.facts }] : []; });
  const of = (group: ReturnType<typeof taskGroup>) => tasks.filter(task => taskGroup(task.facts, v) === group);
  const open = of('open').sort((a, b) => compareTasks(a, b, v, today, timeZone));
  const backlog = of('backlog').sort((a, b) => compareTasks(a, b, v, today, timeZone));
  const closed = of('closed').sort((a, b) => compareCompleted(a, b, v, timeZone));
  return (
    <>
      {open.length > 0 && <ul className="vt-panel-list">{open.map(task => <Row key={task.path} path={task.path} onOpen={onOpen} />)}</ul>}
      {backlog.length > 0 && (
        <>
          <h5 className="vt-panel-sub">Later <span className="vt-panel-count">{backlog.length}</span></h5>
          <ul className="vt-panel-list">{backlog.map(task => <Row key={task.path} path={task.path} onOpen={onOpen} />)}</ul>
        </>
      )}
      {closed.length > 0 && (
        <details className="vt-panel-closed">
          <summary>Done and dropped <span className="vt-panel-count">{closed.length}</span></summary>
          <ul className="vt-panel-list">{closed.slice(0, CLOSED_SHOWN).map(task => <Row key={task.path} path={task.path} onOpen={onOpen} />)}</ul>
          {closed.length > CLOSED_SHOWN && <p className="vt-panel-none">The {CLOSED_SHOWN} most recent of {closed.length}.</p>}
        </details>
      )}
    </>
  );
}

export function TaskPanel({ note, chips, relations, onEdit, onNew, onOpen }: TaskPanelProps) {
  const version = useSyncExternalStore(chips.subscribe, chips.version);
  // The lists follow a moment behind; each row's chip follows at once, by itself.
  const settled = useSettled(version, LISTS_SETTLE_MS);
  const [lists, setLists] = useState<Relations>(() => relations.current());
  useEffect(() => { setLists(relations.current()); }, [settled, relations]);

  const v = chips.vocabulary();
  const timeZone = chips.timeZone();
  const today = todayKey(timeZone);
  const message = (text: string) => <div className="vt-panel"><p className="vt-panel-none">{text}</p></div>;

  if (v.taskType === null) return message('Your vault map names no task kind, so there are no tasks to list.');
  if (v.taskProjectField === null && v.taskBlockedByField === null)
    return message("Your vault map names no project field and no blocked-by field for tasks, so there is nothing to list here. Name them in Engine's vault map (taskProjectField, taskBlockedByField).");
  if (note === null) return message('Open a note to see its tasks.');

  const facts = chips.facts(note.path);
  const own = facts !== null && isTask(facts, v);
  const filed = related(lists.tasksOf, note.path);
  const newTask = v.taskProjectField !== null && (
    <button type="button" className="vt-panel-new" onClick={() => onNew(note.path)}>{own ? 'New subtask' : 'New task'}</button>
  );
  const plain = (paths: readonly string[]) => (
    <ul className="vt-panel-list">{paths.map(path => <Row key={path} path={path} onOpen={onOpen} />)}</ul>
  );

  return (
    <TaskChipProvider source={chips}>
      <div className="vt-panel">
        {own && (
          <div className="vt-panel-own">
            <TaskChip link={note.path} label={note.title} onOpen={() => onOpen(note.path)} fallback={<span>{note.title}</span>} />
            <button type="button" className="vt-panel-edit" onClick={() => onEdit(note.path)}>Edit…</button>
          </div>
        )}
        {own && v.taskBlockedByField !== null && (
          <Section title="Blocked by" count={related(lists.blockersOf, note.path).length}>{plain(related(lists.blockersOf, note.path))}</Section>
        )}
        {v.taskBlockedByField !== null && (own || related(lists.blocking, note.path).length > 0) && (
          <Section title="Blocking" count={related(lists.blocking, note.path).length}>{plain(related(lists.blocking, note.path))}</Section>
        )}
        {v.taskProjectField !== null && (
          <Section title={own ? 'Subtasks' : 'Tasks for this note'} count={filed.length} action={newTask}>
            <TaskGroups paths={filed} relations={lists} v={v} today={today} timeZone={timeZone} onOpen={onOpen} />
          </Section>
        )}
      </div>
    </TaskChipProvider>
  );
}
