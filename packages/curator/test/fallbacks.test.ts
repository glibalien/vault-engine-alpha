// Silent fallbacks the Curator records and reports (#757): its own record, the Engine's read
// through usage-report, the journal's marks, and a dangling model setting.
import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { FallbackGroup } from '@vault/contract';
import { defaultsFor, SEED_MODELS } from '@vault/settings-registry';
import type { CuratorSettings, ModelCatalogEntry } from '@vault/settings-registry';
import { runMigrations } from '../src/db/migrate.js';
import {
  curatorFallbacks,
  engineFallbacks,
  installFallbackStore,
  journalFallbacks,
  journalFallbackStart,
  markJournalFallbacksReported,
  mergeFallbacks,
  recordFallback,
  recordWikiReadFallback,
  writeFallbackEvent as recordFallbackEvent,
} from '../src/fallbacks.js';
import { buildRuntimeConfig } from '../src/settings.js';
import type { BootstrapConfig } from '../src/config.js';

let db: Database.Database | undefined;
afterEach(() => { installFallbackStore(null); db?.close(); db = undefined; });

function migrated(): Database.Database {
  db = new Database(':memory:');
  runMigrations(db);
  return db;
}

const engineGroup = (over: Partial<FallbackGroup> = {}): FallbackGroup => ({
  service: 'web-search', failed: 'exa', reason: 'HTTP 402', attention: true, count: 3,
  first_at: '2026-11-29T10:00:00.000Z', last_at: '2026-11-29T10:30:00.000Z', fell_back_to: { bing: 3 }, detail: null,
  line: 'Web search: Exa failed 3 times (HTTP 402). Instead: Bing 3.', ...over,
});

describe('the Curator\'s record', () => {
  it('records nothing without a store, and a row once one is installed', () => {
    recordFallback({ service: 'wiki-memories', failed: '"Harbor Lights"', fallback: 'built without memories', reason: 'timeout', attention: false });
    const d = migrated();
    installFallbackStore(d);
    recordWikiReadFallback('wiki-memories', 'Harbor Lights', 'built without memories', new Error('Engine request timed out'));
    const groups = curatorFallbacks(d, { since: '', until: '9999' }).groups;
    expect(groups).toMatchObject([{ source: 'curator', service: 'wiki-memories', failed: '"Harbor Lights"', reason: 'timeout',
      attention: false, count: 1, fell_back_to: { 'built without memories': 1 } }]);
    expect(groups[0]!.line).toBe('Wiki builds: the memories for "Harbor Lights" could not be read once (timeout). The wiki was built without them.');
  });

  it('records a dangling model setting on every build, as needing attention', () => {
    const d = migrated();
    installFallbackStore(d);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const settings = { ...defaultsFor('curator'), wikiPageModel: '[[Gone Model]]' } as unknown as CuratorSettings;
    const catalog = SEED_MODELS as unknown as ModelCatalogEntry[];
    const bootstrap = { engineUrl: 'http://e', engineToken: 't', llmKeys: {} } as unknown as BootstrapConfig;
    buildRuntimeConfig(bootstrap, settings, catalog);
    buildRuntimeConfig(bootstrap, settings, catalog);
    warn.mockRestore();
    const groups = curatorFallbacks(d, { since: '', until: '9999' }).groups;
    expect(groups).toMatchObject([{ service: 'model-setting', failed: 'wikiPageModel "[[Gone Model]]"', attention: true, count: 2,
      fell_back_to: { 'the home model': 2 } }]);
    expect(groups[0]!.line).toBe('Model settings: wikiPageModel "[[Gone Model]]" matches no enabled model (seen 2 times). The home model was used instead.');
  });
});

