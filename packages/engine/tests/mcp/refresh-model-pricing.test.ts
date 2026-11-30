import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { ratePage } from '../helpers/fireworks-pricing.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SettingsService } from '../../src/settings/service.js';
import { setStoredSettings } from '../../src/settings/store.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { processFileChange } from '../../src/sync/watcher.js';
import { ModelCatalog } from '../../src/settings/models.js';
import { restoreOperation } from '../../src/undo/restore.js';
import { registerRefreshModelPricing } from '../../src/mcp/tools/refresh-model-pricing.js';

let db: Database.Database; let vaultPath: string; let cleanup: () => void;
let writeLock: WriteLockManager; let service: SettingsService;

beforeEach(() => {
  db = createTestDb();
  const v = createTempVault(); vaultPath = v.vaultPath; cleanup = v.cleanup;
  writeLock = new WriteLockManager({ recentWriteTtlMs: 1 });
  service = new SettingsService(db, { settingsDir: 'Settings' });
  // price_checked is the owner's calendar day: pin the zone so the day is fixed.
  setStoredSettings(db, 'curator', { tz: 'UTC' });
});
afterEach(() => cleanup());

const NOW = Date.UTC(2026, 10, 29, 12);
const TODAY = '2026-11-29';
const notePath = (title: string): string => `Settings/Models/${title}.md`;
const readNote = (title: string): string => readFileSync(join(vaultPath, notePath(title)), 'utf8');

