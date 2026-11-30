// packages/engine/tests/usage/usage-report-fallbacks.test.ts
//
// usage-report lists the silent fallbacks (#757) for a whole-install report, and warns when one
// needs the owner's attention.
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { addUsageEvents, upgradeConversationsStore, upgradeToFallbackEvents } from '../../src/db/migrate.js';
import { registerUsageReport } from '../../src/mcp/tools/usage-report.js';
import { writeFallbackEvent as recordFallbackEvent } from '../../src/fallbacks/record.js';

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

async function report(server: McpServer, args: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tool = (server as any)._registeredTools['usage-report'];
  const out = await tool.handler(args);
  return JSON.parse(out.content[0].text);
}

function setup() {
  db = new Database(':memory:');
  addUsageEvents(db); upgradeConversationsStore(db); upgradeToFallbackEvents(db);
  const server = new McpServer({ name: 't', version: '0' });
  registerUsageReport(server, db);
  recordFallbackEvent(db, { service: 'web-search', failed: 'exa', fallback: 'bing', reason: 'HTTP 402', attention: true },
    new Date('2026-11-29T10:00:00.000Z'));
  recordFallbackEvent(db, { service: 'web-search', failed: 'duckduckgo', fallback: 'bing', reason: 'blocked', attention: false },
    new Date('2026-11-28T10:00:00.000Z'));
  return server;
}

describe('usage-report fallbacks', () => {
  it('lists them in a whole-install report and warns about the one needing attention', async () => {
    const out = await report(setup(), { since: '2026-11-29T00:00:00.000Z' });
    expect(out.ok).toBe(true);
    expect(out.data.fallback_group_count).toBe(1);
    expect(out.data.fallbacks).toMatchObject([{ service: 'web-search', failed: 'exa', attention: true, count: 1,
      line: 'Web search: Exa failed once (HTTP 402). Instead: Bing 1.' }]);
    expect(out.warnings).toEqual([{
      code: 'FALLBACKS_NEED_ATTENTION', severity: 'warning',
      message: 'Needs attention: Web search: Exa failed once (HTTP 402). Instead: Bing 1.',
      details: { services: ['web-search'] },
    }]);
  });

  it('leaves them out of a filtered report unless asked', async () => {
    const server = setup();
    const filtered = await report(server, { service: 'curator' });
    expect(filtered.data.fallbacks).toBeUndefined();
    expect(filtered.warnings).toEqual([]);
    const asked = await report(server, { service: 'curator', include_fallbacks: true });
    expect(asked.data.fallbacks.map((g: { failed: string }) => g.failed)).toEqual(['exa', 'duckduckgo']);
    const declined = await report(server, { include_fallbacks: false });
    expect(declined.data.fallbacks).toBeUndefined();
  });
});