describe('the Engine\'s record', () => {
  it('is read through usage-report, and says when an older Engine keeps none or the read failed', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const read = await engineFallbacks({ usageReport: async (args) => { asked.push(args); return { data: { groups: [], totals: {}, fallbacks: [engineGroup()] }, warnings: [] }; } },
      { since: 'a', until: 'b' });
    expect(asked).toEqual([{ since: 'a', until: 'b', include_fallbacks: true, limit: 1 }]);
    const capped = await engineFallbacks({ usageReport: async () => ({ data: { groups: [], totals: {}, fallbacks: [engineGroup()], fallback_group_count: 53 }, warnings: [] }) },
      { since: 'a', until: 'b' });
    expect(capped.omitted).toBe(52);
    expect(read).toEqual({ read: 'read', groups: [{ ...engineGroup(), source: 'engine' }], omitted: 0 });
    expect(await engineFallbacks({ usageReport: async () => ({ data: { groups: [], totals: {} }, warnings: [] }) }, { since: 'a', until: 'b' }))
      .toEqual({ read: 'not_reported', groups: [], omitted: 0 });
    expect(await engineFallbacks({ usageReport: async () => { throw new Error('Engine unreachable'); } }, { since: 'a', until: 'b' }))
      .toEqual({ read: 'unavailable', groups: [], omitted: 0, error: 'Engine unreachable' });
  });

  it('merges with the Curator\'s, needing attention first', () => {
    const quiet = { ...engineGroup({ attention: false, count: 40, failed: 'duckduckgo' }), source: 'engine' as const };
    const loud = { ...engineGroup({ count: 1 }), source: 'curator' as const };
    expect(mergeFallbacks([quiet], [loud]).map(g => g.failed)).toEqual(['exa', 'duckduckgo']);
  });
});

describe('the journal\'s marks', () => {
  const now = new Date('2026-11-29T12:00:00.000Z');

  it('start a day back, never more than a week back, and move only after an entry', async () => {
    const d = migrated();
    expect(journalFallbackStart(d, 'curator', now)).toBe('2026-11-28T12:00:00.000Z');
    d.prepare("INSERT INTO fallback_journal_marks (source, through) VALUES ('engine', '2026-10-01T00:00:00.000Z')").run();
    expect(journalFallbackStart(d, 'engine', now)).toBe('2026-11-22T12:00:00.000Z');
  });

  it('report each fallback once, and keep the Engine\'s for later when it could not be read', async () => {
    const d = migrated();
    recordFallbackEvent(d, { service: 'wiki-gap-fill', failed: '"Harbor Lights"', fallback: 'built without leads', reason: 'timeout', attention: false },
      new Date('2026-11-29T11:00:00.000Z'));
    const down = { usageReport: async () => { throw new Error('Engine unreachable'); } };
    const first = await journalFallbacks(d, down, now);
    expect(first.groups.map(g => g.service)).toEqual(['wiki-gap-fill']);
    expect(first.engineError).toBe('Engine unreachable');
    expect(first.until).toBe('2026-11-29T11:58:00.000Z');
    markJournalFallbacksReported(d, first);
    expect(journalFallbackStart(d, 'curator', now)).toBe('2026-11-29T11:58:00.000Z');
    expect(journalFallbackStart(d, 'engine', now)).toBe('2026-11-28T12:00:00.000Z');

    const second = await journalFallbacks(d, { usageReport: async () => ({ data: { groups: [], totals: {}, fallbacks: [] }, warnings: [] }) },
      new Date('2026-11-29T13:00:00.000Z'));
    expect(second.groups).toEqual([]);
  });
});

