import type Database from 'better-sqlite3';
import { statedTimesIn, yearsIn } from '@vault/contract';
import { markChangedBy, recordMemoryHistory, statedTimeOf, withStatedTime } from './service.js';

/**
 * Dates from the time a memory's own text states (#773). Owner's choice (2026-12-06): a free pass
 * over the text, no model. The memory sweep has long been told to put the year on a fact that may
 * have changed ("As of 2020, …"), so many memories say when in their wording; since #706 they are
 * dated by the note that mentioned them instead.
 *
 * A live memory is re-dated when its text names exactly one time after a preposition
 * (`statedTimesIn`: "As of 2020", "until early 2018", "joined in July 2013") and that period lies
 * wholly before its current date: `valid_at` becomes the period's first day and the metadata keeps
 * the wording (`true_since`) and the date it had (`noted_on`), as `create-memory`'s `true_since`
 * does. Several times are left alone, as is a period that reaches the memory's date ("in 2026" on a
 * memory dated 2026-08-18), and a memory already dated this way. Each change is kept in
 * `memory_history` (reason `dated-by-text`) and moves `updated_at`, as the note-date backfill does;
 * `undoStatedDates` puts back the date and metadata on the memories nothing has changed since.
 */

export const DATED_BY_TEXT = 'dated-by-text';
export const DATED_BY_TEXT_UNDONE = 'dated-by-text-undone';

export interface StatedDateBackfillResult {
  dry_run: boolean;
  from: 'text';
  /** Live memories read. */
  memories: number;
  /** Already dated by a time their source stated. */
  already_stated: number;
  /** Text naming no time. */
  no_time: number;
  /** Text naming more than one time: left alone. */
  ambiguous: number;
  /** A time whose period reaches the memory's date: left alone. */
  not_earlier: number;
  /** Memories whose date changes, or would in a preview. */
  redated: number;
  samples: Array<{ memory_id: number; content: string; stated: string; valid_at_before: string | null; valid_at_after: string }>;
}

export interface StatedDateUndoResult {
  dry_run: boolean;
  from: 'text';
  restored: number;
  changed_since: number;
  already_undone: number;
}

interface LiveRow { id: number; content: string; created_at: string; valid_at: string | null; metadata_json: string | null }

