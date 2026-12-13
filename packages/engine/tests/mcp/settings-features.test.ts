import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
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

type Row = { feature: string; domain: string; state: { id: string } | null; summary: string; notices?: string[] };

describe('settings as features, over MCP (#756)', () => {
  it('get-settings gives the curator and engine features with no domain, one domain\'s with one, and none for others', async () => {
    const h = handlers();
    const all = parse(await h['get-settings']({})).data.features as Row[];
    expect(new Set(all.map(r => r.domain))).toEqual(new Set(['curator', 'engine']));
    expect(all.find(r => r.feature === 'adding-links')).toMatchObject({ state: { id: 'off' }, summary: 'set to list links when turned on' });
    const engine = parse(await h['get-settings']({ domain: 'engine' })).data.features as Row[];
    expect(engine.length).toBeGreaterThan(0);
    expect(engine.every(r => r.domain === 'engine')).toBe(true);
    for (const domain of ['chat', 'wiki', 'vault', 'models']) {
      expect(parse(await h['get-settings']({ domain })).data, domain).not.toHaveProperty('features');
    }
  });

  it('follows the stored settings: a change through update-settings shows in the feature and its notices', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'curator', patch: { memorySweepEnabled: true } });
    let rows = parse(await h['get-settings']({ domain: 'curator' })).data.features as Row[];
    expect(rows.find(r => r.feature === 'memories-from-notes')).toMatchObject({
      state: { id: 'reads-nothing' },
      notices: ['memorySweepEnabled is on, but memorySweepTypes and memorySweepPaths are both empty, so the sweep reads no notes'],
    });

    await h['update-settings']({ domain: 'curator', patch: { memorySweepTypes: ['meeting'] } });
    rows = parse(await h['get-settings']({ domain: 'curator' })).data.features as Row[];
    const notes = rows.find(r => r.feature === 'memories-from-notes')!;
    expect(notes.state).toEqual({ id: 'on', label: 'On' });
    expect(notes.notices).toBeUndefined();
    expect(notes.summary).toMatch(/^changed meeting notes, up to 50 notes and 10 memories a night \(3 per note\), re-checking a note's memories when it changes; Claude Sonnet 4\.6, 4,000 tokens a call$/);
  });

  it('reads the vault map: no project status field turns the stale-project nudge off', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'vault', patch: { projectStatusField: null } });
    const rows = parse(await h['get-settings']({ domain: 'curator' })).data.features as Row[];
    expect(rows.find(r => r.feature === 'stale-project-nudge')?.state?.id).toBe('off');
  });
});

type Moved = { feature: string; state_from?: string | null; state_to?: string | null; summary: string };

describe('setting a feature\'s state over update-settings (#756)', () => {
  it('previews a state: the keys it would write and the features it would move, writing nothing', async () => {
    const h = handlers();
    const version = service.version('curator');
    const preview = parse(await h['update-settings']({ domain: 'curator', feature: { id: 'adding-links', state: 'apply' }, dry_run: true }));
    expect(preview.ok).toBe(true);
    expect(preview.data).toMatchObject({ domain: 'curator', feature: { id: 'adding-links', state: 'apply' }, dry_run: true });
    expect([...preview.data.would_apply].sort()).toEqual(['linkSweepEnabled', 'linkSweepMode']);
    expect(preview.data.features_moved).toEqual([expect.objectContaining({ feature: 'adding-links', state_from: 'Off', state_to: 'Adding links' })]);
    expect(service.version('curator')).toBe(version);
    expect(service.effective('curator').linkSweepEnabled).toBe(false);
  });

  it('writes a state, and writes nothing when the feature is already in it', async () => {
    const h = handlers();
    const written = parse(await h['update-settings']({ domain: 'curator', feature: { id: 'filling-fields', state: 'off' } }));
    expect(written.ok).toBe(true);
    expect(written.data.applied).toEqual(['fieldGuessEnabled']);
    expect(service.effective('curator').fieldGuessEnabled).toBe(false);
    expect((written.data.features_moved as Moved[]).map(m => [m.feature, m.state_from, m.state_to])).toEqual([['filling-fields', 'On', 'Off']]);

    const version = service.version('curator');
    const again = parse(await h['update-settings']({ domain: 'curator', feature: { id: 'filling-fields', state: 'off' } }));
    expect(again.data).toEqual({ domain: 'curator', feature: { id: 'filling-fields', state: 'off' }, applied: [], features_moved: [] });
    expect(service.version('curator')).toBe(version);
  });

  it('lists the features an ordinary patch moves, including one another key turns on', async () => {
    const h = handlers();
    const r = parse(await h['update-settings']({ domain: 'curator', patch: { orgSweepEnabled: true } }));
    expect((r.data.features_moved as Moved[]).map(m => [m.feature, m.state_from, m.state_to])).toEqual([
      ['typing-notes', 'Off', 'On'], ['filing-notes', 'Off', 'On'],
    ]);
    const vault = parse(await h['update-settings']({ domain: 'vault', patch: { projectStatusField: null }, dry_run: true }));
    expect((vault.data.features_moved as Moved[]).map(m => [m.feature, m.state_from, m.state_to])).toEqual([['stale-project-nudge', 'Inactive', 'Off']]);
    expect(parse(await h['update-settings']({ domain: 'chat', patch: { maxSteps: 12 } })).data).not.toHaveProperty('features_moved');
  });

  it('refuses a feature it can\'t set, in the wrong domain, or beside a patch', async () => {
    const h = handlers();
    const err = async (args: Record<string, unknown>) => parse(await h['update-settings'](args)).error;
    expect(await err({ domain: 'engine', feature: { id: 'adding-links', state: 'apply' } }))
      .toMatchObject({ code: 'INVALID_PARAMS', message: 'adding-links is a curator feature; call update-settings with domain "curator".' });
    expect(await err({ domain: 'curator', feature: { id: 'memories-from-notes', state: 'reads-nothing' } }))
      .toMatchObject({ code: 'INVALID_PARAMS', message: expect.stringContaining('not one you can set') });
    expect(await err({ domain: 'curator', feature: { id: 'adding-links', state: 'apply' }, patch: { linkSweepNoteCap: 10 } }))
      .toMatchObject({ code: 'INVALID_PARAMS', message: 'Give patch or feature, not both.' });
    expect(await err({ domain: 'curator' })).toMatchObject({ code: 'INVALID_PARAMS' });
    expect(service.effective('curator').linkSweepEnabled).toBe(false);
  });

  it('previews a curator patch that writes a vault key by its old name against the vault map it would write (Codex, #817)', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'vault', patch: { projectStatusField: null } });
    const preview = parse(await h['update-settings']({ domain: 'curator', patch: { projectStatusField: 'status' }, dry_run: true }));
    expect((preview.data.features_moved as Moved[]).map(m => [m.feature, m.state_from, m.state_to])).toEqual([['stale-project-nudge', 'Off', 'Inactive']]);
    const written = parse(await h['update-settings']({ domain: 'curator', patch: { projectStatusField: 'status' } }));
    expect(written.data.features_moved).toEqual(preview.data.features_moved);
  });

  it('get-settings lists the states each feature offers, so a caller can set one', async () => {
    const h = handlers();
    const rows = parse(await h['get-settings']({ domain: 'curator' })).data.features as Array<{ feature: string; states?: Array<{ id: string; settable: boolean }> }>;
    expect(rows.find(r => r.feature === 'adding-links')?.states?.filter(st => st.settable).map(st => st.id)).toEqual(['off', 'report', 'apply']);
  });
});

