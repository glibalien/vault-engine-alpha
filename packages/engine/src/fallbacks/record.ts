// Silent fallbacks the Engine meets (#757): a search provider passed over, a memory added without
// merging, a stored setting read as defaults. Kept in `fallback_events` (`upgradeToFallbackEvents`,
// where a row counts the fallbacks of one kind in at most `FALLBACK_COALESCE_MS` from its `first_at`);
// usage-report lists them and the Curator's journal reports them. `@vault/contract` owns the
// vocabulary, the grouping and the wording, which the Curator's own record shares.
import type Database from 'better-sqlite3';
import {
  FALLBACK_COALESCE_MS,
  FALLBACK_RETENTION_DAYS,
  cleanFailureDetail,
  groupFallbacks,
  type FallbackEvent,
  type FallbackGroup,
  type FallbackKindRow,
} from '@vault/contract';

/** Write one fallback: onto the open row of its kind, else a new row. Throws on a database error. */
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
  db: Database.Database, range: { since?: string | null; until?: string | null }, limit = 50,
): { groups: FallbackGroup[]; group_count: number } {
  const since = range.since ?? '';
  const until = range.until ?? '9999';
  const rows = db.prepare(
    `SELECT service, failed, reason, fallback, MAX(attention) AS attention, SUM(count) AS count,
            MIN(first_at) AS first_at, MAX(last_at) AS last_at,
            (SELECT d.detail FROM fallback_events d
             WHERE d.service = e.service AND d.failed = e.failed AND d.reason = e.reason AND d.fallback = e.fallback
               AND d.first_at >= ? AND d.first_at < ? AND d.detail IS NOT NULL
             ORDER BY d.last_at DESC, d.id DESC LIMIT 1) AS detail
     FROM fallback_events e WHERE e.first_at >= ? AND e.first_at < ?
     GROUP BY service, failed, reason, fallback`,
  ).all(since, until, since, until) as FallbackKindRow[];
  return groupFallbacks(rows, limit);
}

let warned = false;

/** Record one fallback, best-effort: recording never fails the work that fell back. */
export function recordFallback(db: Database.Database, event: FallbackEvent, now?: Date): void {
  try {
    writeFallbackEvent(db, event, now);
  } catch (err) {
    if (warned) return;
    warned = true;
    console.warn(`[fallbacks] could not record a fallback (${event.service}): ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The record's groups for a report, or null when it can't be read (a database without the
 *  table): a report never fails for it. */
export function readFallbacks(
  db: Database.Database, range: { since?: string | null; until?: string | null }, limit: number,
): { groups: FallbackGroup[]; group_count: number } | null {
  try {
    return readFallbackGroups(db, range, limit);
  } catch {
    return null;
  }
}
