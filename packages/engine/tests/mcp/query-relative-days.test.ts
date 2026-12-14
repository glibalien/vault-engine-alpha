import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb } from '../helpers/db.js';
import { registerQueryNodes } from '../../src/mcp/tools/query-nodes.js';
import { registerUpdateNode } from '../../src/mcp/tools/update-node.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { buildFilterClauses, buildNodeQuery } from '../../src/mcp/query-builder.js';
import { RelativeDays, UnknownRelativeDayError } from '../../src/filters/relative-days.js';
import { setStoredSettings } from '../../src/settings/store.js';
import { executeMutation } from '../../src/pipeline/execute.js';

// #843: a filter may compare a field with a day that follows today. The Engine reads it, in the
// owner's time zone, so a saved view, a chat model and a bulk update all mean the same day.

/** 23:30 UTC on the 13th: the 13th in New York, already the 14th in Paris. */
const NOW = Date.parse('2026-12-13T23:30:00Z');

let db: Database.Database;
let server: McpServer;
let client: Client;
let vault: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  db = createTestDb();
  vault = mkdtempSync(join(tmpdir(), 'relative-days-'));
  setStoredSettings(db, 'curator', { tz: 'America/New_York' });
  const node = db.prepare("INSERT INTO nodes (id, file_path, title, body, content_hash) VALUES (?, ?, ?, '', ?)");
  const type = db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)');
  const text = db.prepare("INSERT INTO node_fields (node_id, field_name, value_text, source) VALUES (?, ?, ?, 'frontmatter')");
  const date = db.prepare("INSERT INTO node_fields (node_id, field_name, value_date, source) VALUES (?, ?, ?, 'frontmatter')");
  const link = db.prepare('INSERT INTO relationships (source_id, target, rel_type, context, resolved_target_id) VALUES (?, ?, ?, NULL, ?)');
  const task = (id: string, due: string | null, extra: Record<string, string> = {}) => {
    node.run(id, `${id}.md`, id, `h-${id}`);
    type.run(id, 'task');
    if (due !== null) date.run(id, 'due', due);
    for (const [name, value] of Object.entries(extra)) text.run(id, name, value);
  };
  task('late', '2026-12-12');
  task('today', '2026-12-13');
  task('tomorrow', '2026-12-14');
  task('next-week', '2026-12-20');
  task('undated', null, { label: '$5 lunch', note: '$today' });
  node.run('P', 'P.md', 'P', 'h-P');
  type.run('P', 'project');
  date.run('P', 'due', '2026-12-14');
  link.run('late', 'P', 'project', 'P');
  server = new McpServer({ name: 'relative-days', version: '1' });
  registerQueryNodes(server, db);
  registerUpdateNode(server, db, new WriteLockManager(), vault);
  client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  db.close();
  rmSync(vault, { recursive: true, force: true });
  vi.useRealTimers();
});

interface Answer {
  ok: boolean;
  data: { nodes: Array<{ id: string }>; total: number; relative_day?: { today: string; time_zone: string }; matched?: number };
  error?: { code: string; message: string; details?: Record<string, unknown> };
}
async function call(name: string, args: Record<string, unknown>): Promise<Answer> {
  const result = await client.callTool({ name, arguments: args });
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as Answer;
}
const ids = (answer: Answer): string[] => answer.data.nodes.map(n => n.id).sort();
const tasks = (fields: Record<string, unknown>) => call('query-nodes', { types: ['task'], fields });

