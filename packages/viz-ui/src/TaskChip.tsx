import { createContext, useCallback, useContext, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { VaultLinkProvider, type VaultLink } from '@vault/chat-ui/markdown';
import type { ViewVocabulary } from './view-vocabulary.js';
import {
  dayLabel, dayWord, dueLabel, linkName, openBlockers, taskChipState, todayKey, type TaskFacts,
} from './task-chip-state.js';
import { noteChipAttributes, noteChipState, type NoteTypes } from './note-chip-state.js';

/**
 * A link to a task drawn as a chip (#564): a box that ticks it, its title (which opens it, as the
 * link did), a priority dot and a due day, red when it is past. A link to anything else is the plain
 * link, and so is every link while the host doesn't know the note. Right-click opens the host's menu
 * (status, priority) when it has one.
 *
 * A host can ask for chips for every type the vault defines (`types`, #869): a link to a note that
 * is no task is then the plain link with its type's icon, and a project's status or a meeting's day
 * (note-chip-state.ts). Without it only tasks have chips.
 *
 * The host supplies the notes and the writes (a TaskChipSource): the Obsidian plugin reads the
 * frontmatter Obsidian has and writes it there too, so a tick works without Engine. Chat, the
 * board's views and notes share one source, so ticking a task anywhere moves every chip for it.
 *
 * A host can ask for fuller chips (`details`, #814): the scheduled day, a mark while a task it is
 * blocked by is still to do, and Today, Tomorrow and Yesterday for those days. Without it a chip
 * is drawn exactly as before.
 */
export interface TaskChipSource {
  /** Changes whenever anything a chip shows may have changed: a note, the vault map, an edit. */
  version(): number;
  subscribe(listener: () => void): () => void;
  /** The vault map's names, and the zone days are taken in (null: the viewer's). */
  vocabulary(): ViewVocabulary;
  timeZone(): string | null;
  /** The note a link names, as the host knows it now, with any edit still on its way; null when
   *  the host knows no such note. `sourcePath` is the note the link is in, when there is one. */
  facts(link: string, sourcePath?: string): TaskFacts | null;
  /** Write fields to the note a link names; a null removes the field. These are the fields the
   *  user chose: a change of a task's status is completed by the host (its completed day, #841).
   *  The host reports its own failures; this never rejects. */
  setFields(link: string, sourcePath: string | undefined, fields: Record<string, string | null>, seen: TaskFacts): Promise<void>;
  /** Whether chips also show the scheduled day, a blocked mark and day words. Absent: no. */
  details?(): boolean;
  /** The types the vault defines, when links to notes of any of them are drawn as chips (#869);
   *  empty while the host doesn't know them yet. Null or absent: only tasks have chips. */
  types?(): NoteTypes | null;
  /** The path of the note a link names, so links written in that note (the tasks it is blocked
   *  by) are looked up from there and not from wherever its chip is drawn. Absent, or undefined
   *  for a note the host doesn't know: such links are looked up from the chip's own note. */
  pathOf?(link: string, sourcePath?: string): string | undefined;
  /** Open the host's menu for a chip at a point; none when absent (the browser's own menu shows). */
  openMenu?(at: { x: number; y: number }, link: string, sourcePath: string | undefined, seen: TaskFacts): void;
}

const TaskChipContext = createContext<TaskChipSource | null>(null);

/** Gives the chips below a source. Without one, every link stays a link. */
export function TaskChipProvider({ source, children }: { source: TaskChipSource | null; children: ReactNode }) {
  return <TaskChipContext.Provider value={source}>{children}</TaskChipContext.Provider>;
}

/** The chips' source, or null outside a provider. */
export function useTaskChipSource(): TaskChipSource | null {
  return useContext(TaskChipContext);
}

const noSubscription = (): (() => void) => () => {};
const noVersion = (): number => 0;

/** Whether links to notes of every type are chips here, not only links to tasks (#869). */
export function useChipsForEveryType(): boolean {
  const source = useTaskChipSource();
  useSyncExternalStore(source?.subscribe ?? noSubscription, source?.version ?? noVersion);
  return (source?.types?.() ?? null) !== null;
}

export function TaskChip({ link, sourcePath, label, onOpen, fallback }: {
  /** The note the link names, as written in it (a title, or a path). */
  link: string;
  sourcePath?: string;
  /** What the link shows: its alias, or the title. */
  label: ReactNode;
  /** What clicking the title does: what clicking the link did. */
  onOpen: () => void;
  /** The plain link: shown for anything but a task, inside its chip when every type has one. */
  fallback: ReactNode;
}) {
  const source = useTaskChipSource();
  useSyncExternalStore(source?.subscribe ?? noSubscription, source?.version ?? noVersion);
  const facts = source?.facts(link, sourcePath) ?? null;
  if (!source || !facts) return <>{fallback}</>;
  const timeZone = source.timeZone();
  const today = todayKey(timeZone);
  const vocabulary = source.vocabulary();
  const chip = taskChipState(facts, vocabulary, today, timeZone);
  const details = source.details?.() === true;
  const menu = source.openMenu
    ? (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); source.openMenu!({ x: e.clientX, y: e.clientY }, link, sourcePath, facts); }
    : undefined;
  if (!chip) {
    const types = source.types?.() ?? null;
    const note = types === null ? null : noteChipState(facts, vocabulary, types, { today, timeZone, words: details });
    if (note === null) return <>{fallback}</>;
    const { class: className, ...attributes } = noteChipAttributes(link, note);
    // A click on the icon or the detail, which are outside the link, opens the note as the link does.
    return (
      <span className={className} {...attributes} onContextMenu={menu}
        onClick={(e) => { if (e.target === e.currentTarget) { e.stopPropagation(); onOpen(); } }}>{fallback}</span>
    );
  }
  // A blocker is written in the task's own note, so it is looked up from there: the same task is
  // blocked or not wherever its chip is drawn.
  const blockers = details && !chip.done && chip.blockedBy.length > 0
    ? openBlockers(chip.blockedBy, blocker => source.facts(blocker, source.pathOf?.(link, sourcePath) ?? sourcePath), vocabulary) : [];
  const dueWord = details && chip.due ? dayWord(chip.due, today) : null;

  const toggle = () => {
    if (chip.statusField === null) return;
    // The status alone: what follows from it (the completed day) is the writer's to add (#841).
    void source.setFields(link, sourcePath, { [chip.statusField]: chip.toggleTo }, facts);
  };
  const name = typeof label === 'string' ? label : link;
  return (
    <span
      className={`vz-chip${chip.done ? ' done' : ''}${chip.overdue ? ' overdue' : ''}`}
      data-status={chip.status || undefined}
      onContextMenu={menu}
    >
      {chip.tickable && chip.statusField !== null && (
        <input
          type="checkbox"
          className="vz-chip-check"
          checked={chip.done}
          onChange={toggle}
          onClick={e => e.stopPropagation()}
          aria-label={chip.done ? `Mark ${name} not done` : `Mark ${name} done`}
        />
      )}
      <button type="button" className="vz-chip-title" onClick={e => { e.stopPropagation(); onOpen(); }}
        title={chip.status ? `${name}: ${chip.status}` : name}>
        {label}
      </button>
      {blockers.length > 0 && (
        <span className="vz-chip-blocked" title={`Blocked by: ${blockers.map(linkName).join(', ')}`}>blocked</span>
      )}
      {chip.priorityTone && (
        <span className={`vz-chip-priority vz-chip-priority-${chip.priorityTone}`} role="img"
          aria-label={`Priority ${chip.priority}`} title={`Priority: ${chip.priority}`} />
      )}
      {details && chip.scheduled && !chip.done && (
        <span className="vz-chip-scheduled" title={`Scheduled ${chip.scheduled}`}>
          {dayLabel(chip.scheduled, today, true)}
        </span>
      )}
      {chip.due && (
        <span className={`vz-chip-due${chip.overdue ? ' overdue' : ''}`} title={chip.overdue ? `Overdue: due ${chip.due}` : `Due ${chip.due}`}>
          {details ? `due ${dueWord ? dueWord.toLowerCase() : dueLabel(chip.due, today)}` : dueLabel(chip.due, today)}
        </span>
      )}
    </span>
  );
}

/** Draws the vault renderer's links below as chips when a source is given (a link to a task, and to
 *  a note of any type when the source says so): chat replies, and the One note view's body. */
export function TaskChipLinks({ children }: { children: ReactNode }) {
  const source = useTaskChipSource();
  const render = useCallback(
    ({ title, label, open, element }: VaultLink) => <TaskChip link={title} label={label} onOpen={open} fallback={element} />,
    [],
  );
  return <VaultLinkProvider render={source ? render : null}>{children}</VaultLinkProvider>;
}
