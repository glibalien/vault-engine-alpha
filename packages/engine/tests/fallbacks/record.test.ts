// packages/engine/tests/fallbacks/record.test.ts
//
// The fallback record (#757): the Engine's own table, read back as groups with @vault/contract's
// plain line each.
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { settledUntil, type FallbackEvent } from '@vault/contract';
import { upgradeToFallbackEvents } from '../../src/db/migrate.js';
import { readFallbackGroups, recordFallback, writeFallbackEvent as recordFallbackEvent } from '../../src/fallbacks/record.js';
import { readJson } from '../../src/settings/store.js';

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

function fresh(): Database.Database {
  db = new Database(':memory:');
  upgradeToFallbackEvents(db);
  return db;
}

const exa402 = (fallback = 'bing'): FallbackEvent => ({
  service: 'web-search', failed: 'exa', fallback, reason: 'HTTP 402', attention: true, detail: 'Exa search failed: HTTP 402',
});
const at = (iso: string) => new Date(iso);
const rows = (d: Database.Database) => d.prepare('SELECT * FROM fallback_events ORDER BY id').all() as Array<Record<string, unknown>>;

describe('the fallback record', () => {
  it('counts a repeat within a minute on one row and starts a new row after', () => {
    const d = fresh();
    recordFallbackEvent(d, exa402(), at('2026-11-29T10:00:00.000Z'));
    recordFallbackEvent(d, exa402(), at('2026-11-29T10:00:30.000Z'));
    recordFallbackEvent(d, exa402(), at('2026-11-29T10:01:30.000Z'));
    expect(rows(d).map(r => [r.count, r.first_at, r.last_at])).toEqual([
      [2, '2026-11-29T10:00:00.000Z', '2026-11-29T10:00:30.000Z'],
      [1, '2026-11-29T10:01:30.000Z', '2026-11-29T10:01:30.000Z'],
    ]);
  });

  it('groups by what failed and why, with what answered instead and the latest detail', () => {
    const d = fresh();
    recordFallbackEvent(d, exa402('bing'), at('2026-11-29T10:00:00.000Z'));
    recordFallbackEvent(d, exa402('bing'), at('2026-11-29T10:05:00.000Z'));
    recordFallbackEvent(d, { ...exa402('duckduckgo'), detail: 'Exa search failed: HTTP 402 (later)' }, at('2026-11-29T10:06:00.000Z'));
    recordFallbackEvent(d, { service: 'web-search', failed: 'bing', fallback: 'duckduckgo', reason: 'blocked', attention: false },
      at('2026-11-29T10:07:00.000Z'));
    const { groups, group_count } = readFallbackGroups(d, {});
    expect(group_count).toBe(2);
    expect(groups[0]).toEqual({
      service: 'web-search', failed: 'exa', reason: 'HTTP 402', attention: true, count: 3,
      first_at: '2026-11-29T10:00:00.000Z', last_at: '2026-11-29T10:06:00.000Z',
      fell_back_to: { bing: 2, duckduckgo: 1 }, detail: 'Exa search failed: HTTP 402 (later)',
      line: 'Web search: Exa failed 3 times (HTTP 402). Instead: Bing 2, DuckDuckGo 1.',
    });
    expect(groups[1]!.line).toBe('Web search: Bing refused the search once. Instead: DuckDuckGo 1.');
  });

  it('reads rows by when they began, so back-to-back settled reports count each fallback once', () => {
    const d = fresh();
    recordFallbackEvent(d, exa402(), at('2026-11-29T10:00:00.000Z'));
    recordFallbackEvent(d, exa402(), at('2026-11-29T10:00:59.000Z'));
    recordFallbackEvent(d, exa402(), at('2026-11-29T10:30:00.000Z'));
    const cut = settledUntil(at('2026-11-29T10:20:00.000Z'));
    const first = readFallbackGroups(d, { since: '2026-11-29T09:00:00.000Z', until: cut });
    const second = readFallbackGroups(d, { since: cut, until: settledUntil(at('2026-11-29T11:00:00.000Z')) });
    expect(first.groups.map(g => g.count)).toEqual([2]);
    expect(second.groups.map(g => g.count)).toEqual([1]);
  });

  it('keeps no address in a detail', () => {
    const d = fresh();
    recordFallbackEvent(d, { ...exa402(), detail: '403 Key limit exceeded. Manage it at https://openrouter.example/keys/abc' }, at('2026-11-29T10:00:00.000Z'));
    expect(rows(d)[0]!.detail).toBe('403 Key limit exceeded. Manage it at <url>');
  });

  it('never throws from the Engine helper, even without the table', () => {
    const bare = new Database(':memory:');
    try {
      expect(() => recordFallback(bare, exa402())).not.toThrow();
    } finally { bare.close(); }
  });

  it('records a setting row read as defaults, as needing attention', () => {
    const d = fresh();
    d.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
    d.prepare("INSERT INTO meta (key, value) VALUES ('settings.engine', '{broken')").run();
    expect(readJson(d, 'settings.engine', { fallback: true })).toEqual({ fallback: true });
    const { groups } = readFallbackGroups(d, {});
    expect(groups).toMatchObject([{ service: 'settings', failed: 'meta.settings.engine', reason: 'malformed JSON', attention: true,
      fell_back_to: { 'built-in defaults': 1 } }]);
    expect(groups[0]!.line).toBe('Settings: meta.settings.engine could not be read once (malformed JSON). The built-in defaults were used.');
  });
});
