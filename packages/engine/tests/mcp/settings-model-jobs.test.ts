import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
const read = (rel: string) => readFileSync(join(vaultPath, rel), 'utf8');

describe('which model each job uses, over MCP (#568)', () => {
  it('get-settings gives every job with no domain, a domain\'s jobs with one, and none for other domains', async () => {
    const h = handlers();
    const all = parse(await h['get-settings']({}));
    expect(all.data.model_jobs.map((r: { domain: string }) => r.domain)).toEqual([
      ...Array(12).fill('curator'), ...Array(6).fill('engine'), ...Array(3).fill('chat'),
    ]);
    const curator = parse(await h['get-settings']({ domain: 'curator' }));
    expect(curator.data.model_jobs.every((r: { domain: string }) => r.domain === 'curator')).toBe(true);
    expect(curator.data.model_jobs.find((r: { job: string }) => r.job === 'wiki-pages')).toMatchObject({
      key: 'wikiPageModel', source: 'inherited', inherited_from: 'model',
      model: { title: 'Claude Sonnet 4.6', provider: 'anthropic', model: 'claude-sonnet-4-6' },
    });
    expect(parse(await h['get-settings']({ domain: 'wiki' })).data).not.toHaveProperty('model_jobs');
    expect(parse(await h['get-settings']({ domain: 'models' })).data).not.toHaveProperty('model_jobs');
  });

  it('previews a change to the main model: every job inheriting it moves, nothing is written', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'curator', patch: { memorySweepModel: '[[Beta]]' } });
    const version = service.version('curator');
    const before = read('Settings/Curator/Models.md');

    const preview = parse(await h['update-settings']({ domain: 'curator', patch: { model: '[[Alpha]]' }, dry_run: true }));

    expect(preview.ok).toBe(true);
    expect(preview.data).toMatchObject({ domain: 'curator', dry_run: true, would_apply: ['model'] });
    const moved = preview.data.model_jobs_moved as Array<{ job: string; from: string; to: string }>;
    expect(moved.map(m => m.job)).toEqual([
      'wiki-planning', 'wiki-pages', 'wiki-home', 'topic-refresh-check', 'conversation-sweep',
      'conversation-capture', 'conversation-capture-coverage', 'memory-reconcile', 'note-typing', 'journal',
    ]);
    expect(moved[0]).toMatchObject({ from: 'Claude Sonnet 4.6', to: 'Alpha' });
    expect(service.version('curator')).toBe(version);
    expect(service.effective('curator').model).toBe('[[Claude Sonnet 4.6]]');
    expect(read('Settings/Curator/Models.md')).toBe(before);
  });

  it('reports a refused value on a dry run and moves nothing', async () => {
    const h = handlers();
    const preview = parse(await h['update-settings']({ domain: 'curator', patch: { wikiHomeModel: '[[Nope]]' }, dry_run: true }));
    expect(preview.ok).toBe(true);
    expect(preview.data.would_apply).toEqual([]);
    expect(preview.data.model_jobs_moved).toEqual([]);
    expect(preview.warnings).toEqual([expect.objectContaining({ code: 'SETTINGS_MODEL_REF_UNRESOLVED', field: 'wikiHomeModel' })]);
  });

  it('lists what a live patch moved, and the Models note shows the table', async () => {
    const h = handlers();
    const r = parse(await h['update-settings']({ domain: 'curator', patch: { wikiPageModel: '[[Beta]]' } }));
    expect(r.data.model_jobs_moved).toEqual([{ job: 'wiki-pages', label: 'Wiki pages', from: 'Claude Sonnet 4.6', to: 'Beta' }]);
    const note = read('Settings/Curator/Models.md');
    expect(note).toContain('## Which model each job uses');
    expect(note).toContain('| Wiki pages | Beta (OpenRouter) | Set in `wikiPageModel`. |');
    expect(note).toContain('| Wiki planning | Claude Sonnet 4.6 (Anthropic) | `wikiPlanningModel` is empty, so it uses `model`. |');
    expect(note).toContain('| Filling fields | GPT-OSS 120B (Fireworks) | `fieldGuessModel`\'s default. |');
    expect(note.indexOf('## Which model each job uses')).toBeLessThan(note.indexOf('## Keys'));
    // Only the Models note carries it.
    if (existsSync(join(vaultPath, 'Settings/Curator/General.md'))) {
      expect(read('Settings/Curator/General.md')).not.toContain('Which model each job uses');
    }
  });

  it('names Gemini for vision in the Engine Models note, and the jobs a provider change moves', async () => {
    const h = handlers();
    const r = parse(await h['update-settings']({ domain: 'engine', patch: { visionProvider: 'model', visionModel: '[[Qwen 3.7 Plus]]' } }));
    expect(r.data.model_jobs_moved.map((m: { job: string }) => m.job)).toEqual(['images', 'scanned-pdfs']);
    expect(r.data.model_jobs_moved[1]).toMatchObject({ from: 'Gemini 2.5 Flash', to: 'Gemini 2.5 Flash',
      inactive_from: 'visionProvider is "gemini", so visionModel is not used', inactive_to: 'Fireworks takes no PDFs, so scanned PDFs go to Gemini' });
    await h['update-settings']({ domain: 'engine', patch: { visionProvider: 'gemini' } });
    const note = read('Settings/Engine/Models.md');
    expect(note).toContain('| Reading images | Gemini 2.5 Flash (Google) | visionProvider is "gemini", so visionModel is not used. |');
    expect(note).toContain('| Search embeddings | Nomic Embed Text v1.5 (this machine) | No setting chooses it. |');
  });

  it('previews the coupled provenance limits as a write would apply them (Codex, #796)', async () => {
    const h = handlers();
    const preview = parse(await h['update-settings']({ domain: 'engine', patch: { provenanceRequestBytes: 1024, backupKeep: 3 }, dry_run: true }));
    expect(preview.data.would_apply).toEqual(['backupKeep']);
    expect(preview.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'SETTINGS_INVALID_VALUE', field: 'provenanceRequestBytes' }),
    ]));
    const live = parse(await h['update-settings']({ domain: 'engine', patch: { provenanceRequestBytes: 1024, backupKeep: 3 } }));
    expect(live.data.applied).toEqual(preview.data.would_apply);
  });

  it('shows the chat jobs in Chat.md', async () => {
    const h = handlers();
    await h['update-settings']({ domain: 'chat', patch: { titleModel: '[[Alpha]]' } });
    expect(read('Settings/Chat.md')).toContain('| Chat titles | Alpha (OpenRouter) | Set in `titleModel`. The chat app runs it only with an OpenRouter key; without one, titles are made from the first message. |');
  });
});