describe('wiki builds that carry on without a read (#757)', () => {
  const evidence = {
    project: { id: 'p1', title: 'Harbor Lights', file_path: 'Projects/Harbor Lights.md', status: 'in-progress' },
    tasks: { open: [], overdue: [], blocked: [], upcoming: [], backlog: [], done_recent: [] },
    notes: [], signals: { overdue_count: 0, blocked_count: 0, churn_rate: 0 },
    meetings: { recent: [], upcoming: [] }, contacts: { people: [], companies: [] },
    existing_wiki: { home_id: null, subpages: [] },
    synthesis_hints: { suggested_reads: [], overdue_task_ids: [], recently_done_ids: [] },
    evidence_hash: 'h', generated_at: '2026-11-29T00:00:00Z',
  };
  const project = { id: 'p1', title: 'Harbor Lights', file_path: 'Projects/Harbor Lights.md', status: 'in-progress' };
  const timedOut = async () => { throw new Error('Engine request timed out after 30000ms'); };

  it('records a home built without its memories or its related-note leads', async () => {
    const { projectMemories, gatherGapFillCandidates } = await import('../src/home-evidence.js');
    const d = migrated();
    installFallbackStore(d);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const engine = { listMemoriesWithTotal: timedOut, semanticRelated: timedOut } as never;
    expect(await projectMemories(engine, project as never, evidence as never, [], [], null, false, undefined)).toEqual([]);
    expect(await gatherGapFillCandidates(engine, { semanticGapFill: true, semanticGapFillLimit: 5 } as never, project as never, evidence as never)).toEqual([]);
    warn.mockRestore();
    expect(curatorFallbacks(d, { since: '', until: '9999' }).groups.map(g => [g.service, g.failed, g.reason, g.attention]).sort()).toEqual([
      ['wiki-gap-fill', '"Harbor Lights"', 'timeout', false],
      ['wiki-memories', '"Harbor Lights"', 'timeout', false],
    ]);
  });
});

describe('dossiers that carry on without a read (#770)', () => {
  const timedOut = async () => { throw new Error('Engine request timed out after 30000ms'); };

  it('records a dry run\'s estimate made without recent search costs, a company read without its aliases, and links kept unchecked', async () => {
    const { recentSearchUsd, vaultLinkTitles } = await import('../src/dossier/build.js');
    const { searchDossierWeb } = await import('../src/dossier/web.js');
    const d = migrated();
    installFallbackStore(d);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await recentSearchUsd({ engine: { usageReport: timedOut } } as never)).toBeNull();
    const engine = {
      webSearch: async () => ({ provider: 'exa', results: [{ title: 'Dana Whitfield joins Northwind', url: 'https://example.com/a', snippet: 'Dana Whitfield of Northwind.' }] }),
      fetchUrl: timedOut, findNodesByExactTitle: timedOut, getNode: timedOut,
    };
    const plan = { wanted: true, on: true, reason: null, query: 'Dana Whitfield Northwind', names: ['Dana Whitfield'], companies: ['Northwind'], who: 'Dana Whitfield at Northwind' };
    const web = await searchDossierWeb(engine as never, { webSearchResults: 5, webFetchTop: 1, webFetchCharCap: 4000 }, plan, false);
    // The company's own name still matches: only its aliases were lost.
    expect(web.results).toHaveLength(1);
    expect(await vaultLinkTitles({ countTitled: timedOut }, ['Fabrikam', 'Priya'], 'Dana Whitfield Dossier')).toEqual(new Set(['fabrikam', 'priya']));
    warn.mockRestore();
    const groups = curatorFallbacks(d, { since: '', until: '9999' }).groups;
    expect(groups.map(g => [g.service, g.failed, g.reason, g.attention]).sort()).toEqual([
      ['dossier-aliases', '"Northwind"', 'timeout', false],
      ['dossier-links', '"Dana Whitfield Dossier"', 'timeout', false],
      ['dossier-search-cost', 'recent web searches', 'timeout', false],
    ]);
    expect(groups.map(g => g.line).sort()).toEqual([
      'Dossier estimates: what recent web searches cost could not be read once (timeout). The default estimate was used.',
      'Dossiers: the aliases of "Northwind" could not be read once (timeout). Web results were matched by its name alone.',
      'Dossiers: whether the links on "Dana Whitfield Dossier" name notes the vault has could not be checked once (timeout). Those links were kept as written.',
    ]);
  });
});
