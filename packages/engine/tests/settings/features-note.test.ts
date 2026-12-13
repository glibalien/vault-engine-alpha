import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SettingsService } from '../../src/settings/service.js';
import { ModelCatalog } from '../../src/settings/models.js';
import { writeModelNoteIfAbsent } from '../../src/settings/note.js';
import { registerGetSettings, registerUpdateSettings } from '../../src/mcp/tools/settings.js';

let db: Database.Database; let vaultPath: string; let cleanup: () => void;
let service: SettingsService;
let catalog: ModelCatalog;

beforeEach(() => {
  db = createTestDb();
  ({ vaultPath, cleanup } = createTempVault());
  service = new SettingsService(db, { settingsDir: 'Settings' });
  catalog = new ModelCatalog(db, { settingsDir: 'Settings' });
  const noteDeps = { db, writeLock: new WriteLockManager({ recentWriteTtlMs: 1 }), vaultPath, service };
  for (const entry of [
    { title: 'Claude Sonnet 4.6', provider: 'anthropic', model: 'claude-sonnet-4-6', enabled: true },
    { title: 'GPT-OSS 120B', provider: 'fireworks', model: 'accounts/fireworks/models/gpt-oss-120b', enabled: true },
    { title: 'Qwen 3.7 Plus', provider: 'fireworks', model: 'accounts/fireworks/models/qwen3p7-plus', enabled: true },
    { title: 'Alpha', provider: 'openrouter', model: 'acme/alpha', enabled: true },
    { title: 'Beta', provider: 'openrouter', model: 'acme/beta', enabled: true },
  ] as const) writeModelNoteIfAbsent(noteDeps, { ...entry });
  catalog.invalidate();
  service.setModelRefResolver(ref => catalog.resolve(ref));
});
afterEach(() => cleanup());

function handlers() {
  const captured: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {};
  const fake = {
    tool: (name: string, _d: string, _s: unknown, h: (...a: unknown[]) => unknown) => {
      captured[name] = (args) => Promise.resolve(h(args));
    },
  } as unknown as McpServer;
  const noteDeps = { db, writeLock: new WriteLockManager({ recentWriteTtlMs: 1 }), vaultPath, service };
  registerGetSettings(fake, service, catalog);
  registerUpdateSettings(fake, service, noteDeps);
  return captured;
}

const parse = (r: unknown) => JSON.parse((r as { content: Array<{ text: string }> }).content[0].text);

import { executeMutation } from '../../src/pipeline/execute.js';

const read = (rel: string) => readFileSync(join(vaultPath, rel), 'utf8');
const exists = (rel: string) => existsSync(join(vaultPath, rel));
const CURATOR = 'Settings/Curator/Features.md';
const ENGINE = 'Settings/Engine/Features.md';
const indexed = (rel: string) => db.prepare('SELECT id FROM nodes WHERE file_path = ?').get(rel) as { id: string } | undefined;

describe('the Features notes (#756)', () => {
  it('are not written while featureNotes is off, the default', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'curator', patch: { memorySweepEnabled: true } });
    expect(exists('Settings/Curator/Memories.md')).toBe(true);
    expect(exists(CURATOR)).toBe(false);
    expect(exists(ENGINE)).toBe(false);
  });

  it('are written when it is turned on, follow each settings write, and go when it is turned off', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'engine', patch: { featureNotes: true } });
    const curator = read(CURATOR);
    expect(curator).toMatch(/^---\ntypes:\nvault_engine_projection: settings-features\n---\n/);
    expect(curator).toContain('# Curator features');
    expect(curator).toContain('## Every night at 05:00 (the Curator host\'s time zone)');
    expect(curator).toContain('- **Memories from notes** — Off: no memories are drawn from notes at night. [[Settings/Curator/Memories|Memories]]');
    expect(read(ENGINE)).toContain('- **Features notes** — On: a Features note in the Curator\'s and the Engine\'s settings folders says what each feature does');

    await h['update-settings']({ domain: 'curator', patch: { memorySweepEnabled: true } });
    expect(read(CURATOR)).toContain('- **Memories from notes** — On, reading nothing: memorySweepTypes and memorySweepPaths are both empty, so it reads no notes. [[Settings/Curator/Memories|Memories]]\n'
      + '  - Notice: memorySweepEnabled is on, but memorySweepTypes and memorySweepPaths are both empty, so the sweep reads no notes.');

    await h['update-settings']({ domain: 'engine', patch: { featureNotes: false } });
    expect(exists(CURATOR)).toBe(false);
    expect(exists(ENGINE)).toBe(false);
    expect(indexed(CURATOR)).toBeUndefined();
  });

  it('never write over or remove a Features note that is someone\'s own', async () => {
    const h = handlers();
    executeMutation(db, new WriteLockManager({ recentWriteTtlMs: 1 }), vaultPath, {
      source: 'tool', node_id: null, file_path: CURATOR, title: 'Features', types: [], fields: {}, body: 'My own list of features.\n',
    });
    const mine = read(CURATOR);
    await h['update-settings']({ domain: 'engine', patch: { featureNotes: true } });
    expect(read(CURATOR)).toBe(mine);
    expect(read(ENGINE)).toContain('# Engine features');
    await h['update-settings']({ domain: 'engine', patch: { featureNotes: false } });
    expect(read(CURATOR)).toBe(mine);
    expect(exists(ENGINE)).toBe(false);
  });

  it('never write over or remove a save the index has not read', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'engine', patch: { featureNotes: true } });
    const unread = `${read(CURATOR)}\nA line typed in the editor.\n`;
    writeFileSync(join(vaultPath, CURATOR), unread);
    await h['update-settings']({ domain: 'curator', patch: { memorySweepEnabled: true } });
    expect(read(CURATOR)).toBe(unread);
    await h['update-settings']({ domain: 'engine', patch: { featureNotes: false } });
    expect(read(CURATOR)).toBe(unread);
    expect(exists(ENGINE)).toBe(false);
  });
});