function modelNote(title: string, fields: Record<string, unknown>): void {
  executeMutation(db, writeLock, vaultPath, {
    source: 'tool', node_id: null, file_path: notePath(title),
    title, types: [], fields, body: 'My notes on this model.',
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const orModel = (id: string, prompt: string, completion: string, extra: Record<string, string> = {}) => ({
  id, name: `Vendor: ${id}`, description: '', context_length: 8000,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  supported_parameters: ['tools'], pricing: { prompt, completion, ...extra }, expiration_date: null,
});
const OPENROUTER = {
  data: [
    orModel('vendor/fancy', '0.0000005', '0.0000015', { input_cache_read: '0.00000005' }),
    orModel('vendor/plain', '0.000001', '0.000002'),
    // OpenRouter's routers list -1 per token.
    orModel('openrouter/test-router', '-1', '-1'),
    orModel('openrouter/auto', '-1', '-1'),
  ],
};

interface FetchOpts { openRouterDown?: boolean; fireworksPage?: () => Response }
function providerFetch(opts: FetchOpts = {}): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith('https://openrouter.ai/')) return opts.openRouterDown ? jsonResponse({}, 502) : jsonResponse(OPENROUTER);
    if (u === 'https://fireworks.ai/models/fireworks/alpha') {
      return opts.fireworksPage ? opts.fireworksPage() : new Response(ratePage('accounts/fireworks/models/alpha', '$2 / $0.25 / $6'));
    }
    if (u === 'https://fireworks.ai/models/fireworks/gpt-oss-120b') return new Response('unavailable', { status: 503 });
    throw new Error(`unexpected fetch ${u}`);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function handler(fetchImpl: typeof fetch, onCatalogChange?: () => void) {
  let fn!: (args: Record<string, unknown>) => Promise<unknown>;
  const fake = {
    tool: (name: string, _d: string, _s: unknown, h: (args: Record<string, unknown>) => unknown) => {
      if (name === 'refresh-model-pricing') fn = args => Promise.resolve(h(args));
    },
  } as unknown as McpServer;
  const catalog = new ModelCatalog(db, { settingsDir: 'Settings' });
  registerRefreshModelPricing(fake, {
    catalog, noteDeps: { db, writeLock, vaultPath, service }, fetchImpl, now: () => NOW,
    ...(onCatalogChange ? { onCatalogChange } : {}),
  });
  return { run: async (args: Record<string, unknown> = {}) => parse(await fn(args)), catalog };
}

const parse = (r: unknown) => JSON.parse((r as { content: Array<{ text: string }> }).content[0]!.text);
const byTitle = (data: { models: Array<{ title: string }> }, title: string) => data.models.find(m => m.title === title) as Record<string, unknown>;
const undoCount = (): number => (db.prepare('SELECT COUNT(*) AS c FROM undo_operations').get() as { c: number }).c;

function seedMixedCatalog(): void {
  modelNote('Fancy', { provider: 'openrouter', model: 'vendor/fancy', enabled: true, price_input: 0.4, price_output: 1.2 });
  modelNote('Alpha', { provider: 'fireworks', model: 'accounts/fireworks/models/alpha', enabled: true });
  modelNote('Sonnet', { provider: 'anthropic', model: 'claude-sonnet-4-6', enabled: true });
  modelNote('Mystery', { provider: 'anthropic', model: 'claude-unknown-9', enabled: true });
  modelNote('Test Router', { provider: 'openrouter', model: 'openrouter/test-router', enabled: true });
  modelNote('Provider Priced', { provider: 'openrouter', model: 'openrouter/auto', enabled: true });
}

describe('refresh-model-pricing', () => {
  it('reports by default and changes nothing', async () => {
    seedMixedCatalog();
    const before = ['Fancy', 'Alpha', 'Sonnet'].map(readNote);
    const { run, catalog } = handler(providerFetch().fetchImpl);
    const version = catalog.version();

    const r = await run();

    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ dry_run: true, would_write: 2 });
    expect(r.data.counts).toEqual({ unchanged: 0, changed: 1, new_price: 2, no_listed_price: 3, failed: 0, keep_manual: 1 });
    // A note with no price_source is a manual price: shown with its difference, kept.
    expect(byTitle(r.data, 'Fancy')).toMatchObject({
      price: { input: 0.4, output: 1.2 }, price_source: 'manual', price_checked: null,
      listed: { input: 0.5, output: 1.5, cache_read: 0.05 }, listed_source: 'openrouter',
      status: 'changed', action: 'keep_manual',
      difference: [
        { part: 'input', from: 0.4, to: 0.5 },
        { part: 'output', from: 1.2, to: 1.5 },
        { part: 'cache_read', from: null, to: 0.05 },
      ],
    });
    expect(byTitle(r.data, 'Alpha')).toMatchObject({
      price: null, listed: { input: 2, output: 6, cache_read: 0.25 }, listed_source: 'fireworks-page', status: 'new_price', action: 'update',
    });
    // Anthropic lists no prices: the static table's exact row is the listed price.
    expect(byTitle(r.data, 'Sonnet')).toMatchObject({ listed_source: 'static-table', listed: { input: 3, output: 15 }, action: 'update' });
    expect(byTitle(r.data, 'Mystery')).toMatchObject({ status: 'no_listed_price', action: 'none', reason: expect.stringContaining('static price table') });
    expect(byTitle(r.data, 'Test Router')).toMatchObject({ status: 'no_listed_price', reason: 'OpenRouter lists no price for this model' });
    expect(byTitle(r.data, 'Provider Priced')).toMatchObject({ status: 'no_listed_price', reason: expect.stringContaining('routes to') });

    expect(['Fancy', 'Alpha', 'Sonnet'].map(readNote)).toEqual(before);
    expect(catalog.version()).toBe(version);
    expect(undoCount()).toBe(0);
  });

  it('writes listed prices with their source and day, keeps manual prices, and undoes as one operation', async () => {
    seedMixedCatalog();
    const fancyBefore = readNote('Fancy');
    const alphaBefore = readNote('Alpha');
    let changes = 0;
    const { run, catalog } = handler(providerFetch().fetchImpl, () => { changes++; });
    const version = catalog.version();

    const r = await run({ dry_run: false });

    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ dry_run: false, written: 2, skipped_count: 0, operation_id: expect.any(String) });
    expect(byTitle(r.data, 'Alpha')).toMatchObject({ written: true });
    expect(byTitle(r.data, 'Fancy')).toMatchObject({ action: 'keep_manual' });
    expect(byTitle(r.data, 'Fancy').written).toBeUndefined();
    expect(readNote('Fancy')).toBe(fancyBefore);

    const alpha = readNote('Alpha');
    expect(alpha).toContain('price_input: 2');
    expect(alpha).toContain('price_cache_read: 0.25');
    expect(alpha).toContain('price_source: fireworks-page');
    expect(alpha).toContain(`price_checked: ${TODAY}`);
    expect(alpha).toContain('My notes on this model.');
    expect(catalog.resolve('Alpha')).toMatchObject({
      pricing: { input: 2, output: 6, cacheRead: 0.25 }, priceSource: 'fireworks-page', priceChecked: TODAY,
    });
    expect(catalog.resolve('Sonnet')).toMatchObject({
      pricing: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, priceSource: 'static-table',
    });
    expect(catalog.version()).toBeGreaterThan(version);
    expect(changes).toBe(1);

    const op = r.data.operation_id as string;
    restoreOperation(db, writeLock, vaultPath, op, new Set([op]));
    expect(readNote('Alpha')).toBe(alphaBefore);
    catalog.invalidate();
    expect(catalog.resolve('Alpha')!.pricing).toBeUndefined();
    expect(catalog.resolve('Sonnet')!.priceSource).toBeUndefined();
  });

  it('replaces a manual price only with overwrite_manual, removing a cache price the listing lacks', async () => {
    modelNote('Fancy', {
      provider: 'openrouter', model: 'vendor/fancy', enabled: true,
      price_input: 0.4, price_output: 1.2, price_cache_write: 0.6, context_length: 8000,
    });
    const { run, catalog } = handler(providerFetch().fetchImpl);

    const r = await run({ dry_run: false, overwrite_manual: true });

    expect(r.data.written).toBe(1);
    expect(byTitle(r.data, 'Fancy')).toMatchObject({
      action: 'update',
      difference: expect.arrayContaining([{ part: 'cache_write', from: 0.6, to: null }]),
    });
    const note = readNote('Fancy');
    expect(note).not.toContain('price_cache_write');
    expect(note).toContain('context_length: 8000');
    expect(catalog.resolve('Fancy')).toMatchObject({
      pricing: { input: 0.5, output: 1.5, cacheRead: 0.05 }, priceSource: 'openrouter', priceChecked: TODAY,
    });
    expect(catalog.resolve('Fancy')!.pricing!.cacheWrite).toBeUndefined();
  });

  it('updates a price from a provider without overwrite_manual, and marks an unchanged one checked', async () => {
    modelNote('Fancy', {
      provider: 'openrouter', model: 'vendor/fancy', enabled: true,
      price_input: 0.4, price_output: 1.2, price_source: 'openrouter', price_checked: '2026-01-02',
    });
    modelNote('Plain', {
      provider: 'openrouter', model: 'vendor/plain', enabled: true,
      price_input: 1, price_output: 2, price_source: 'openrouter', price_checked: '2026-01-02',
    });
    const { run, catalog } = handler(providerFetch().fetchImpl);

    const preview = await run();
    expect(byTitle(preview.data, 'Fancy')).toMatchObject({ status: 'changed', action: 'update', price_checked: '2026-01-02' });
    expect(byTitle(preview.data, 'Plain')).toMatchObject({ status: 'unchanged', action: 'mark_checked', difference: [] });

    const r = await run({ dry_run: false });
    expect(r.data.written).toBe(2);
    expect(catalog.resolve('Fancy')).toMatchObject({ pricing: { input: 0.5, output: 1.5, cacheRead: 0.05 }, priceChecked: TODAY });
    expect(catalog.resolve('Plain')).toMatchObject({ pricing: { input: 1, output: 2 }, priceSource: 'openrouter', priceChecked: TODAY });
  });

  it('records the source of a manual price that already matches only when asked', async () => {
    modelNote('Plain', { provider: 'openrouter', model: 'vendor/plain', enabled: true, price_input: 1, price_output: 2 });
    const { run, catalog } = handler(providerFetch().fetchImpl);

    const kept = await run({ dry_run: false });
    expect(kept.data.written).toBe(0);
    expect(byTitle(kept.data, 'Plain')).toMatchObject({ status: 'unchanged', action: 'keep_manual', reason: expect.stringContaining('matches') });

    const r = await run({ dry_run: false, overwrite_manual: true });
    expect(byTitle(r.data, 'Plain')).toMatchObject({ action: 'mark_checked', written: true });
    expect(catalog.resolve('Plain')).toMatchObject({ priceSource: 'openrouter', priceChecked: TODAY });
  });

  it('leaves a model as it is when its Fireworks page fails, and never uses the static table instead', async () => {
    // gpt-oss-120b has a static row; its page answers 503 in this fixture.
    modelNote('GPT-OSS', {
      provider: 'fireworks', model: 'accounts/fireworks/models/gpt-oss-120b', enabled: true,
      price_input: 0.1, price_output: 0.5, price_source: 'fireworks-page',
    });
    const before = readNote('GPT-OSS');
    const { run } = handler(providerFetch().fetchImpl);

    const r = await run({ dry_run: false });

    expect(r.data).toMatchObject({ written: 0, counts: { failed: 1 } });
    expect(r.data.operation_id).toBeUndefined();
    expect(byTitle(r.data, 'GPT-OSS')).toMatchObject({
      status: 'failed', action: 'none', listed: null, reason: 'the model page answered HTTP 503',
    });
    expect(readNote('GPT-OSS')).toBe(before);
    expect(undoCount()).toBe(0);
  });

  it("says why a Fireworks page did not read, and reports OpenRouter's list failing for each of its models", async () => {
    modelNote('Alpha', { provider: 'fireworks', model: 'accounts/fireworks/models/alpha', enabled: true });
    modelNote('Fancy', { provider: 'openrouter', model: 'vendor/fancy', enabled: true });
    modelNote('Plain', { provider: 'openrouter', model: 'vendor/plain', enabled: true });
    const { run } = handler(providerFetch({ openRouterDown: true, fireworksPage: () => new Response('a new page layout') }).fetchImpl);

    const r = await run();

    expect(byTitle(r.data, 'Alpha')).toMatchObject({ status: 'failed', reason: expect.stringContaining('did not read as expected') });
    for (const title of ['Fancy', 'Plain']) {
      expect(byTitle(r.data, title)).toMatchObject({ status: 'failed', reason: expect.stringContaining("OpenRouter's model list could not be read") });
    }
  });

  it('covers enabled models by default and one model by title, enabled or not', async () => {
    modelNote('Fancy', { provider: 'openrouter', model: 'vendor/fancy', enabled: true });
    modelNote('Plain', { provider: 'openrouter', model: 'vendor/plain', enabled: false });
    const { run } = handler(providerFetch().fetchImpl);

    expect((await run()).data.models.map((m: { title: string }) => m.title)).toEqual(['Fancy']);
    expect((await run({ title: 'Plain' })).data.models.map((m: { title: string }) => m.title)).toEqual(['Plain']);
    const missing = await run({ title: 'Nope' });
    expect(missing.ok).toBe(false);
    expect(missing.error.code).toBe('NOT_FOUND');
  });

  it('only fetches what the covered models need', async () => {
    modelNote('Sonnet', { provider: 'anthropic', model: 'claude-sonnet-4-6', enabled: true });
    const { fetchImpl, calls } = providerFetch();
    const { run } = handler(fetchImpl);

    await run();

    expect(calls).toEqual([]);
  });

  it('keeps price fields that do not read as a price unless asked', async () => {
    modelNote('Fancy', { provider: 'openrouter', model: 'vendor/fancy', enabled: true, price_input: 'about fifty cents', price_output: 1.5 });
    const { run, catalog } = handler(providerFetch().fetchImpl);

    const kept = await run({ dry_run: false });
    expect(kept.data.written).toBe(0);
    expect(byTitle(kept.data, 'Fancy')).toMatchObject({ status: 'changed', action: 'keep_manual', reason: expect.stringContaining('do not read as a price') });
    expect(readNote('Fancy')).toContain('about fifty cents');

    const r = await run({ dry_run: false, overwrite_manual: true });
    expect(r.data.written).toBe(1);
    expect(catalog.resolve('Fancy')!.pricing).toEqual({ input: 0.5, output: 1.5, cacheRead: 0.05 });
  });

  it('keeps price fields that do not read as a price even when the note names a provider', async () => {
    modelNote('Fancy', {
      provider: 'openrouter', model: 'vendor/fancy', enabled: true,
      price_input: 'about fifty cents', price_output: 1.5, price_source: 'openrouter',
    });
    const { run } = handler(providerFetch().fetchImpl);

    const r = await run({ dry_run: false });

    expect(r.data.written).toBe(0);
    expect(byTitle(r.data, 'Fancy')).toMatchObject({ price_source: 'openrouter', action: 'keep_manual', reason: expect.stringContaining('do not read as a price') });
    expect(readNote('Fancy')).toContain('about fifty cents');
  });

  it('skips a note with an edit the Engine has not read, and writes the rest', async () => {
    modelNote('Alpha', { provider: 'fireworks', model: 'accounts/fireworks/models/alpha', enabled: true });
    modelNote('Sonnet', { provider: 'anthropic', model: 'claude-sonnet-4-6', enabled: true });
    const edited = readNote('Alpha') + '\nAdded in the editor a moment ago.\n';
    writeFileSync(join(vaultPath, notePath('Alpha')), edited);
    const { run } = handler(providerFetch().fetchImpl);

    const r = await run({ dry_run: false });

    expect(r.data).toMatchObject({ written: 1, skipped_count: 1 });
    expect(byTitle(r.data, 'Alpha')).toMatchObject({ written: false, skipped: expect.stringContaining('has not read yet') });
    expect(readNote('Alpha')).toBe(edited);
    expect(byTitle(r.data, 'Sonnet')).toMatchObject({ written: true });
  });

  it('writes notes the watcher reads back as written', async () => {
    modelNote('Alpha', { provider: 'fireworks', model: 'accounts/fireworks/models/alpha', enabled: true });
    const { run, catalog } = handler(providerFetch().fetchImpl);
    await run({ dry_run: false });
    const written = catalog.resolve('Alpha');

    processFileChange(join(vaultPath, notePath('Alpha')), notePath('Alpha'), db, writeLock, vaultPath);
    catalog.invalidate();

    expect(catalog.resolve('Alpha')).toEqual(written);
    expect(catalog.issues()).toEqual([]);
  });
});
