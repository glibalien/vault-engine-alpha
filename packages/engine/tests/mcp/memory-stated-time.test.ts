import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../helpers/db.js';
import { registerMemoriesTools } from '../../src/mcp/tools/memories.js';
import { MemoryService, insertMemoryRow, insertMemoryVector, markConsolidationPending, memoryRecencySql } from '../../src/memories/service.js';
import { ConsolidationReplay } from '../../src/memories/consolidation-replay.js';
import type { Embedder } from '../../src/search/embedder.js';
import type { ConsolidationInput, ConsolidationVerdict, MemoryConsolidator } from '../../src/mcp/tools/memory-consolidation.js';

// #773: a memory whose source places it in time is dated by that time, and keeps the wording.
// Fictional people and companies only (repository rule).

async function callTool(server: McpServer, name: string, args: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tool = (server as any)._registeredTools[name];
  const parsed = tool.inputSchema ? tool.inputSchema.parse(args) : args;
  const result = await tool.handler(parsed, {});
  return JSON.parse(result.content[0].text);
}

function vec(distance: number, axis = 1): Float32Array {
  const v = new Float32Array(256);
  const theta = Math.acos(1 - distance);
  v[0] = Math.cos(theta);
  v[axis] = Math.sin(theta);
  return v;
}

/** Warning codes, less the one every create without an embedder carries. */
const codes = (warnings: Array<{ code: string }>) => warnings.map(w => w.code).filter(c => c !== 'MEMORY_DEDUP_DEGRADED');

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

function setup(opts: { embeddings?: Record<string, Float32Array>; verdict?: (input: ConsolidationInput) => ConsolidationVerdict } = {}) {
  db = createTestDb();
  const embedder: Embedder | undefined = opts.embeddings ? {
    isReady: () => true,
    async embedQuery(text: string) { return opts.embeddings![text] ?? vec(1); },
    async embedDocument(text: string) { return [opts.embeddings![text] ?? vec(1)]; },
  } : undefined;
  const consolidator: MemoryConsolidator | undefined = opts.verdict ? { async consolidate(input) { return opts.verdict!(input); } } : undefined;
  const service = new MemoryService(db, { ...(embedder ? { embedder } : {}), ...(consolidator ? { consolidator } : {}) });
  const server = new McpServer({ name: 'test', version: '0' });
  registerMemoriesTools(server, service);
  const note = db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash) VALUES (?, ?, ?, ?, ?)');
  note.run('n2026', 'Meetings/Northwind call 2026-08-18.md', 'Northwind call 2026-08-18', '', 'h-n2026');
  const fromNote = (content: string, extra: Record<string, unknown> = {}) =>
    callTool(server, 'create-memory', { evidence: { kind: 'note', node_id: 'n2026', hash: 'h-n2026' }, source: 'curator', content, ...extra });
  const row = (id: number) => db!.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Record<string, string | null>;
  const metadata = (id: number) => JSON.parse(row(id).metadata_json ?? 'null') as Record<string, unknown> | null;
  return { server, service, fromNote, row, metadata };
}

