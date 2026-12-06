// Merge scores, a record-only trial (#775). The eval on production's merge history
// (2026-12-06) found a cross-encoder told duplicates from distinct pairs far better than the
// embedder's distance (AUC 0.876 against 0.743), on pairs the current model had surfaced. Owner's
// choice: before it decides anything, record its score beside each merge decision for about two
// weeks, then read them and propose a threshold; turning it on is a separate step.
//
// While the Engine setting `memoryMergeScores` is `record`, this scores (in the embedder's worker,
// `src/search/pair-scorer.ts`) and stores in `memory_merge_scores`:
// - each candidate create-memory's merge model judged, beside the model's verdict;
// - each pair list-memory-near-pairs lists, whose verdict the Curator keeps in its own
//   `reconcile_ledger` under the same ordered ids.
// It never changes a decision and never delays one: scoring runs after the caller has its answer,
// one job at a time, and a failure is logged and dropped.

import type Database from 'better-sqlite3';
import type { PairScorer } from '../search/embedder.js';
import { PAIR_SCORER_MODEL } from '../search/embedder-protocol.js';

export type MergeScoresMode = 'off' | 'record';

/** The most candidates of one create scored: the nearest, plus the verdict's target. */
export const MERGE_SCORE_CANDIDATES = 10;
/** The most near pairs scored from one listing; the rest wait for the next. */
export const MERGE_SCORE_NEAR_PAIRS = 200;
/** Jobs waiting beyond this are dropped: the trial must never build a backlog. */
const MAX_QUEUED = 50;
/** After a scoring failure (a model that won't download, say), score nothing for this long. */
const FAILURE_REST_MS = 60 * 60 * 1000;

export interface CreateMergeScore {
  /** The memory the create wrote; null for a noop, which writes none. */
  memoryId: number | null;
  content: string;
  /** The candidates the merge model judged, nearest first. */
  candidates: ReadonlyArray<{ id: number; content: string; distance: number }>;
  /** The merge model's operation. */
  verdict: string;
  targetId: number | null;
}

export interface NearPairMergeScore {
  a: { id: number; content: string };
  b: { id: number; content: string };
  distance: number;
}

interface Row {
  kind: 'create' | 'near-pair';
  memoryId: number | null;
  candidateId: number;
  distance: number;
  verdict: string | null;
  isTarget: number | null;
  pair: [string, string];
}

export class MergeScoreRecorder {
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;
  private restingUntil = 0;
  private stopped = false;

  constructor(
    private readonly db: Database.Database,
    private readonly scorer: PairScorer,
    private readonly mode: () => MergeScoresMode,
    private readonly now: () => number = Date.now,
  ) {}

  recordCreate(input: CreateMergeScore): void {
    if (!this.on() || input.candidates.length === 0) return;
    const chosen = input.candidates.slice(0, MERGE_SCORE_CANDIDATES);
    const target = input.targetId === null ? undefined : input.candidates.find((c) => c.id === input.targetId);
    if (target && !chosen.includes(target)) chosen.push(target);
    const rows: Row[] = chosen.map((c) => ({
      kind: 'create',
      memoryId: input.memoryId,
      candidateId: c.id,
      distance: c.distance,
      verdict: input.verdict,
      isTarget: c.id === input.targetId ? 1 : 0,
      pair: [input.content, c.content],
    }));
    this.enqueue(() => rows);
  }

  recordNearPairs(pairs: ReadonlyArray<NearPairMergeScore>): void {
    if (!this.on() || pairs.length === 0) return;
    // Read which are scored already when the job runs, so a listing made twice before the first
    // job finished scores each pair once.
    this.enqueue(() => {
      const scored = this.db.prepare(
        "SELECT 1 FROM memory_merge_scores WHERE kind = 'near-pair' AND memory_id = ? AND candidate_id = ?",
      );
      const rows: Row[] = [];
      for (const p of pairs) {
        const [low, high] = p.a.id < p.b.id ? [p.a, p.b] : [p.b, p.a];
        if (scored.get(low.id, high.id)) continue;
        rows.push({ kind: 'near-pair', memoryId: low.id, candidateId: high.id, distance: p.distance, verdict: null, isTarget: null, pair: [low.content, high.content] });
        if (rows.length >= MERGE_SCORE_NEAR_PAIRS) break;
      }
      return rows;
    });
  }

  /** Resolves once every job queued so far has finished; for tests. */
  idle(): Promise<void> {
    return this.tail;
  }

  /** At shutdown, before the embedder and the database close: waiting jobs are dropped. */
  stop(): void {
    this.stopped = true;
  }

  private on(): boolean {
    if (this.stopped) return false;
    try {
      return this.mode() === 'record' && this.now() >= this.restingUntil;
    } catch {
      return false;
    }
  }

  private enqueue(rowsOf: () => Row[]): void {
    if (this.queued >= MAX_QUEUED) {
      console.warn(`[merge-scores] ${this.queued} scoring jobs waiting; this one is dropped`);
      return;
    }
    this.queued++;
    this.tail = this.tail.then(async () => {
      try {
        if (!this.on()) return;
        const rows = rowsOf();
        if (rows.length === 0) return;
        const scores = await this.scorer.scorePairs(rows.map((r) => r.pair));
        this.write(rows, scores);
      } catch (error) {
        if (this.stopped) return;
        this.restingUntil = this.now() + FAILURE_REST_MS;
        console.warn(`[merge-scores] scoring failed, so nothing is scored for an hour: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.queued--;
      }
    });
  }

  private write(rows: Row[], scores: number[]): void {
    // A row is written only while both its memories exist: one purged while its job waited
    // must not get rows back, since a purge deletes them (Codex, #799). The check is in the
    // insert, so no purge can land between it and the write.
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO memory_merge_scores (kind, memory_id, candidate_id, distance, score, verdict, is_target, model, scored_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM memories WHERE id = ?)
         AND (? IS NULL OR EXISTS (SELECT 1 FROM memories WHERE id = ?))`,
    );
    const at = new Date(this.now()).toISOString();
    this.db.transaction(() => {
      rows.forEach((r, i) => {
        const score = scores[i];
        if (score === undefined || !Number.isFinite(score)) return;
        insert.run(r.kind, r.memoryId, r.candidateId, r.distance, score, r.verdict, r.isTarget, PAIR_SCORER_MODEL, at,
          r.candidateId, r.memoryId, r.memoryId);
      });
    })();
  }
}

/** Delete a memory's merge scores, both as the memory and as a candidate; for a purge. A database
 *  without the table (one opened before the upgrade ran) has none. */
export function deleteMergeScores(db: Database.Database, memoryId: number): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_merge_scores'").get();
  if (!exists) return;
  db.prepare('DELETE FROM memory_merge_scores WHERE memory_id = ? OR candidate_id = ?').run(memoryId, memoryId);
}
