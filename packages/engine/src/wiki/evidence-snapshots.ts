// src/wiki/evidence-snapshots.ts
//
// The parts behind each project evidence hash the Engine hands out (#781). A build stamps its home
// with the hash of the evidence it read (`wiki_evidence_hash`), and the status check compares that
// hash with the live one, so it knows *that* the evidence moved but not *what* moved. Keeping the
// parts the hash was computed from, keyed by the hash, lets a reader compare them with the live
// parts and name the notes, meetings and tasks that changed (`build-changes.ts`).
//
// A row is kept as long as a home is stamped with its hash, and for a week after it was last read
// otherwise: long enough for a build that read its evidence to stamp it. Keeping is best-effort:
// a database without the table, or a failed write, leaves the reader without a comparison, and
// the panel says only that notes have changed, as it did before.

import type Database from 'better-sqlite3';
import { evidencePartsHash, type EvidenceParts } from './evidence.js';

/** How long a row no home is stamped with is kept after it was last read. */
export const EVIDENCE_SNAPSHOT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The parts of a kept evidence hash, and when the Engine last handed it out. `keptAt` moves with
 *  every read of the same evidence, so it says how long to keep the row, never when a build was. */
export interface EvidenceSnapshot {
  readonly projectId: string;
  readonly parts: EvidenceParts;
  readonly keptAt: number;
}

/**
 * Keep `parts` as the evidence behind `hash` (when that hash was last read: `now`), and let go of
 * rows that no home is stamped with and that nobody has read for a week. Never throws.
 */
export function keepEvidenceSnapshot(
  db: Database.Database,
  projectId: string,
  hash: string,
  parts: EvidenceParts,
  now = Date.now(),
): void {
  try {
    db.transaction(() => {
      db.prepare(`
        INSERT INTO wiki_evidence_snapshots (evidence_hash, project_id, parts, kept_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(evidence_hash) DO UPDATE SET kept_at = MAX(kept_at, excluded.kept_at)
      `).run(hash, projectId, JSON.stringify(parts), now);
      db.prepare(`
        DELETE FROM wiki_evidence_snapshots
        WHERE kept_at < ?
          AND evidence_hash NOT IN (
            SELECT value_text FROM node_fields
            WHERE field_name = 'wiki_evidence_hash' AND value_text IS NOT NULL
          )
      `).run(now - EVIDENCE_SNAPSHOT_KEEP_MS);
    })();
  } catch (err) {
    console.warn(`[wiki-evidence] could not keep the evidence of project ${projectId}: ${message(err)}`);
  }
}

/** Whether the parts behind `hash` are kept. False when they aren't, or can't be read. */
export function hasEvidenceSnapshot(db: Database.Database, hash: string): boolean {
  try {
    return db.prepare('SELECT 1 FROM wiki_evidence_snapshots WHERE evidence_hash = ?').get(hash) !== undefined;
  } catch {
    return false;
  }
}

/**
 * The kept parts behind `hash`, or null when none are kept, the table is missing, or the stored
 * parts don't hash to `hash` (so a reader never compares against evidence the stamp isn't).
 */
export function readEvidenceSnapshot(db: Database.Database, hash: string): EvidenceSnapshot | null {
  let row: { project_id: string; parts: string; kept_at: number } | undefined;
  try {
    row = db.prepare('SELECT project_id, parts, kept_at FROM wiki_evidence_snapshots WHERE evidence_hash = ?').get(hash) as
      | { project_id: string; parts: string; kept_at: number }
      | undefined;
  } catch {
    return null;
  }
  if (!row) return null;
  let parts: EvidenceParts;
  try {
    parts = JSON.parse(row.parts) as EvidenceParts;
  } catch {
    return null;
  }
  if (evidencePartsHash(parts) !== hash) return null;
  return { projectId: row.project_id, parts, keptAt: row.kept_at };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
