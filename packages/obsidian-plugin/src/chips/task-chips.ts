import { getLinkpath, Menu, Notice, type App, type TFile } from 'obsidian';
import { fieldText, isTask, priorityTone, type PriorityTone, type TaskChipSource, type TaskFacts, type ViewVocabulary } from '@vault/viz-ui';
import { noteTypes } from '../engine/type-key.js';

/**
 * The task chips' source in Obsidian (#564), shared by chat, Boards and notes so a tick anywhere
 * moves every chip for that task.
 *
 * It reads what Obsidian has: the note a link resolves to (as clicking the link would open it) and
 * that note's frontmatter, its types under Engine's type key. It writes there too, with
 * `processFrontMatter`, as task plugins do: a tick works offline, and Engine indexes the edit like
 * any other (the owner's call, 2026-12-12). The write checks the file first: when a field already
 * holds a value the chip didn't show (changed elsewhere), nothing is written.
 */

export interface TaskChipDeps {
  /** The vault map's names and the configured zone, as last known. */
  vault(): { vocabulary: ViewVocabulary; timeZone: string | null };
  /** The frontmatter key Engine keeps a note's types in. */
  typeKey(): string;
  /** Report a failed edit. Default: an Obsidian notice. */
  notify?(message: string): void;
}

/** How long an edit's value is shown before Obsidian has read the file back, at most. */
const PENDING_MS = 3_000;

const TONE_ORDER: readonly PriorityTone[] = ['low', 'normal', 'high', 'urgent', 'other'];

class StaleEdit extends Error {
  constructor(readonly field: string, readonly now: string) { super(`${field} is now “${now}”`); }
}

export class ObsidianTaskChips implements TaskChipSource {
  private n = 0;
  private readonly listeners = new Set<() => void>();
  /** Edits on their way, by file: shown at once, until Obsidian's cache has the file again. */
  private readonly pending = new Map<string, { fields: Record<string, string>; written: boolean }>();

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

  /** The note a link opens: Obsidian's own resolution, a heading or block part dropped. */
  resolve(link: string, sourcePath = ''): TFile | null {
    return this.app.metadataCache.getFirstLinkpathDest(getLinkpath(link), sourcePath);
  }

  facts(link: string, sourcePath?: string): TaskFacts | null {
    const file = this.resolve(link, sourcePath);
    return file ? this.factsOf(file) : null;
  }

  private factsOf(file: TFile): TaskFacts {
    const frontmatter = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    const pending = this.pending.get(file.path);
    return {
      types: noteTypes(frontmatter[this.deps.typeKey()]),
      fields: pending ? { ...frontmatter, ...pending.fields } : frontmatter,
    };
  }

  async setFields(link: string, sourcePath: string | undefined, fields: Record<string, string>, seen: TaskFacts): Promise<void> {
    const file = this.resolve(link, sourcePath);
    if (!file) { this.notify(`Couldn't find “${link}” to update it.`); return; }
    const entry = { fields, written: false };
    this.pending.set(file.path, entry);
    this.changed();
    try {
      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        // The file as it is now, not as the chip last saw it: a value changed elsewhere stays.
        for (const [field, value] of Object.entries(fields)) {
          const now = fieldText(frontmatter[field]);
          if (now !== fieldText(seen.fields[field]) && now !== value) throw new StaleEdit(field, now);
        }
        Object.assign(frontmatter, fields);
      });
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
        : `Couldn't update “${file.basename}”: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  openMenu(at: { x: number; y: number }, link: string, sourcePath: string | undefined, seen: TaskFacts): void {
    const v = this.vocabulary();
    const menu = new Menu();
    const section = (field: string | null, title: string, values: readonly string[]) => {
      if (field === null || values.length === 0) return;
      const current = fieldText(seen.fields[field]);
      menu.addItem(item => item.setTitle(title).setIsLabel(true));
      for (const value of values) {
        menu.addItem(item => item
          .setTitle(value)
          .setChecked(value === current)
          .onClick(() => { if (value !== current) void this.setFields(link, sourcePath, { [field]: value }, seen); }));
      }
      menu.addSeparator();
    };
    section(v.taskStatusField, 'Status', this.statusChoices(v));
    section(v.priorityField, 'Priority', this.priorityChoices(v));
    menu.addItem(item => item.setTitle('Open note').setIcon('file-text')
      .onClick(() => { void this.app.workspace.openLinkText(link, sourcePath ?? '', false); }));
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