describe('create-memory true_since (#773)', () => {
  it('dates a memory by the first day of the period its source states, keeping the wording and the noted day', async () => {
    const t = setup();
    const made = await t.fromNote('Avery worked in pre-sales at Northwind until early 2018.', { true_since: 'early 2018', metadata: { kept: 1 } });
    expect(made.ok).toBe(true);
    expect(t.row(made.data.id).valid_at).toBe('2018-01-01T00:00:00.000Z');
    expect(t.metadata(made.data.id)).toEqual({ kept: 1, true_since: 'early 2018', noted_on: '2026-08-18' });
    expect(codes(made.warnings)).toEqual([]);
  });

  it('keeps the note\'s date when the period reaches it, and warns on a time it can\'t read', async () => {
    const t = setup();
    const sameYear = await t.fromNote('Dana leads the Alpha rollout.', { true_since: '2026' });
    expect(t.row(sameYear.data.id).valid_at).toBe('2026-08-18T00:00:00.000Z');
    expect(t.metadata(sameYear.data.id)).toBeNull();
    const month = await t.fromNote('Dana joined Contoso.', { true_since: 'March 2026' });
    expect(t.row(month.data.id).valid_at).toBe('2026-03-01T00:00:00.000Z');
    const unread = await t.fromNote('Lee moved to Denver.', { true_since: 'a while back' });
    expect(t.row(unread.data.id).valid_at).toBe('2026-08-18T00:00:00.000Z');
    expect(codes(unread.warnings)).toEqual(['TRUE_SINCE_UNREAD']);
  });

  it('an update keeps the stated date it is given and drops one the old memory carried', async () => {
    const t = setup({
      embeddings: { 'Avery worked at Northwind until early 2018.': vec(0), 'Avery worked in pre-sales at Northwind until early 2018.': vec(0.1), 'Avery worked at Northwind, in pre-sales.': vec(0.12, 2) },
      verdict: (input) => input.candidates.length > 0
        ? { operation: 'update', target_id: input.candidates[0]!.id, reason: 'says more' }
        : { operation: 'add', reason: 'new' },
    });
    const first = await t.fromNote('Avery worked at Northwind until early 2018.', { true_since: 'early 2018', metadata: { kept: 1 } });
    const second = await t.fromNote('Avery worked in pre-sales at Northwind until early 2018.', { true_since: 'early 2018' });
    expect(second.data.operation).toBe('update');
    expect(t.row(second.data.id).valid_at).toBe('2018-01-01T00:00:00.000Z');
    // The old memory's other metadata is kept, as an update kept it before (Codex, #801).
    expect(t.metadata(second.data.id)).toEqual({ kept: 1, true_since: 'early 2018', noted_on: '2026-08-18' });
    // A version with no stated time of its own is dated by its note and carries none.
    const third = await t.fromNote('Avery worked at Northwind, in pre-sales.');
    expect(third.data.operation).toBe('update');
    expect(t.row(third.data.id).valid_at).toBe('2026-08-18T00:00:00.000Z');
    expect(t.metadata(third.data.id)).toEqual({ kept: 1 });
    expect(first.data.id).not.toBe(second.data.id);
  });

  it('update-memory with new text drops the old text\'s stated time', async () => {
    const t = setup();
    const made = await t.fromNote('Avery worked at Northwind until early 2018.', { true_since: 'early 2018', metadata: { kept: 1 } });
    const updated = await callTool(t.server, 'update-memory', { id: made.data.id, content: 'Avery worked at Northwind.', evidence: { kind: 'conversation', ref: 'c#1' } });
    expect(updated.error ?? null).toBeNull();
    expect(t.metadata(updated.data.id)).toEqual({ kept: 1 });
  });
});

describe('newest first is when the vault last heard a memory (#773; owner, 2026-12-06)', () => {
  it('lists a memory dated by a time its source states by the day it was noted', async () => {
    const t = setup();
    db!.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash) VALUES (?, ?, ?, ?, ?)')
      .run('n2021', 'Meetings/Kickoff 2021-03-04.md', 'Kickoff 2021-03-04', '', 'h-n2021');
    const older = await callTool(t.server, 'create-memory', { evidence: { kind: 'note', node_id: 'n2021', hash: 'h-n2021' }, source: 'curator', content: 'Dana leads the Alpha rollout.' });
    const stated = await t.fromNote('Lee has led the partner team since early 2021.', { true_since: 'early 2021' });
    expect(t.row(stated.data.id).valid_at).toBe('2021-01-01T00:00:00.000Z');
    const listed = await callTool(t.server, 'list-memories', {});
    expect(listed.data.memories.map((m: { id: number }) => m.id)).toEqual([stated.data.id, older.data.id]);
    // The order's SQL reads malformed metadata as none rather than failing the query.
    db!.prepare("UPDATE memories SET metadata_json = '{not json' WHERE id = ?").run(older.data.id);
    const recency = db!.prepare(`SELECT ${memoryRecencySql('')} AS r FROM memories WHERE id = ?`).get(older.data.id) as { r: string };
    expect(recency.r).toBe(t.row(older.data.id).valid_at);
  });
});

describe('memories bearing on a note keep the noted-day order (Codex, #801)', () => {
  it('orders get-node\'s memories by the day each was noted', async () => {
    const t = setup();
    db!.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash) VALUES (?, ?, ?, ?, ?)')
      .run('n2024', 'Meetings/Review 2024-05-01.md', 'Review 2024-05-01', '', 'h-n2024');
    const older = await callTool(t.server, 'create-memory', {
      evidence: { kind: 'note', node_id: 'n2024', hash: 'h-n2024' }, source: 'curator', scope: 'node', node_id: 'n2026', content: 'Dana reviews the Alpha budget.' });
    const stated = await t.fromNote('Lee has led the partner team since early 2021.', { true_since: 'early 2021' });
    const { memoriesBearingOn } = await import('../../src/memories/bearing.js');
    const bearing = memoriesBearingOn(t.service, 'n2026');
    expect(bearing.memories.map(m => m.id)).toEqual([stated.data.id, older.data.id]);
  });
});