describe('query-nodes reads a day that follows today', () => {
  it('reads $today, $today+Nd and $today-Nd as days in the owner\'s time zone, and says which day', async () => {
    const due = await tasks({ due: { eq: '$today' } });
    expect(due.ok).toBe(true);
    expect(ids(due)).toEqual(['today']);
    expect(due.data.relative_day).toEqual({ today: '2026-12-13', time_zone: 'America/New_York' });
    expect(ids(await tasks({ due: { lt: '$today' } }))).toEqual(['late']);
    expect(ids(await tasks({ due: { gte: '$today', lt: '$today+7d' } }))).toEqual(['today', 'tomorrow']);
    expect(ids(await tasks({ due: { lte: '$today+7d', gt: '$today+1d' } }))).toEqual(['next-week']);
    expect(ids(await tasks({ due: { eq: '$today-1d' } }))).toEqual(['late']);
    expect(ids(await tasks({ due: { ne: '$today' } }))).toEqual(['late', 'next-week', 'tomorrow']);
  });

  it('follows the configured zone: the same instant is another day in Paris', async () => {
    setStoredSettings(db, 'curator', { tz: 'Europe/Paris' });
    const due = await tasks({ due: { eq: '$today' } });
    expect(ids(due)).toEqual(['tomorrow']);
    expect(due.data.relative_day).toEqual({ today: '2026-12-14', time_zone: 'Europe/Paris' });
  });

  it('reads them at any depth: inside where, and in a join target', async () => {
    const either = await call('query-nodes', { types: ['task'], where: { any: [{ fields: { due: { eq: '$today' } } }, { fields: { due: { eq: '$today+7d' } } }] } });
    expect(ids(either)).toEqual(['next-week', 'today']);
    expect(either.data.relative_day?.today).toBe('2026-12-13');
    const joined = await call('query-nodes', { types: ['task'], join_filters: [{ target: { types: ['project'], fields: { due: { eq: '$today+1d' } } } }] });
    expect(ids(joined)).toEqual(['late']);
    expect(joined.data.relative_day?.today).toBe('2026-12-13');
  });

  it('names no day when the filter holds none, and leaves a date as it is', async () => {
    const fixed = await tasks({ due: { lt: '2026-12-14' } });
    expect(ids(fixed)).toEqual(['late', 'today']);
    expect(fixed.data).not.toHaveProperty('relative_day');
  });

  it('refuses a day it cannot read, instead of matching nothing', async () => {
    for (const bad of ['$tomorrow', '$today+1w', '$today + 7d', '$TODAY', '$now', '$today+']) {
      const refused = await tasks({ due: { lt: bad } });
      expect(refused.ok, bad).toBe(false);
      expect(refused.error!.code).toBe('INVALID_PARAMS');
      expect(refused.error!.message).toContain(`"${bad}"`);
      expect(refused.error!.message).toContain('$today+7d');
      expect(refused.error!.details).toEqual({ value: bad });
    }
  });

  it('leaves other text that starts with a dollar alone, and text anywhere but a comparison', async () => {
    expect(ids(await tasks({ label: { eq: '$5 lunch' } }))).toEqual(['undated']);
    expect(ids(await tasks({ label: { ne: '$ACME' } }))).toEqual(['undated']);
    // `contains` is no comparison with a day: the text is searched for as written.
    const text = await tasks({ note: { contains: '$today' } });
    expect(ids(text)).toEqual(['undated']);
    expect(text.data).not.toHaveProperty('relative_day');
    expect((await call('query-nodes', { title_contains: '$today' })).ok).toBe(true);
  });
});

describe('update-node query mode reads them too', () => {
  it('previews the notes due before today and names the day; an unreadable day is refused', async () => {
    // A note with a file, as a bulk update checks each file before it previews.
    executeMutation(db, new WriteLockManager(), vault, {
      source: 'tool', node_id: null, file_path: 'Chores/Sweep.md', title: 'Sweep', types: ['chore'], fields: { due: '2026-12-01' }, body: '',
    });
    const chores = (due: unknown) => call('update-node', { query: { types: ['chore'], fields: { due } }, set_fields: { flagged: 'yes' } });
    const preview = await chores({ lt: '$today' });
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    expect(preview.data.matched).toBe(1);
    expect(preview.data.relative_day).toEqual({ today: '2026-12-13', time_zone: 'America/New_York' });
    expect((await chores({ gt: '$today' })).data.matched).toBe(0);
    const refused = await chores({ lt: '$tomorrow' });
    expect(refused.ok).toBe(false);
    expect(refused.error!.code).toBe('INVALID_PARAMS');
    expect(refused.error!.details).toEqual({ value: '$tomorrow' });
  });
});

describe('the reader', () => {
  it('works today out once, so every $today in a query is the same day', () => {
    let now = NOW;
    const days = new RelativeDays(db, () => now);
    expect(days.used()).toBeNull();
    expect(days.read('$today')).toBe('2026-12-13');
    now += 3 * 3600_000;                          // past midnight in New York while the query is built
    expect(days.read('$today+1d')).toBe('2026-12-14');
    expect(days.used()).toEqual({ today: '2026-12-13', time_zone: 'America/New_York' });
  });

  it('counts whole calendar days across a month, a year and a clock change', () => {
    const at = (iso: string) => new RelativeDays(db, () => Date.parse(iso));
    expect(at('2026-12-31T12:00:00Z').read('$today+1d')).toBe('2027-01-01');
    expect(at('2027-03-01T12:00:00Z').read('$today-1d')).toBe('2027-02-28');
    expect(at('2026-03-07T12:00:00Z').read('$today+2d')).toBe('2026-03-09');   // across the US clock change
    expect(at('2026-12-13T12:00:00Z').read('$today+9999d')).toBe('2054-04-29');
  });

  it('hands back anything that is no day, and uses this host\'s zone with no database', () => {
    const days = new RelativeDays(undefined, () => NOW);
    for (const value of [5, true, null, 'open', '2026-12-13', '$5 lunch', '$todayish']) expect(days.read(value)).toBe(value);
    expect(() => days.read('$yesterday')).toThrow(UnknownRelativeDayError);
    expect(days.used()).toBeNull();
    expect(buildNodeQuery({ fields: { due: { lt: '2026-12-14' } } }).relativeDay).toBeNull();
    expect(buildNodeQuery({ fields: { due: { lt: '$today' } } }).relativeDay?.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('is a query\'s own: clauses built without one, as summaries build theirs, compare the value as given', () => {
    // Summaries have date windows tied to an explicit evaluation context, and are left as they were.
    const clauses = buildFilterClauses({ fields: { due: { lt: '$today' }, when: { eq: '$tomorrow' } } }, 'n', { n: 0 }, db);
    expect(clauses.whereParams).toEqual(['$today', '$tomorrow']);
    expect(buildNodeQuery({ fields: { due: { lt: '$today' } } }, db).params).toEqual(['due', '2026-12-13']);
  });
});
