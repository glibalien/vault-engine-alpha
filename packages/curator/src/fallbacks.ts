// Silent fallbacks (#757): a wiki built without its memories or its related-note leads, a model
// setting that matched no enabled model. The Curator records its own in the `fallback_events`
// table of its database (migration 43), the table the Engine keeps for its own; `@vault/contract`
// owns the vocabulary, the grouping and the wording both use. The journal and curator-status show
// both records.
import type Database from 'better-sqlite3';
import {
  FALLBACK_COALESCE_MS,
  FALLBACK_RETENTION_DAYS,
  classifyFailure,
  cleanFailureDetail,
  groupFallbacks,
  settledUntil,
  type FallbackEvent,
  type FallbackGroup,
  type FallbackKindRow,
} from '@vault/contract';
import type { Engine } from './engine.js';

/** Write one fallback: onto the open row of its kind (one that began within
 *  `FALLBACK_COALESCE_MS`), else a new row. Throws on a database error. The Engine's
 *  `writeFallbackEvent` is the same. */
export function writeFallbackEvent(db: Database.Database, event: FallbackEvent, now: Date = new Date()): void {
  const at = now.toISOString();
  const windowStart = new Date(now.getTime() - FALLBACK_COALESCE_MS).toISOString();
  const detail = event.detail ? cleanFailureDetail(event.detail) : null;
  const attention = event.attention ? 1 : 0;
  const open = db.prepare(
    `SELECT id FROM fallback_events
     WHERE service = ? AND failed = ? AND fallback = ? AND reason = ? AND first_at >= ?
     ORDER BY id DESC LIMIT 1`,
  ).get(event.service, event.failed, event.fallback, event.reason, windowStart) as { id: number } | undefined;
  if (open) {
    db.prepare(
      `UPDATE fallback_events SET count = count + 1, last_at = ?, attention = MAX(attention, ?),
         detail = COALESCE(?, detail) WHERE id = ?`,
    ).run(at, attention, detail, open.id);
    return;
  }
  const inserted = db.prepare(
    `INSERT INTO fallback_events (service, failed, fallback, reason, attention, count, first_at, last_at, detail)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).run(event.service, event.failed, event.fallback, event.reason, attention, at, at, detail);
  if (Number(inserted.lastInsertRowid) % 200 === 0) {
    const before = new Date(now.getTime() - FALLBACK_RETENTION_DAYS * 86_400_000).toISOString();
    db.prepare('DELETE FROM fallback_events WHERE first_at < ?').run(before);
  }
}

/** The record's fallbacks whose rows began in [since, until), as groups. Throws on a database error. */
export function readFallbackGroups(
  db: Database.Database, range: { since: string; until: string }, limit: number,
): { groups: FallbackGroup[]; group_count: number } {
  const rows = db.prepare(
    `SELECT service, failed, reason, fallback, MAX(attention) AS attention, SUM(count) AS count,
            MIN(first_at) AS first_at, MAX(last_at) AS last_at,
            (SELECT d.detail FROM fallback_events d
             WHERE d.service = e.service AND d.failed = e.failed AND d.reason = e.reason AND d.fallback = e.fallback
               AND d.first_at >= ? AND d.first_at < ? AND d.detail IS NOT NULL
             ORDER BY d.last_at DESC, d.id DESC LIMIT 1) AS detail
     FROM fallback_events e WHERE e.first_at >= ? AND e.first_at < ?
     GROUP BY service, failed, reason, fallback`,
  ).all(range.since, range.until, range.since, range.until) as FallbackKindRow[];
  return groupFallbacks(rows, limit);
}

/** The Curator database fallbacks are recorded in, installed at startup by the server and the CLI.
 *  Module-level, as the paths that fall back (settings resolution, evidence reads) have no handle
 *  on it, and recording is best-effort observability like their log lines. */
let store: Database.Database | null = null;
let warned = false;

export function installFallbackStore(db: Database.Database | null): void {
  store = db;
}

/** Record one fallback, best-effort: recording never fails the work that fell back. No store
 *  installed (a test, a script) records nothing. */
export function recordFallback(event: FallbackEvent, now?: Date): void {
  if (!store) return;
  try {
    writeFallbackEvent(store, event, now);
  } catch (err) {
    if (warned) return;
    warned = true;
    console.warn(`[curator] could not record a fallback (${event.service}): ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A wiki built without what a read failed to fetch: its memories, or its home's related-note
 *  leads. The read goes to the Engine, so a key is never the problem here. */
export function recordWikiReadFallback(
  service: 'wiki-memories' | 'wiki-gap-fill', wikiTitle: string, fallback: string, err: unknown,
): void {
  const message = err instanceof Error ? err.message : String(err);
  recordFallback({ service, failed: `"${wikiTitle}"`, fallback, ...classifyFailure(message, { paid: false }), detail: message });
}

/** A dossier that carried on without what an Engine read failed to fetch (#770): what recent web
 *  searches cost (its dry run's estimate), a company's aliases (its web results), or whether its
 *  links name notes the vault has. The reads go to the Engine, so a key is never the problem. */
export function recordDossierReadFallback(
  service: 'dossier-search-cost' | 'dossier-aliases' | 'dossier-links', failed: string, fallback: string, err: unknown,
): void {
  const message = err instanceof Error ? err.message : String(err);
  recordFallback({ service, failed, fallback, ...classifyFailure(message, { paid: false }), detail: message });
}

export type FallbackSource = 'curator' | 'engine';
export type SourcedFallbackGroup = FallbackGroup & { source: FallbackSource };

/** How the Engine's record was read: `not_reported` is an Engine from before #757. */
export type EngineFallbackRead = 'read' | 'not_reported' | 'unavailable';

export interface FallbackRange { since: string; until: string }

/** Most groups curator-status shows from each record; `omitted_groups` counts the rest. */
export const STATUS_GROUPS_LIMIT = 50;

/** The Curator's own groups in a range, all of them unless `limit` says otherwise, with how many
 *  were left out; none when the table can't be read. */
export function curatorFallbacks(
  db: Database.Database, range: FallbackRange, limit = Number.MAX_SAFE_INTEGER,
): { groups: SourcedFallbackGroup[]; omitted: number } {
  try {
    const read = readFallbackGroups(db, range, limit);
    return { groups: read.groups.map((group) => ({ ...group, source: 'curator' as const })), omitted: read.group_count - read.groups.length };
  } catch {
    return { groups: [], omitted: 0 };
  }
}

/** The Engine's groups in a range, through usage-report, which sends at most 50: `omitted` is
 *  how many more it has (Codex, #768: a journal entry must not pass over them in silence). */
export async function engineFallbacks(
  engine: Pick<Engine, 'usageReport'>, range: FallbackRange,
): Promise<{ read: EngineFallbackRead; groups: SourcedFallbackGroup[]; omitted: number; error?: string }> {
  try {
    const { data } = await engine.usageReport({ since: range.since, until: range.until, include_fallbacks: true, limit: 1 });
    if (!Array.isArray(data.fallbacks)) return { read: 'not_reported', groups: [], omitted: 0 };
    const omitted = Math.max(0, (data.fallback_group_count ?? data.fallbacks.length) - data.fallbacks.length);
    return { read: 'read', groups: data.fallbacks.map((group) => ({ ...group, source: 'engine' as const })), omitted };
  } catch (err) {
    return { read: 'unavailable', groups: [], omitted: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Both records' groups, the ones needing attention first, then the most frequent. */
export function mergeFallbacks(...lists: SourcedFallbackGroup[][]): SourcedFallbackGroup[] {
  return lists.flat().sort((a, b) => Number(b.attention) - Number(a.attention) || b.count - a.count
    || a.service.localeCompare(b.service) || a.failed.localeCompare(b.failed));
}

// ---- what the journal has reported ------------------------------------------------------------

/** How far back a journal entry looks when it has reported nothing yet, or reported long ago
 *  (the journal was off): a day, and never more than a week. */
const FIRST_LOOK_MS = 24 * 3_600_000;
const LONGEST_LOOK_MS = 7 * 24 * 3_600_000;

/** Where the next journal entry starts reading each record. */
export function journalFallbackStart(db: Database.Database, source: FallbackSource, now: Date): string {
  let row: { through: string } | undefined;
  try {
    row = db.prepare('SELECT through FROM fallback_journal_marks WHERE source = ?').get(source) as { through: string } | undefined;
  } catch {
    row = undefined;
  }
  const oldest = new Date(now.getTime() - LONGEST_LOOK_MS).toISOString();
  if (!row) return new Date(now.getTime() - FIRST_LOOK_MS).toISOString();
  return row.through < oldest ? oldest : row.through;
}

/** Note that an entry reported a record up to `through`. Best-effort. */
export function markJournalFallbacks(db: Database.Database, source: FallbackSource, through: string): void {
  try {
    db.prepare(
      `INSERT INTO fallback_journal_marks (source, through) VALUES (?, ?)
       ON CONFLICT(source) DO UPDATE SET through = excluded.through`,
    ).run(source, through);
  } catch (err) {
    console.warn(`[curator] journal: could not note the fallbacks reported: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** What a journal entry reports: both records' fallbacks since that record was last reported,
 *  up to a settled end (`settledUntil`), so consecutive entries report each fallback once. Every
 *  group of the Curator's own; the Engine's as usage-report sends them, with `engineOmitted` the
 *  groups past its cap, which the entry counts rather than drops. */
export interface JournalFallbacks {
  groups: SourcedFallbackGroup[];
  until: string;
  engineRead: EngineFallbackRead;
  engineError: string | null;
  engineOmitted: number;
}

export async function journalFallbacks(
  db: Database.Database, engine: Pick<Engine, 'usageReport'>, now: Date,
): Promise<JournalFallbacks> {
  const until = settledUntil(now);
  const local = curatorFallbacks(db, { since: journalFallbackStart(db, 'curator', now), until });
  const remote = await engineFallbacks(engine, { since: journalFallbackStart(db, 'engine', now), until });
  return {
    groups: mergeFallbacks(local.groups, remote.groups), until,
    engineRead: remote.read, engineError: remote.error ?? null, engineOmitted: remote.omitted,
  };
}

/** After the entry is written: the Curator's record is reported up to the end, and the Engine's
 *  too unless it could not be read, so its fallbacks wait for the next entry. */
export function markJournalFallbacksReported(db: Database.Database, reported: JournalFallbacks): void {
  markJournalFallbacks(db, 'curator', reported.until);
  if (reported.engineRead !== 'unavailable') markJournalFallbacks(db, 'engine', reported.until);
}
