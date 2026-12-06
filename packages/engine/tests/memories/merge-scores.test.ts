import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../helpers/db.js';
import { MemoryService } from '../../src/memories/service.js';
import { MergeScoreRecorder, MERGE_SCORE_CANDIDATES, type MergeScoresMode } from '../../src/memories/merge-scores.js';
import type { Embedder, PairScorer } from '../../src/search/embedder.js';
import type { ConsolidationInput, ConsolidationVerdict, MemoryConsolidator } from '../../src/mcp/tools/memory-consolidation.js';

// The #775 trial: scores are recorded beside merge decisions and change none of them.

const EV = { kind: 'conversation', ref: 'test#0' } as const;

/** A unit vector at cosine distance `distance` from the first axis, leaning toward `axis`. Two
 *  leaning toward different axes are at 1 - (1 - d1)(1 - d2) from each other, so memories can
 *  each sit in the merge band of a new one without being near-duplicates of each other. */
function vec(distance: number, axis = 1): Float32Array {
  const v = new Float32Array(256);
  const theta = Math.acos(1 - distance);
  v[0] = Math.cos(theta);
  v[axis] = Math.sin(theta);
  return v;
}

function fakeEmbedder(map: Record<string, Float32Array>): Embedder {
  return {
    isReady: () => true,
    async embedQuery(text: string) { return map[text] ?? vec(1); },
    async embedDocument(text: string) { return [map[text] ?? vec(1)]; },
  };
}

interface ScoreRow {
  kind: string; memory_id: number | null; candidate_id: number; distance: number; score: number;
  verdict: string | null; is_target: number | null; model: string;
}

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

function setup(options: {
  embeddings: Record<string, Float32Array>;
  verdict?: (input: ConsolidationInput) => ConsolidationVerdict;
  mode?: MergeScoresMode;
  scorer?: PairScorer['scorePairs'];
}) {
  db = createTestDb();
  const state = { mode: options.mode ?? 'record' as MergeScoresMode, scored: [] as Array<Array<readonly [string, string]>>, now: Date.parse('2026-12-06T12:00:00Z') };
  const scorer: PairScorer = {
    async scorePairs(pairs) {
      state.scored.push([...pairs]);
      if (options.scorer) return options.scorer(pairs);
      // A stand-in score that says which pair it was: the length of both texts.
      return pairs.map(([a, b]) => a.length + b.length);
    },
  };
  const recorder = new MergeScoreRecorder(db, scorer, () => state.mode, () => state.now);
  const consolidator: MemoryConsolidator = {
    async consolidate(input) { return options.verdict?.(input) ?? { operation: 'add', reason: 'distinct' }; },
  };
  const service = new MemoryService(db, { embedder: fakeEmbedder(options.embeddings), consolidator, mergeScores: recorder });
  const create = async (content: string) => {
    const { result } = await service.create({ evidence: EV, source: 'curator', scope: 'vault', content } as Parameters<MemoryService['create']>[0]);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.data;
  };
  const rows = () => db!.prepare('SELECT * FROM memory_merge_scores ORDER BY id').all() as ScoreRow[];
  return { db, service, recorder, create, rows, state };
}