function metadataObject(json: string | null): Record<string, unknown> | null | 'unreadable' {
  if (json === null) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

export function backfillStatedDates(
  db: Database.Database,
  opts: { dryRun: boolean; samples?: number; changedBy?: string | undefined },
): StatedDateBackfillResult {
  const rows = db.prepare(
    'SELECT id, content, created_at, valid_at, metadata_json FROM memories WHERE expired_at IS NULL ORDER BY id',
  ).all() as LiveRow[];
  const wanted = opts.samples ?? 10;
  const result: StatedDateBackfillResult = {
    dry_run: opts.dryRun, from: 'text', memories: rows.length, already_stated: 0, no_time: 0, ambiguous: 0, not_earlier: 0, redated: 0, samples: [],
  };
  const plans: Array<{ row: LiveRow; validAt: string; metadataJson: string | null; metadata: Record<string, unknown> | null }> = [];
  for (const row of rows) {
    if (statedTimeOf(row.metadata_json) !== null) { result.already_stated++; continue; }
    const metadata = metadataObject(row.metadata_json);
    const times = statedTimesIn(row.content);
    // A memory whose metadata can't be read is left alone too: its stated time could not be kept.
    if (times.length === 0 || metadata === 'unreadable') { result.no_time++; continue; }
    const time = times[0]!;
    // Several times, or a range whose other end no preposition introduced ("from 2014 to 2018"):
    // any other year in the text makes it ambiguous (Codex, #801).
    if (times.length > 1 || yearsIn(row.content).some((year) => year !== Number(time.day.slice(0, 4)))) { result.ambiguous++; continue; }
    const notedOn = (row.valid_at ?? row.created_at).slice(0, 10);
    if (time.end > notedOn) { result.not_earlier++; continue; }
    const validAt = `${time.day}T00:00:00.000Z`;
    plans.push({ row, validAt, metadata, metadataJson: withStatedTime(row.metadata_json, { validAt, wording: time.wording, notedOn }) });
    if (result.samples.length < wanted) {
      const content = row.content.length > 200 ? `${row.content.slice(0, 199)}…` : row.content;
      result.samples.push({ memory_id: row.id, content, stated: time.wording, valid_at_before: row.valid_at, valid_at_after: validAt });
    }
  }
  result.redated = plans.length;

  if (!opts.dryRun && plans.length > 0) {
    const now = new Date().toISOString();
    const update = db.prepare('UPDATE memories SET valid_at = ?, metadata_json = ?, updated_at = ? WHERE id = ? AND expired_at IS NULL');
    db.transaction(() => {
      for (const { row, validAt, metadataJson, metadata } of plans) {
        if (update.run(validAt, metadataJson, now, row.id).changes === 0) continue;
        recordMemoryHistory(db, row.id, 'edited', DATED_BY_TEXT, { valid_at: row.valid_at, metadata }, now);
        if (opts.changedBy !== undefined) markChangedBy(db, row.id, opts.changedBy);
      }
    })();
  }
  return result;
}

/**
 * Put back the date and metadata the text pass replaced, on each memory whose latest change is the
 * pass's: its newest history row is the pass's and its `updated_at` is still that row's time.
 */
export function undoStatedDates(
  db: Database.Database,
  opts: { dryRun: boolean; changedBy?: string | undefined },
): StatedDateUndoResult {
  const rows = db.prepare(
    `SELECT h.memory_id, h.changed_at, h.reason, h.previous_json, m.updated_at
       FROM memory_history h JOIN memories m ON m.id = h.memory_id
      WHERE h.id = (SELECT max(h2.id) FROM memory_history h2 WHERE h2.memory_id = h.memory_id)
        AND h.memory_id IN (SELECT memory_id FROM memory_history WHERE reason = ?)
      ORDER BY h.memory_id`,
  ).all(DATED_BY_TEXT) as Array<{ memory_id: number; changed_at: string; reason: string | null; previous_json: string; updated_at: string }>;

  const plans: Array<{ id: number; validAt: string | null; metadata: Record<string, unknown> | null }> = [];
  let changedSince = 0;
  let alreadyUndone = 0;
  for (const row of rows) {
    if (row.reason === DATED_BY_TEXT_UNDONE) { alreadyUndone++; continue; }
    if (row.reason !== DATED_BY_TEXT || row.updated_at !== row.changed_at) { changedSince++; continue; }
    const previous = JSON.parse(row.previous_json) as { valid_at?: string | null; metadata?: Record<string, unknown> | null };
    plans.push({ id: row.memory_id, validAt: previous.valid_at ?? null, metadata: previous.metadata ?? null });
  }

  if (!opts.dryRun && plans.length > 0) {
    const now = new Date().toISOString();
    const current = db.prepare<[number], { valid_at: string | null; metadata_json: string | null }>('SELECT valid_at, metadata_json FROM memories WHERE id = ?');
    const update = db.prepare('UPDATE memories SET valid_at = ?, metadata_json = ?, updated_at = ? WHERE id = ?');
    db.transaction(() => {
      for (const plan of plans) {
        const before = current.get(plan.id);
        update.run(plan.validAt, plan.metadata === null ? null : JSON.stringify(plan.metadata), now, plan.id);
        recordMemoryHistory(db, plan.id, 'edited', DATED_BY_TEXT_UNDONE, {
          valid_at: before?.valid_at ?? null, metadata: before?.metadata_json ? JSON.parse(before.metadata_json) as unknown : null,
        }, now);
        if (opts.changedBy !== undefined) markChangedBy(db, plan.id, opts.changedBy);
      }
    })();
  }
  return { dry_run: opts.dryRun, from: 'text', restored: plans.length, changed_since: changedSince, already_undone: alreadyUndone };
}
