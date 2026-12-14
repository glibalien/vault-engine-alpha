import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import Database from 'better-sqlite3';
import { createSchema } from '../../src/db/schema.js';
import { addUndoTables, addUiHints } from '../../src/db/migrate.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { createTempVault } from '../helpers/vault.js';
import { registerCreateNode } from '../../src/mcp/tools/create-node.js';
import { registerBatchMutate } from '../../src/mcp/tools/batch-mutate.js';
import { registerUpdateNode } from '../../src/mcp/tools/update-node.js';

// #842: a note made through a tool gets every default its kinds define, required or not, so a
// task made over MCP holds what one made in Obsidian holds. Every other write is as before.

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
const frontmatterOf = (path: string): string => readFileSync(join(vaultPath, path), 'utf8').split('---')[1]!;
const storedFields = (nodeId: string): Record<string, string | null> => Object.fromEntries(
  (db.prepare('SELECT field_name, COALESCE(value_date, value_text, value_json) AS value FROM node_fields WHERE node_id = ? ORDER BY field_name').all(nodeId) as Array<{ field_name: string; value: string | null }>)
    .map(row => [row.field_name, row.value]));

beforeEach(() => {
  // 09:05:07 on 2026-12-13 on this host's clock, which is the clock the Engine writes `$now` from.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 13, 9, 5, 7));
  ({ vaultPath, cleanup } = createTempVault());
  db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  createSchema(db);
  addUndoTables(db);
  addUiHints(db);
  writeLock = new WriteLockManager();
  createGlobalField(db, { name: 'status', field_type: 'string', required: true, default_value: 'open' });
  createGlobalField(db, { name: 'priority', field_type: 'string', default_value: 'normal' });
  createGlobalField(db, { name: 'scheduled', field_type: 'date', default_value: '$now' });
  createGlobalField(db, { name: 'made', field_type: 'string', default_value: '$now:YYYY-MM-DDTHH:mm:ss' });
  createGlobalField(db, { name: 'due', field_type: 'date' });
  createGlobalField(db, { name: 'owner', field_type: 'string' });
  createSchemaDefinition(db, { name: 'task', field_claims: ['status', 'priority', 'scheduled', 'made', 'due', 'owner'].map(field => ({ field })) });
  createSchemaDefinition(db, { name: 'note', field_claims: [] });
});

afterEach(() => {
  db.close();
  cleanup();
  vi.useRealTimers();
});

const EVERY_DEFAULT = { status: 'open', priority: 'normal', scheduled: '2026-12-13', made: '2026-12-13T09:05:07' };

describe('create-node fills in every default a kind has (#842)', () => {
  it('a task made with a title and nothing else holds every default, required or not', async () => {
    const create = handlerOf(server => registerCreateNode(server, db, writeLock, vaultPath));
    const made = await create({ title: 'Call the buyer', types: ['task'] });
    expect(made.ok).toBe(true);
    expect(storedFields(made.data.node_id)).toEqual(EVERY_DEFAULT);
    // Each one is marked as a default, and a field with none is left out.
    expect(Object.fromEntries(Object.entries(made.data.coerced_state).map(([name, cv]) => [name, (cv as { source: string }).source])))
      .toEqual({ status: 'defaulted', priority: 'defaulted', scheduled: 'defaulted', made: 'defaulted' });
    const file = frontmatterOf(made.data.file_path);
    for (const line of ['status: open', 'priority: normal', 'scheduled: 2026-12-13', 'made: 2026-12-13T09:05:07']) expect(file).toContain(line);
    expect(file).not.toMatch(/\bdue:|\bowner:/);
  });

  it('a value given stands, and a field given as null is left empty', async () => {
    const create = handlerOf(server => registerCreateNode(server, db, writeLock, vaultPath));
    const made = await create({ title: 'Ring the supplier', types: ['task'], fields: { priority: 'high', scheduled: null, owner: 'Avery' } });
    expect(made.ok).toBe(true);
    expect(storedFields(made.data.node_id)).toEqual({ status: 'open', priority: 'high', made: '2026-12-13T09:05:07', owner: 'Avery' });
    expect(frontmatterOf(made.data.file_path)).not.toMatch(/scheduled: 2026/);
  });

  it('a dry run shows the note the write would make, and writes nothing', async () => {
    const create = handlerOf(server => registerCreateNode(server, db, writeLock, vaultPath));
    const preview = await create({ title: 'Book the room', types: ['task'], dry_run: true });
    expect(preview.ok).toBe(true);
    expect(Object.fromEntries(Object.entries(preview.data.would_create.coerced_state).map(([name, cv]) => [name, (cv as { value: unknown }).value])))
      .toEqual(EVERY_DEFAULT);
    expect(existsSync(join(vaultPath, preview.data.would_create.file_path))).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM nodes').get()).toEqual({ n: 0 });
  });

  it('a batch-mutate create does the same', async () => {
    const batch = handlerOf(server => registerBatchMutate(server, db, writeLock, vaultPath));
    const done = await batch({ operations: [
      { op: 'create', params: { title: 'Send the deck', types: ['task'] } },
      { op: 'create', params: { title: 'Order the cake', types: ['task'], fields: { priority: null } } },
    ] });
    expect(done.ok).toBe(true);
    const [first, second] = done.data.results as Array<{ node_id: string }>;
    expect(storedFields(first!.node_id)).toEqual(EVERY_DEFAULT);
    expect(storedFields(second!.node_id)).toEqual({ status: 'open', scheduled: '2026-12-13', made: '2026-12-13T09:05:07' });
  });
});

describe('every other write fills in required defaults only, as before', () => {
  it('a kind added to an existing note', async () => {
    const create = handlerOf(server => registerCreateNode(server, db, writeLock, vaultPath));
    const update = handlerOf(server => registerUpdateNode(server, db, writeLock, vaultPath));
    const made = await create({ title: 'A plain note', types: ['note'] });
    const typed = await update({ node_id: made.data.node_id, add_types: ['task'] });
    expect(typed.ok).toBe(true);
    expect(storedFields(made.data.node_id)).toEqual({ status: 'open' });
  });

  it('a note the watcher reads from a file, and a note another part of the Engine makes', () => {
    const base = { node_id: null, title: 'T', types: ['task'], fields: {}, body: '' };
    const read = executeMutation(db, writeLock, vaultPath, { ...base, source: 'watcher', file_path: 'From a file.md', db_only: true, source_content_hash: 'h' });
    expect(storedFields(read.node_id)).toEqual({ status: 'open' });
    // A tool-source create that does not ask for every default (a wiki page, a settings note).
    const internal = executeMutation(db, writeLock, vaultPath, { ...base, source: 'tool', file_path: 'Made inside.md' });
    expect(storedFields(internal.node_id)).toEqual({ status: 'open' });
    // And `defaults: 'all'` means nothing on a write to an existing note.
    const again = executeMutation(db, writeLock, vaultPath, { ...base, source: 'tool', node_id: internal.node_id, file_path: 'Made inside.md', fields: { status: 'open' }, defaults: 'all' });
    expect(storedFields(again.node_id)).toEqual({ status: 'open' });
  });
});
