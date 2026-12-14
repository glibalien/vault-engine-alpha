import { getLinkpath, Menu, Notice, parseYaml, type App, type TFile } from 'obsidian';
import {
  calendarZone, fieldText, isTask, parseDayKey, priorityTone, todayKey,
  type PriorityTone, type TaskChipSource, type TaskFacts, type ViewVocabulary,
} from '@vault/viz-ui';
import { noteTypes } from '../engine/type-key.js';
import { NotATask, sameFieldValue, StaleEdit } from '../tasks/task-writer.js';
import { dayChoices } from '../tasks/day-menu.js';
import { UNREAD_BY_ENGINE, type EngineNote, type EngineNoteWriter } from './engine-write.js';

/**
 * The task chips' source in Obsidian (#564): one reading of tasks for chat, Boards and notes, so
 * a tick anywhere moves every chip for that task.
 *
 * It reads what Obsidian has: the note a link resolves to (as clicking the link would open it) and
 * that note's frontmatter, its types under Engine's type key.
 *
 * Where its edits go depends on where the chip is (the owner's line, 2026-12-13, #840): what reads
 * the note writes the note, what reads Engine writes through Engine.
 * - In the editor and its side tools (a note in Live Preview or Reading view, the task panel) an
 *   edit goes to the note inside Obsidian, as task plugins do: a tick works offline, and Engine
 *   indexes the edit like any other (the owner's call, 2026-12-12). The write is the plugin's one
 *   writer's (`tasks/task-writer.ts`, given as `write`), which checks the file first: when a field
 *   already holds a value the chip didn't show (changed elsewhere), nothing is written. A status
 *   change also keeps the task's completed day, when the vault map names that field: the writer
 *   adds it (#841).
 * - In a pane that shows Engine's data (Boards, chat) the pane takes `throughEngine(...)`: the
 *   same chips, whose edits go through Engine's `update-node` like the pane's own controls.
 */

export interface TaskChipDeps {
  /** The vault map's names and the configured zone, as last known. */
  vault(): { vocabulary: ViewVocabulary; timeZone: string | null };
  /** The frontmatter key Engine keeps a note's types in. */
  typeKey(): string;
  /** The "Fuller task chips" setting: chips also show the scheduled day and a blocked mark. */
  details?(): boolean;
  /** Write fields to a note (a null removes one), refusing with StaleEdit when a field changed
   *  elsewhere and with NotATask when the note is no task: the plugin's one writer, `writeTaskFields`. */
  write(file: TFile, fields: Readonly<Record<string, string | null>>, seen: Readonly<Record<string, unknown>>): Promise<void>;
  /** The "Task tools" setting (#814): the menu also edits the task and sets its days. */
  tools?(): boolean;
  /** Open the task dialog on a task note. */
  edit?(file: TFile): void;
  /** Ask for a day; resolves to YYYY-MM-DD, or null when dismissed. */
  pickDay?(title: string, current: string | null): Promise<string | null>;
  /** Report a failed edit. Default: an Obsidian notice. */
  notify?(message: string): void;
}

/** One side the chips are used from: how a change is written there, and by whose names. The
 *  plugin's own side writes the note by the plugin's vault map; an Engine pane's side writes
 *  through that pane's Engine by that Engine's vault map (`throughEngine`). */
interface ChipSide {
  write: TaskChipDeps['write'];
  vault(): { vocabulary: ViewVocabulary; timeZone: string | null };
}

/** SHA-256 of a note's text, in hex: how Engine identifies the text of a file it has read. */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const BOM = '\uFEFF';

/**
 * Whether `text`, as Obsidian read a file, is the text Engine holds under `hash`. Engine hashes a
 * file as it is on disk; Obsidian leaves out a leading byte-order mark when it reads one (seen in
 * Obsidian 1.15.1), so a file saved with a mark is the same text under either reading.
 */
async function isTextOf(text: string, hash: string): Promise<boolean> {
  const bare = text.startsWith(BOM) ? text.slice(1) : text;
  return await sha256(bare) === hash || await sha256(BOM + bare) === hash;
}

/** A note's frontmatter, read from its text (a leading byte-order mark aside, as Engine reads it);
 *  nothing for a note with none, or none that reads. */
