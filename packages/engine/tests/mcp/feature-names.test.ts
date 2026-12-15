import { afterEach, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../../src/mcp/server.js';
import { createTestDb } from '../helpers/db.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/**
 * Memoranda, Tally and Marshal are names in text people read; tools keep their plain names. So
 * the tool behind each says the name, or a model asked to "check the Tally" has nothing to match.
 */
it.each([
  ['list-memories', 'Memoranda'],
  ['usage-report', 'Tally'],
  ['cleanup-report', 'Marshal'],
])('%s tells a model the user may call it %s', async (tool, name) => {
  const db = createTestDb();
  const server = createServer(db, { surface: 'external' });
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  cleanups.push(() => { db.close(); }, async () => { await client.close(); await server.close(); });
  const found = (await client.listTools()).tools.find(candidate => candidate.name === tool);
  expect(found?.description).toContain(name);
});

it('introduces itself to clients as remembrancer-engine', async () => {
  const db = createTestDb();
  const server = createServer(db, { surface: 'external' });
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  cleanups.push(() => { db.close(); }, async () => { await client.close(); await server.close(); });
  expect(client.getServerVersion()?.name).toBe('remembrancer-engine');
});