describe('the consolidation replay keeps a stated date written while its model call ran (Codex, #801)', () => {
  it('reads the stated time in the transaction that would apply the verdict\'s date', async () => {
    let replayed = 0;
    const t = setup({
      embeddings: {},
      // The text backfill lands while the call is out; the verdict then brings a date of its own.
      verdict: () => {
        db!.prepare("UPDATE memories SET valid_at = '2018-01-01T00:00:00.000Z', metadata_json = ? WHERE id = ?")
          .run(JSON.stringify({ true_since: 'early 2018', noted_on: '2026-08-18' }), replayed);
        return { operation: 'add', reason: 'distinct', valid_at: '2026-05-05T00:00:00.000Z' };
      },
    });
    const now = '2026-09-01T00:00:00.000Z';
    const base = { source: 'curator', scope: 'vault', node_id: null, category: null, metadata_json: null, created_at: now, updated_at: now, valid_at: now };
    const older = insertMemoryRow(db!, { ...base, content: 'older', evidence_kind: 'conversation', evidence_node_id: null, evidence_hash: null, evidence_ref: 'c#1' });
    insertMemoryVector(db!, older, vec(0));
    replayed = insertMemoryRow(db!, { ...base, content: 'Avery worked at Northwind until early 2018.', evidence_kind: 'conversation', evidence_node_id: null, evidence_hash: null, evidence_ref: 'c#2' });
    insertMemoryVector(db!, replayed, vec(0.2));
    markConsolidationPending(db!, replayed, 'test', now);
    const replay = ConsolidationReplay.for(t.service);
    await callTool(t.server, 'replay-memory-consolidation', { action: 'start', dry_run: false });
    await replay.settled();
    expect(t.row(replayed).valid_at).toBe('2018-01-01T00:00:00.000Z');
    expect(t.metadata(replayed)).toMatchObject({ true_since: 'early 2018' });
  });
});

describe('backfill-memory-dates from text (#773)', () => {
  it('dates a memory by the one time its text states, leaves the rest, and undoes', async () => {
    const t = setup();
    const ended = await t.fromNote('Avery worked in pre-sales at Northwind until early 2018.');
    const asOf = await t.fromNote('As of 2020, the team tracked its work in Trello.', { metadata: { kept: 1 } });
    const two = await t.fromNote('Lee worked at Contoso from 2014 until 2018.');
    // A range whose other end no preposition introduces names another year (Codex, #801).
    const range = await t.fromNote('Dana worked at Fabrikam from 2014 to 2018.');
    const sameYear = await t.fromNote('In 2026 Dana leads the Alpha rollout.');
    const none = await t.fromNote('Dana prefers short agendas.');
    const count = await t.fromNote('Northwind runs its software in 2000 branches.');

    const preview = await callTool(t.server, 'backfill-memory-dates', { from: 'text' });
    expect(preview.data).toMatchObject({ dry_run: true, from: 'text', memories: 7, redated: 2, ambiguous: 2, not_earlier: 1, no_time: 2 });
    expect(preview.data.samples.map((s: { memory_id: number; stated: string }) => [s.memory_id, s.stated])).toEqual([[ended.data.id, 'early 2018'], [asOf.data.id, '2020']]);
    expect(t.row(ended.data.id).valid_at).toBe('2026-08-18T00:00:00.000Z');

    const written = await callTool(t.server, 'backfill-memory-dates', { from: 'text', dry_run: false });
    expect(written.data.redated).toBe(2);
    expect(t.row(ended.data.id).valid_at).toBe('2018-01-01T00:00:00.000Z');
    expect(t.metadata(asOf.data.id)).toEqual({ kept: 1, true_since: '2020', noted_on: '2026-08-18' });
    for (const id of [two.data.id, range.data.id, sameYear.data.id, none.data.id, count.data.id]) expect(t.row(id).valid_at).toBe('2026-08-18T00:00:00.000Z');

    // A second pass finds them dated already.
    const again = await callTool(t.server, 'backfill-memory-dates', { from: 'text' });
    expect(again.data).toMatchObject({ redated: 0, already_stated: 2 });

    const undone = await callTool(t.server, 'backfill-memory-dates', { from: 'text', undo: true, dry_run: false });
    expect(undone.data).toMatchObject({ restored: 2, changed_since: 0 });
    expect(t.row(ended.data.id).valid_at).toBe('2026-08-18T00:00:00.000Z');
    expect(t.metadata(ended.data.id)).toBeNull();
    expect(t.metadata(asOf.data.id)).toEqual({ kept: 1 });
  });
});