function frontmatterIn(text: string): Record<string, unknown> {
  const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text.startsWith(BOM) ? text.slice(1) : text)?.[1];
  if (block === undefined) return {};
  try {
    const parsed: unknown = parseYaml(block);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

/** How long an edit's value is shown before Obsidian has read the file back, at most. */
const PENDING_MS = 3_000;

const TONE_ORDER: readonly PriorityTone[] = ['low', 'normal', 'high', 'urgent', 'other'];

export class ObsidianTaskChips implements TaskChipSource {
  private n = 0;
  private readonly listeners = new Set<() => void>();
  /** Edits on their way, by file: shown at once, until Obsidian's cache has the file again. */
  private readonly pending = new Map<string, { fields: Record<string, string | null>; written: boolean }>();

  constructor(private readonly app: App, private readonly deps: TaskChipDeps) {}

  readonly version = (): number => this.n;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Something a chip shows may have changed: the vault map, the type key, any note. */
  changed(): void {
    this.n++;
    for (const listener of [...this.listeners]) listener();
  }

  /** Obsidian has read `path` again: an edit written to it is now in the cache. */
  fileChanged(path: string): void {
    if (this.pending.get(path)?.written) this.pending.delete(path);
    this.changed();
  }

  vocabulary(): ViewVocabulary { return this.deps.vault().vocabulary; }
  timeZone(): string | null { return this.deps.vault().timeZone; }
  details(): boolean { return this.deps.details?.() === true; }

  /** The note a link opens: Obsidian's own resolution, a heading or block part dropped. */
  resolve(link: string, sourcePath = ''): TFile | null {
    return this.app.metadataCache.getFirstLinkpathDest(getLinkpath(link), sourcePath);
  }

  facts(link: string, sourcePath?: string): TaskFacts | null {
    const file = this.resolve(link, sourcePath);
    return file ? this.factsOf(file) : null;
  }

  /** The vault path of the note a link opens; undefined when it opens none. */
  pathOf(link: string, sourcePath?: string): string | undefined {
    return this.resolve(link, sourcePath)?.path;
  }

  /** A note as chips read it: its types and its frontmatter, with any edit still on its way. */
  factsOf(file: TFile): TaskFacts {
    const frontmatter = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    const pending = this.pending.get(file.path);
    return {
      types: noteTypes(frontmatter[this.deps.typeKey()]),
      fields: pending ? withEdit(frontmatter, pending.fields) : frontmatter,
    };
  }

  /** A chip's change, written to the note itself: the path of a chip in the editor and its side
   *  tools (a note, the task panel), which read the note and so write it. */
  setFields(link: string, sourcePath: string | undefined, fields: Record<string, string | null>, seen: TaskFacts): Promise<void> {
    return this.change(this.own, link, sourcePath, fields, seen);
  }

  /** The plugin's own side: the note's writer, and the plugin's vault map. */
  private readonly own: ChipSide = { write: (file, fields, seen) => this.deps.write(file, fields, seen), vault: () => this.deps.vault() };

  /**
   * These chips for a pane that shows Engine's data (Boards, chat; #840). What a chip shows is read
   * the same way, so a tick anywhere still moves every chip for that task. A change is written
   * through Engine (`engine`, the pane's own connection), as the pane's own controls write
   * theirs: what reads the note writes the note, what reads Engine writes through Engine. Engine
   * then writes the note, Obsidian reads it back, and the chips follow.
   *
   * `vault` gives the names of the pane's own Engine (its vault map, kept for as long as the pane
   * is connected to it), which may not be the plugin's when the Engine address was changed while
   * the pane stayed open: what is sent to an Engine is in that Engine's names.
   *
   * Engine writes the whole note from what it holds, so before the write the chips make sure the
   * note Engine holds is the one the chip showed (`asShown`), as the note's own writer makes sure
   * of the file it writes.
   */
  throughEngine(engine: EngineNoteWriter, vault: () => { vocabulary: ViewVocabulary; timeZone: string | null } = () => this.deps.vault()): TaskChipSource {
    const side: ChipSide = {
      vault,
      write: async (file, fields, seen) => {
        const held = await engine.read(file.path);
        await this.asShown(file, held, vault().vocabulary.taskType, fields, seen);
        await engine.write(held, fields);
      },
    };
    return {
      version: this.version,
      subscribe: this.subscribe,
      vocabulary: () => vault().vocabulary,
      timeZone: () => vault().timeZone,
      details: () => this.details(),
      facts: (link, sourcePath) => this.facts(link, sourcePath),
      pathOf: (link, sourcePath) => this.pathOf(link, sourcePath),
      setFields: (link, sourcePath, fields, seen) => this.change(side, link, sourcePath, fields, seen),
      openMenu: (at, link, sourcePath, seen) => this.menu(side, at, link, sourcePath, seen),
    };
  }

  /**
   * Make sure the note Engine holds (`held`, just read) is the one the chip showed, or throw.
   *
   * The file is read from disk and must hash to what Engine holds: then Engine's note and the
   * file are the same text, and a save Engine has not read yet (its watcher waits a few seconds)
   * is caught here and not written over. That text is what the chip's snapshot is checked
   * against: the note must still be a task, and a field being changed must hold what the chip
   * showed, or already what is wanted. Engine checks the version and the hash again as it writes,
   * so nothing can move between this and the write.
   */
  private async asShown(
    file: TFile, held: EngineNote, taskType: string | null, fields: Readonly<Record<string, string | null>>, seen: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const text = await this.app.vault.read(file);
    if (held.contentHash !== null && !(await isTextOf(text, held.contentHash))) throw new Error(UNREAD_BY_ENGINE);
    const now = frontmatterIn(text);
    if (taskType === null || !held.types.includes(taskType) || !noteTypes(now[this.deps.typeKey()]).includes(taskType)) throw new NotATask();
    for (const [field, value] of Object.entries(fields)) {
      if (!sameFieldValue(now[field], seen[field]) && !sameFieldValue(now[field], value)) throw new StaleEdit(field, fieldText(now[field]));
    }
  }

  private async change(
    side: ChipSide, link: string, sourcePath: string | undefined, fields: Record<string, string | null>, seen: TaskFacts,
  ): Promise<void> {
    const file = this.resolve(link, sourcePath);
    if (!file) { this.notify(`Couldn't find “${link}” to update it.`); return; }
    const entry = { fields, written: false };
    this.pending.set(file.path, entry);
    this.changed();
    try {
      // The file as it is now decides, not as the chip last saw it: a value changed elsewhere stays.
      await side.write(file, fields, seen.fields);
      entry.written = true;
      // Obsidian reads the file back and fileChanged() drops the edit; if the file came out the
      // same (no change event), drop it anyway.
      setTimeout(() => {
        if (this.pending.get(file.path) !== entry) return;
        this.pending.delete(file.path);
        this.changed();
      }, PENDING_MS);
    } catch (err) {
      if (this.pending.get(file.path) === entry) this.pending.delete(file.path);
      this.changed();
      this.notify(err instanceof StaleEdit
        ? `“${file.basename}” changed elsewhere: ${err.message}. Nothing was changed.`
        : err instanceof NotATask
          ? `“${file.basename}” is not a task any more. Nothing was changed.`
          : `Couldn't update “${file.basename}”: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  openMenu(at: { x: number; y: number }, link: string, sourcePath: string | undefined, seen: TaskFacts): void {
    this.menu(this.own, at, link, sourcePath, seen);
  }

  /** A chip's menu, for one side: its choices are that side's names, written that side's way. */
  private menu(side: ChipSide, at: { x: number; y: number }, link: string, sourcePath: string | undefined, seen: TaskFacts): void {
    const v = side.vault().vocabulary;
    const menu = new Menu();
    const tools = this.deps.tools?.() === true;
    const file = tools ? this.resolve(link, sourcePath) : null;
    if (file && this.deps.edit) {
      const edit = this.deps.edit;
      menu.addItem(item => item.setTitle('Edit task…').setIcon('pencil').onClick(() => edit(file)));
      menu.addSeparator();
    }
    const section = (field: string | null, title: string, values: readonly string[], fieldsFor: (value: string) => Record<string, string | null>) => {
      if (field === null || values.length === 0) return;
      const current = fieldText(seen.fields[field]);
      menu.addItem(item => item.setTitle(title).setIsLabel(true));
      for (const value of values) {
        menu.addItem(item => item
          .setTitle(value)
          .setChecked(value === current)
          .onClick(() => { if (value !== current) void this.change(side, link, sourcePath, fieldsFor(value), seen); }));
      }
      menu.addSeparator();
    };
    // The status alone, as a tick gives it: the writer adds or removes the completed day (#841).
    const statusField = v.taskStatusField;
    section(statusField, 'Status', this.statusChoices(v), value => ({ [statusField as string]: value }));
    const priorityField = v.priorityField;
    section(priorityField, 'Priority', this.priorityChoices(v), value => ({ [priorityField as string]: value }));
    if (tools) {
      // Obsidian's public menu has no submenus: a day item opens a second menu where the first was.
      const days = ([[v.dueField, 'Due day'], [v.scheduledField, 'Scheduled day']] as const).filter(([field]) => field !== null);
      for (const [field, title] of days) {
        menu.addItem(item => item.setTitle(`${title}…`).setIcon('calendar')
          .onClick(() => this.openDayMenu(side, at, field as string, title, link, sourcePath, seen)));
      }
      if (days.length > 0) menu.addSeparator();
    }
    menu.addItem(item => item.setTitle('Open note').setIcon('file-text')
      .onClick(() => { void this.app.workspace.openLinkText(link, sourcePath ?? '', false); }));
    if (tools) {
      menu.addItem(item => item.setTitle('Open in new tab').setIcon('file-plus')
        .onClick(() => { void this.app.workspace.openLinkText(link, sourcePath ?? '', true); }));
    }
    menu.showAtPosition(at);
  }

  /** The days to set `field` to: today, tomorrow, in a week, any day, and none when one is set. */
  private openDayMenu(
    side: ChipSide, at: { x: number; y: number }, field: string, title: string, link: string, sourcePath: string | undefined, seen: TaskFacts,
  ): void {
    const timeZone = side.vault().timeZone;
    const current = parseDayKey(seen.fields[field], calendarZone(timeZone));
    const set = (day: string | null) => { if (day !== current) void this.change(side, link, sourcePath, { [field]: day }, seen); };
    const menu = new Menu();
    menu.addItem(item => item.setTitle(title).setIsLabel(true));
    for (const choice of dayChoices(todayKey(timeZone))) {
      menu.addItem(item => item.setTitle(choice.title).setChecked(choice.day === current).onClick(() => set(choice.day)));
    }
    const pickDay = this.deps.pickDay;
    if (pickDay) {
      menu.addItem(item => item.setTitle('Pick a day…').onClick(() => {
        void pickDay(title, current).then((day) => { if (day !== null) set(day); });
      }));
    }
    if (current !== null) {
      menu.addSeparator();
      menu.addItem(item => item.setTitle('Clear').setIcon('x').onClick(() => set(null)));
    }
    menu.showAtPosition(at);
  }

  /** The vault map's statuses in its order (active, blocked, backlog, done, ignored), then any other
   *  value a task holds. */
  statusChoices(v: ViewVocabulary): string[] {
    const named = [...v.taskActiveStatuses, ...v.taskBlockedStatuses, ...v.taskBacklogStatuses, ...v.taskDoneStatuses, ...v.taskIgnoredStatuses];
    return [...new Set([...named, ...this.valuesInUse(v, v.taskStatusField)])].filter(value => value !== '');
  }

  /** The priorities tasks hold, lowest first (by priorityTone), unranked ones last. */
  priorityChoices(v: ViewVocabulary): string[] {
    const rank = (value: string) => TONE_ORDER.indexOf(priorityTone(value));
    return this.valuesInUse(v, v.priorityField).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }

  /** The values `field` holds across the vault's tasks, read from Obsidian's cache. */
  private valuesInUse(v: ViewVocabulary, field: string | null): string[] {
    if (field === null) return [];
    const values = new Set<string>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      const facts = this.factsOf(file);
      if (!isTask(facts, v)) continue;
      const value = fieldText(facts.fields[field]).trim();
      if (value !== '') values.add(value);
    }
    return [...values];
  }

  private notify(message: string): void {
    if (this.deps.notify) this.deps.notify(message);
    else new Notice(message);
  }
}

/** Frontmatter as it reads with an edit applied: a null removes the field. */
function withEdit(frontmatter: Record<string, unknown>, edit: Record<string, string | null>): Record<string, unknown> {
  const next = { ...frontmatter };
  for (const [field, value] of Object.entries(edit)) {
    if (value === null) delete next[field];
    else next[field] = value;
  }
  return next;
}
