import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { setStoredSettings } from '../../src/settings/store.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { createTempVault } from '../helpers/vault.js';
import { registerCreateNode } from '../../src/mcp/tools/create-node.js';
import { registerBatchMutate } from '../../src/mcp/tools/batch-mutate.js';
import { registerUpdateNode } from '../../src/mcp/tools/update-node.js';

// #841: a task's completed day follows its status on every tool write, with no help from the
// caller, so an AI caller, a board and a chat all get what a tick in Obsidian gets.

let db: Database.Database;
let vaultPath: string;
let cleanup: () => void;
let writeLock: WriteLockManager;

interface Answer {
  ok: boolean;
  data: Record<string, any>;
  error?: { code: string; message: string };
}
type Handler = (args: Record<string, unknown>) => Promise<Answer>;

function handlerOf(register: (server: McpServer) => void): Handler {
  let captured!: (args: Record<string, unknown>) => Promise<unknown>;
  register({ tool: (_n: string, _d: string, _s: unknown, h: (...a: unknown[]) => unknown) => { captured = args => h(args, {}) as Promise<unknown>; } } as unknown as McpServer);
  return async args => JSON.parse(((await captured(args)) as { content: Array<{ text: string }> }).content[0]!.text) as Answer;
}
const stored = (nodeId: string): Record<string, string | null> => Object.fromEntries(
  (db.prepare('SELECT field_name, COALESCE(value_date, value_text, value_json) AS value FROM node_fields WHERE node_id = ? ORDER BY field_name').all(nodeId) as Array<{ field_name: string; value: string | null }>)
    .map(row => [row.field_name, row.value]));
const file = (path: string): string => readFileSync(join(vaultPath, path), 'utf8');

let create: Handler;
let update: Handler;
let batch: Handler;
const make = async (title: string, types: string[], fields: Record<string, unknown> = {}): Promise<{ id: string; path: string }> => {
  const made = await create({ title, types, fields });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  return { id: made.data.node_id, path: made.data.file_path };
};

beforeEach(() => {
  // 23:30 UTC on the 13th: the 13th in New York, which is the zone this vault takes days in.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-13T23:30:00Z'));
  ({ vaultPath, cleanup } = createTempVault());
  db = createTestDb();
  writeLock = new WriteLockManager();
  createGlobalField(db, { name: 'status', field_type: 'enum', enum_values: ['open', 'done', 'dropped'] });
  createGlobalField(db, { name: 'completedDate', field_type: 'date' });
  createGlobalField(db, { name: 'priority', field_type: 'string' });
  createSchemaDefinition(db, { name: 'task', field_claims: ['status', 'completedDate', 'priority'].map(field => ({ field })) });
  createSchemaDefinition(db, { name: 'project', field_claims: [{ field: 'status' }] });
  setStoredSettings(db, 'curator', { tz: 'America/New_York' });
  setStoredSettings(db, 'vault', { taskCompletedField: 'completedDate' });
  create = handlerOf(server => registerCreateNode(server, db, writeLock, vaultPath));
  update = handlerOf(server => registerUpdateNode(server, db, writeLock, vaultPath));
  batch = handlerOf(server => registerBatchMutate(server, db, writeLock, vaultPath));
});

afterEach(() => {
  db.close();
  cleanup();
  vi.useRealTimers();
});