describe('merge scores of create-memory (#775)', () => {
  it('records nothing while the setting is off, and never loads the scorer', async () => {
    const t = setup({ mode: 'off', embeddings: { 'Dana leads the Alpha rollout': vec(0), 'Dana runs the Alpha rollout': vec(0.1) } });
    await t.create('Dana leads the Alpha rollout');
    await t.create('Dana runs the Alpha rollout');
    await t.recorder.idle();
    expect(t.rows()).toEqual([]);
    expect(t.state.scored).toEqual([]);
  });

  it('scores each candidate the merge model judged, beside its verdict', async () => {
    const t = setup({
      embeddings: { 'Dana leads the Alpha rollout': vec(0), 'Lee joined the Alpha team': vec(0.2, 1), 'Dana runs the Alpha rollout': vec(0.1, 2) },
      verdict: (input) => input.content === 'Dana runs the Alpha rollout'
        ? { operation: 'update', target_id: input.candidates.find(c => c.content === 'Dana leads the Alpha rollout')!.id, reason: 'same fact, newer wording' }
        : { operation: 'add', reason: 'distinct' },
    });
    const first = await t.create('Dana leads the Alpha rollout');
    const second = await t.create('Lee joined the Alpha team');
    const third = await t.create('Dana runs the Alpha rollout');
    await t.recorder.idle();

    expect(second.operation).toBe('add');
    expect(third.operation).toBe('update');
    const rows = t.rows().map(r => ({ ...r, distance: Math.round(r.distance * 100) / 100 }));
    expect(rows.map(r => [r.memory_id, r.candidate_id, r.distance, r.verdict, r.is_target])).toEqual([
      // Lee's memory, judged against Dana's and kept.
      [second.id, first.id, 0.2, 'add', 0],
      // The update, judged against both; the verdict named Dana's.
      [third.id, first.id, 0.1, 'update', 1],
      [third.id, second.id, expect.any(Number), 'update', 0],
    ]);
    for (const r of rows) {
      expect(r.kind).toBe('create');
      expect(r.model).toBe('Xenova/bge-reranker-base');
    }
    // The score stored is the scorer's for that pair.
    expect(rows[1]!.score).toBe('Dana runs the Alpha rollout'.length + 'Dana leads the Alpha rollout'.length);
  });

  it('keeps no memory id for a noop, which writes none', async () => {
    const t = setup({
      embeddings: { 'Dana leads the Alpha rollout': vec(0), 'Dana is leading the Alpha rollout': vec(0.08) },
      verdict: (input) => ({ operation: 'noop', target_id: input.candidates[0]!.id, reason: 'already known' }),
    });
    const first = await t.create('Dana leads the Alpha rollout');
    const again = await t.create('Dana is leading the Alpha rollout');
    await t.recorder.idle();
    expect(again.operation).toBe('noop');
    expect(t.rows().map(r => [r.memory_id, r.candidate_id, r.verdict, r.is_target])).toEqual([[null, first.id, 'noop', 1]]);
  });

  it('scores the nearest candidates only, and the verdict\'s target wherever it is', async () => {
    const embeddings: Record<string, Float32Array> = { 'the new fact': vec(0) };
    const olds = Array.from({ length: MERGE_SCORE_CANDIDATES + 3 }, (_, i) => `old fact ${String(i).padStart(2, '0')}`);
    // Each old fact at its own distance from the new one, nearest first; far enough apart from
    // each other that each is added on its own.
    olds.forEach((text, i) => { embeddings[text] = vec(0.1 + i * 0.01, i + 1); });
    let target = -1;
    const t = setup({
      embeddings,
      verdict: (input) => {
        if (input.content !== 'the new fact') return { operation: 'add', reason: 'distinct' };
        target = input.candidates[input.candidates.length - 1]!.id;
        return { operation: 'contradict', target_id: target, reason: 'changed' };
      },
    });
    for (const text of olds) await t.create(text);
    await t.recorder.idle();
    const before = t.rows().length;
    const made = await t.create('the new fact');
    await t.recorder.idle();
    const rows = t.rows().slice(before);
    expect(made.operation).toBe('contradict');
    expect(rows).toHaveLength(MERGE_SCORE_CANDIDATES + 1);
    expect(rows.filter(r => r.is_target === 1).map(r => r.candidate_id)).toEqual([target]);
    expect(rows.every(r => r.memory_id === made.id)).toBe(true);
  });

  it('rests for an hour after a scoring failure, and the create is untouched', async () => {
    let fail = true;
    const t = setup({
      embeddings: {
        'Dana leads the Alpha rollout': vec(0), 'Dana runs the Alpha rollout': vec(0.1, 1),
        'Dana heads the Alpha rollout': vec(0.12, 2), 'Dana steers the Alpha rollout': vec(0.14, 3),
      },
      scorer: async (pairs) => { if (fail) throw new Error('model download failed'); return pairs.map(() => 1); },
    });
    await t.create('Dana leads the Alpha rollout');
    const made = await t.create('Dana runs the Alpha rollout');
    await t.recorder.idle();
    expect(made.operation).toBe('add');
    expect(t.rows()).toEqual([]);

    fail = false;
    await t.create('Dana heads the Alpha rollout');
    await t.recorder.idle();
    expect(t.rows()).toEqual([]);
    expect(t.state.scored).toHaveLength(1);

    t.state.now += 61 * 60 * 1000;
    const later = await t.create('Dana steers the Alpha rollout');
    await t.recorder.idle();
    expect(t.state.scored).toHaveLength(2);
    expect(t.rows().every(r => r.memory_id === later.id)).toBe(true);
    expect(t.rows()).toHaveLength(3);
  });

  it('a memory purged while its scores wait gets none written back (Codex, #799)', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const t = setup({
      embeddings: {
        'Dana leads the Alpha rollout': vec(0), 'Lee joined the Alpha team': vec(0.2, 1), 'Dana runs the Alpha rollout': vec(0.1, 2),
      },
      scorer: async (pairs) => { await gate; return pairs.map(() => 1); },
    });
    const first = await t.create('Dana leads the Alpha rollout');
    const second = await t.create('Lee joined the Alpha team');
    const third = await t.create('Dana runs the Alpha rollout');
    // Lee's job (against Dana's) is waiting on the scorer, and the third's behind it.
    const { result } = await t.service.delete({ id: first.id, purge: true, confirm: true } as Parameters<MemoryService['delete']>[0]);
    expect(result.ok).toBe(true);
    release();
    await t.recorder.idle();
    // Only the pair of two memories still there is kept.
    expect(t.rows().map(r => [r.memory_id, r.candidate_id])).toEqual([[third.id, second.id]]);
  });

  it('a purge deletes the scores naming the memory', async () => {
    const t = setup({ embeddings: { 'Dana leads the Alpha rollout': vec(0), 'Dana runs the Alpha rollout': vec(0.1) } });
    const first = await t.create('Dana leads the Alpha rollout');
    await t.create('Dana runs the Alpha rollout');
    await t.recorder.idle();
    expect(t.rows()).toHaveLength(1);
    const { result } = await t.service.delete({ id: first.id, purge: true, confirm: true } as Parameters<MemoryService['delete']>[0]);
    expect(result.ok).toBe(true);
    expect(t.rows()).toEqual([]);
  });
});

describe('merge scores of the near pairs (#775)', () => {
  it('scores each listed pair once, keyed low id then high as the Curator\'s ledger is', async () => {
    const t = setup({
      mode: 'off',
      embeddings: { 'Dana leads the Alpha rollout': vec(0), 'Dana runs the Alpha rollout': vec(0.1, 1), 'Lee joined the Alpha team': vec(0.25, 2) },
    });
    const a = await t.create('Dana leads the Alpha rollout');
    const b = await t.create('Dana runs the Alpha rollout');
    await t.create('Lee joined the Alpha team');
    t.state.mode = 'record';

    const listed = t.service.nearPairs({ near: 0.06, far: 0.35, limit: 200 });
    expect(listed.result.ok).toBe(true);
    t.service.nearPairs({ near: 0.06, far: 0.35, limit: 200 });
    await t.recorder.idle();

    const rows = t.rows();
    expect(rows.every(r => r.kind === 'near-pair' && r.verdict === null && r.is_target === null)).toBe(true);
    expect(rows.every(r => r.memory_id! < r.candidate_id)).toBe(true);
    const keys = rows.map(r => `${r.memory_id}-${r.candidate_id}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(`${a.id}-${b.id}`);
    // The second listing found every pair scored and asked the scorer for nothing.
    expect(t.state.scored).toHaveLength(1);
  });
});