describe('update-node keeps a task\'s completed day (#841)', () => {
  it('a task set to done gets today, in the owner\'s time zone, with no help from the caller', async () => {
    const task = await make('Call the buyer', ['task'], { status: 'open' });
    const done = await update({ node_id: task.id, set_fields: { status: 'done' } });
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(stored(task.id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
    expect(file(task.path)).toContain('completedDate: 2026-12-13');
  });

  it('a task set back to open loses the day; one that holds none is left alone', async () => {
    const task = await make('Call the buyer', ['task'], { status: 'done', completedDate: '2026-12-01' });
    expect((await update({ node_id: task.id, set_fields: { status: 'open' } })).ok).toBe(true);
    expect(stored(task.id)).toEqual({ status: 'open' });
    expect(file(task.path)).not.toContain('2026-12-01');
    expect((await update({ node_id: task.id, set_fields: { status: 'dropped' } })).ok).toBe(true);
    expect(stored(task.id)).toEqual({ status: 'dropped' });
  });

  it('a dry run shows the day the write would set, and writes nothing', async () => {
    const task = await make('Call the buyer', ['task'], { status: 'open' });
    const preview = await update({ node_id: task.id, set_fields: { status: 'done' }, dry_run: true });
    expect(preview.ok).toBe(true);
    expect(JSON.stringify(preview.data)).toContain('2026-12-13');
    expect(stored(task.id)).toEqual({ status: 'open' });
  });

  it('a value the caller gives for the day stands, a null included', async () => {
    const backfilled = await make('An old task', ['task'], { status: 'open' });
    await update({ node_id: backfilled.id, set_fields: { status: 'done', completedDate: '2024-03-04' } });
    expect(stored(backfilled.id)).toEqual({ status: 'done', completedDate: '2024-03-04' });
    const undated = await make('Another', ['task'], { status: 'open' });
    await update({ node_id: undated.id, set_fields: { status: 'done', completedDate: null } });
    expect(stored(undated.id)).toEqual({ status: 'done' });
    // Kept as history on the way out, because the caller said so.
    await update({ node_id: backfilled.id, set_fields: { status: 'open', completedDate: '2024-03-04' } });
    expect(stored(backfilled.id)).toEqual({ status: 'open', completedDate: '2024-03-04' });
  });

  it('judges the status as it is stored: an enum takes DONE for done', async () => {
    const task = await make('Call the buyer', ['task'], { status: 'open' });
    expect((await update({ node_id: task.id, set_fields: { status: 'DONE' } })).ok).toBe(true);
    expect(stored(task.id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
    // On a task done already, DONE is no change of status: the day it was completed stays.
    const old = await make('Done before', ['task'], { status: 'done', completedDate: '2026-12-01' });
    expect((await update({ node_id: old.id, set_fields: { status: 'DONE' } })).ok).toBe(true);
    expect(stored(old.id)).toEqual({ status: 'done', completedDate: '2026-12-01' });
    // A new task, and a bulk update, read the status the same way.
    const born = await make('Born Done', ['task'], { status: 'Done' });
    expect(stored(born.id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
    const bulk = await make('In bulk', ['task'], { status: 'open' });
    expect((await update({ query: { node_ids: [bulk.id] }, set_fields: { status: 'DONE' }, dry_run: false })).ok).toBe(true);
    expect(stored(bulk.id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
    // A status the field refuses is refused by the write, and nothing is stamped.
    await update({ node_id: task.id, set_fields: { status: 'nonsense-status' } });
    expect(stored(task.id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
  });

  it('a write that leaves the status as it was stamps nothing', async () => {
    // An old done task with no day is not given today's because its priority was edited.
    const old = await make('Done long ago', ['task'], { status: 'done', completedDate: null });
    await update({ node_id: old.id, set_fields: { priority: 'low' } });
    await update({ node_id: old.id, set_fields: { status: 'done' } });
    expect(stored(old.id)).toEqual({ status: 'done', priority: 'low' });
  });

  it('a note that is no task is left alone: a project shares the status field', async () => {
    const project = await make('Launch', ['project'], { status: 'open' });
    await update({ node_id: project.id, set_fields: { status: 'done' } });
    expect(stored(project.id)).toEqual({ status: 'done' });
  });

  it('a vault that names no completed-day field gets the status alone, as before', async () => {
    setStoredSettings(db, 'vault', { taskCompletedField: null });
    const task = await make('Call the buyer', ['task'], { status: 'open' });
    await update({ node_id: task.id, set_fields: { status: 'done' } });
    expect(stored(task.id)).toEqual({ status: 'done' });
  });

  it('undo takes the day back with the status', async () => {
    const task = await make('Call the buyer', ['task'], { status: 'open' });
    const done = await update({ node_id: task.id, set_fields: { status: 'done' } });
    expect(typeof done.data.operation_id).toBe('string');
    const { restoreOperation } = await import('../../src/undo/restore.js');
    restoreOperation(db, writeLock, vaultPath, done.data.operation_id, new Set([done.data.operation_id]));
    expect(stored(task.id)).toEqual({ status: 'open' });
  });
});

describe('the other tool writes do the same', () => {
  it('update-node query mode, note by note: each task by its own state, a project untouched', async () => {
    const open = await make('Open task', ['task'], { status: 'open', priority: 'x' });
    const doneAlready = await make('Done task', ['task'], { status: 'done', completedDate: '2026-12-01', priority: 'x' });
    const project = await make('A project', ['project'], { status: 'open' });
    const preview = await update({ query: { fields: { status: { exists: true } } }, set_fields: { status: 'done' } });
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    expect(JSON.stringify(preview.data.preview)).toContain('2026-12-13');
    const applied = await update({ query: { fields: { status: { exists: true } } }, set_fields: { status: 'done' }, dry_run: false });
    expect(applied.ok, JSON.stringify(applied)).toBe(true);
    expect(stored(open.id)).toEqual({ status: 'done', completedDate: '2026-12-13', priority: 'x' });
    expect(stored(doneAlready.id)).toEqual({ status: 'done', completedDate: '2026-12-01', priority: 'x' });
    expect(stored(project.id)).toEqual({ status: 'done' });
  });

  it('create-node: a task made done gets today, and its preview shows it', async () => {
    const preview = await create({ title: 'Made done', types: ['task'], fields: { status: 'done' }, dry_run: true });
    expect(JSON.stringify(preview.data.would_create.coerced_state)).toContain('2026-12-13');
    const made = await make('Made done', ['task'], { status: 'done' });
    expect(stored(made.id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
    const open = await make('Made open', ['task'], { status: 'open' });
    expect(stored(open.id)).toEqual({ status: 'open' });
  });

  it('batch-mutate: a create and an update in one batch', async () => {
    const task = await make('Call the buyer', ['task'], { status: 'open' });
    const done = await batch({ operations: [
      { op: 'update', params: { node_id: task.id, set_fields: { status: 'done' } } },
      { op: 'create', params: { title: 'Born done', types: ['task'], fields: { status: 'done' } } },
    ] });
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(stored(task.id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
    expect(stored((done.data.results as Array<{ node_id: string }>)[1]!.node_id)).toEqual({ status: 'done', completedDate: '2026-12-13' });
  });
});

describe('what is left as it was', () => {
  it('a status the watcher reads from a file gets no day: the watcher writes no file', () => {
    const made = executeMutation(db, writeLock, vaultPath, { source: 'tool', node_id: null, file_path: 'Typed by hand.md', title: 'Typed by hand', types: ['task'], fields: { status: 'open' }, body: '' });
    executeMutation(db, writeLock, vaultPath, { source: 'watcher', node_id: made.node_id, file_path: 'Typed by hand.md', title: 'Typed by hand', types: ['task'], fields: { status: 'done' }, body: '', db_only: true, source_content_hash: 'h' });
    expect(stored(made.node_id)).toEqual({ status: 'done' });
  });
});
