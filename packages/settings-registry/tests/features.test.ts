import { describe, expect, it } from 'vitest';
import {
  ADVANCED_SETTING_KEYS,
  FEATURES,
  FEATURE_DOMAINS,
  featureChanges,
  featureStateChange,
  MODEL_JOBS,
  descriptorsFor,
  effectiveSettings,
  modelJobs,
  resolveModelRef,
  settingsFeatures,
} from '../src/index.js';
import type { FeatureInput, FeatureRow, ModelCatalogEntry, ModelJobDomain } from '../src/index.js';

const CATALOG: ModelCatalogEntry[] = [
  { title: 'Qwen3.7 Plus', provider: 'openrouter', model: 'qwen/qwen3.7-plus', enabled: true },
  { title: 'DeepSeek V4.1 Flash', provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash', enabled: true },
  { title: 'Auto Router', provider: 'openrouter', model: 'openrouter/auto', enabled: true },
  { title: 'Claude Sonnet 4.6', provider: 'anthropic', model: 'claude-sonnet-4-6', enabled: true },
  { title: 'Qwen 3.7 Plus', provider: 'fireworks', model: 'accounts/fireworks/models/qwen3p7-plus', enabled: true },
  { title: 'GPT-OSS 120B', provider: 'fireworks', model: 'accounts/fireworks/models/gpt-oss-120b', enabled: true },
];

type Stored = { curator?: Record<string, unknown>; engine?: Record<string, unknown>; vault?: Record<string, unknown> };

/** The table's input for these stored settings, as get-settings builds it. */
function inputFor(stored: Stored = {}): FeatureInput {
  const jobDomains: ModelJobDomain[] = ['curator', 'engine', 'chat'];
  const effective = (d: 'curator' | 'engine' | 'vault' | 'chat') => effectiveSettings<Record<string, unknown>>(d, (stored as Record<string, Record<string, unknown>>)[d] ?? {});
  const jobs = modelJobs({
    effective: Object.fromEntries(jobDomains.map(d => [d, effective(d)])),
    stored,
    resolve: ref => resolveModelRef(CATALOG, ref),
  });
  return {
    effective: { curator: effective('curator'), engine: effective('engine'), vault: effective('vault') },
    stored: { curator: stored.curator ?? {}, engine: stored.engine ?? {} },
    jobs,
  };
}

/** The features for these stored settings, as get-settings would compute them. */
function features(stored: Stored = {}): FeatureRow[] {
  const jobDomains: ModelJobDomain[] = ['curator', 'engine', 'chat'];
  const effective = (d: 'curator' | 'engine' | 'vault' | 'chat') => effectiveSettings<Record<string, unknown>>(d, (stored as Record<string, Record<string, unknown>>)[d] ?? {});
  const jobs = modelJobs({
    effective: Object.fromEntries(jobDomains.map(d => [d, effective(d)])),
    stored,
    resolve: ref => resolveModelRef(CATALOG, ref),
  });
  return settingsFeatures({
    effective: { curator: effective('curator'), engine: effective('engine'), vault: effective('vault') },
    stored: { curator: stored.curator ?? {}, engine: stored.engine ?? {} },
    jobs,
  });
}
const row = (rows: FeatureRow[], feature: string): FeatureRow => {
  const found = rows.find(r => r.feature === feature);
  if (!found) throw new Error(`no feature ${feature}`);
  return found;
};

/** Production's stored settings on 2026-12-13 (Curator v86, Engine v22), prompts left out. */
const PROD: Stored = {
  curator: {
    conversationCaptureMode: 'live', conversationSweepEnabled: true, dailyBudgetCents: 900, memorySweepCap: 75,
    memorySweepEnabled: true, memorySweepTypes: ['meeting', 'daily-note', 'note'], orgSweepEnabled: true, orgTypeCap: 200,
    orgTypeExclude: ['wiki', 'transcript'], projectHomeProvenanceEnabled: true, reconcilePairCap: 500,
    topicEarlyRefreshEnabled: true, linkSweepEnabled: true, linkSweepMode: 'apply', linkSweepNoteCap: 150, dossierBodyReads: 0,
    conversationCaptureCoverageMaxTokens: 4000, conversationCaptureCoverageModel: 'Qwen3.7 Plus',
    conversationCapturePlannerMaxTokens: 3998, fieldGuessModel: 'Qwen3.7 Plus', homeMaxTokens: 24000,
    memorySweepModel: 'Qwen3.7 Plus', model: 'Qwen3.7 Plus', orgSweepMaxTokens: 8000, orgSweepModel: 'Qwen3.7 Plus',
    reasoningEffort: 'high', wikiHomeMaxTokens: 32000, wikiHomeModel: 'Qwen3.7 Plus', wikiHomeReasoningBudget: 16000,
    wikiPageModel: 'Qwen3.7 Plus', wikiPageReasoningEffort: 'low', wikiPlanningMaxTokens: 32000,
    wikiPlanningModel: 'DeepSeek V4.1 Flash',
  },
  engine: {
    excludeDirs: ['Templates'], memoryConsolidationModel: 'Qwen3.7 Plus', normalizeCron: '0 3 * * *',
    visionModel: 'Auto Router', memoryMergeScores: 'record',
  },
};

describe('the features table (#756)', () => {
  it('gives every curator and engine key one owner, or lists it as advanced', () => {
    for (const domain of FEATURE_DOMAINS) {
      const owners = new Map<string, string[]>();
      for (const f of FEATURES.filter(x => x.domain === domain)) {
        for (const key of f.keys) owners.set(key, [...(owners.get(key) ?? []), f.feature]);
      }
      for (const key of ADVANCED_SETTING_KEYS[domain]) owners.set(key, [...(owners.get(key) ?? []), 'advanced']);
      const keys = descriptorsFor(domain).map(d => d.key);
      for (const key of keys) expect(owners.get(key), `${domain}.${key}`).toHaveLength(1);
      for (const key of owners.keys()) expect(keys, `${domain}.${key} is no registry key`).toContain(key);
    }
  });

  it('reads only keys that exist, and runs only jobs the model jobs table has', () => {
    const jobIds = new Set(MODEL_JOBS.map(j => j.job));
    for (const f of FEATURES) {
      for (const key of f.alsoReads ?? []) {
        const [domain, name] = key.startsWith('vault.') ? ['vault' as const, key.slice(6)] : [f.domain, key];
        expect(descriptorsFor(domain).map(d => d.key), `${f.feature} reads ${key}`).toContain(name);
      }
      for (const job of f.jobs ?? []) expect(jobIds.has(job), `${f.feature} runs ${job}`).toBe(true);
      if (f.states) expect(f.state, `${f.feature} has states but no state reader`).toBeDefined();
    }
  });

  it('flags nothing on a fresh install, and says what the defaults do', () => {
    const rows = features();
    expect(rows.flatMap(r => (r.notices ?? []).map(n => `${r.feature}: ${n}`))).toEqual([]);
    expect(row(rows, 'memories-from-notes').state?.id).toBe('off');
    expect(row(rows, 'wiki-upkeep')).toMatchObject({ state: { id: 'off' }, summary: 'project and topic wikis are built only when you ask' });
    expect(row(rows, 'stale-project-nudge').state?.id).toBe('inactive');
    expect(row(rows, 'filing-notes').summary).toBe('notes are not moved at night (orgSweepEnabled is off)');
    expect(row(rows, 'filling-fields').state?.id).toBe('on');
    expect(row(rows, 'spending').summary).toBe('the Curator\'s model work up to $1.00 a day; on-demand runs up to $5.00 a day, apart from it');
    expect(row(rows, 'prompts').summary).toBe('all built-in');
  });

  describe('on production\'s settings (2026-12-13)', () => {
    const rows = features(PROD);

    it('flags what is set on but does nothing, and levels a model ignores', () => {
      const notices = Object.fromEntries(rows.filter(r => r.notices).map(r => [r.feature, r.notices]));
      expect(notices).toEqual({
        'early-topic-refresh': ['topicEarlyRefreshEnabled is on, but the early check runs only during wiki upkeep, which is off'],
        'wiki-builds': ['Wiki pages: reasoning "low" has no effect on Qwen3.7 Plus, which honors only "none"'],
        defaults: ['reasoningEffort "high" has no effect on Qwen3.7 Plus, which honors only "none"; 9 jobs run on it with this setting'],
        'reading-attachments': ['visionModel (Auto Router) is not used while visionProvider is "gemini"'],
      });
      expect(row(rows, 'early-topic-refresh').state?.id).toBe('inactive');
      // Inactive, but at its default value: no notice.
      expect(row(rows, 'stale-project-nudge')).toMatchObject({
        state: { id: 'inactive' },
        summary: 'when you start a sweep of every wiki, sets a project\'s status to "backlog" when its wiki is more than 14 days old, '
          + 'except projects that are backlog, done or dropped; the nightly run skips it while wiki upkeep is off',
      });
    });

    it('says what each nightly feature does, in words', () => {
      expect(row(rows, 'memories-from-notes')).toMatchObject({
        state: { id: 'on', label: 'On' },
        summary: 'changed meeting, daily-note and note notes, up to 50 notes and 75 memories a night (3 per note), re-checking a note\'s memories when it changes; Qwen3.7 Plus, 4,000 tokens a call',
      });
      expect(row(rows, 'adding-links')).toMatchObject({
        state: { id: 'apply', label: 'Adding links' },
        summary: 'adds links nightly to people (names of two or more words) and companies; new notes first, then those it has never read, fewest links first, up to 150 notes a run; skips notes edited in the last 30 minutes. Other matches are listed in the journal',
      });
      expect(row(rows, 'filing-notes').summary).toBe('moves typed notes from the vault root (not its subfolders) to their kind\'s folder, up to 25 a night; never moves CLAUDE.md');
      expect(row(rows, 'typing-notes').summary).toBe('gives untyped notes a type, up to 200 a night, anywhere outside the settings folder; never wiki or transcript; Qwen3.7 Plus, 8,000 tokens a call');
      expect(row(rows, 'notes-from-chats').state).toEqual({ id: 'on', label: 'Live' });
      expect(row(rows, 'spending').summary).toBe('the Curator\'s model work up to $9.00 a day; on-demand runs up to $5.00 a day, apart from it');
    });

    it('describes builds with their models and caps', () => {
      const builds = row(rows, 'wiki-builds');
      expect(builds.state).toBeNull();
      expect(builds.summary).toContain('read up to 10 meetings and 6 notes in full (no length cut), plus up to 15 related notes that aren\'t linked (3 read in full)');
      expect(builds.summary).toContain('Planning: DeepSeek V4.1 Flash, 32,000 tokens; pages: Qwen3.7 Plus, 32,000 tokens; home and dossiers: Qwen3.7 Plus, 32,000 tokens, reasoning budget 16,000');
      expect(builds.models?.map(m => m.model)).toEqual(['DeepSeek V4.1 Flash', 'Qwen3.7 Plus', 'Qwen3.7 Plus']);
      expect(row(rows, 'dossiers').summary).toMatch(/^read no meetings or notes in full, only their titles;/);
    });

    it('describes the Engine\'s features', () => {
      expect(row(rows, 'reading-attachments').summary).toBe('images read by Gemini 2.5 Flash, scanned PDFs by Gemini 2.5 Flash, audio transcribed by Deepgram Nova-3');
      expect(row(rows, 'nightly-tidy').summary).toBe('re-renders notes in the Engine\'s format every day at 03:00, skipping notes edited in the last 60 minutes');
      expect(row(rows, 'folders-left-out').summary).toBe('the Engine ignores notes under Templates');
      expect(row(rows, 'merging-memories').summary).toMatch(/^Qwen3.7 Plus decides .*\(the #775 trial\)$/);
    });
  });

  it('calls a memory sweep with nothing to read "on, reading nothing"', () => {
    const r = row(features({ curator: { memorySweepEnabled: true } }), 'memories-from-notes');
    expect(r.state).toEqual({ id: 'reads-nothing', label: 'On, reading nothing' });
    expect(r.notices).toEqual(['memorySweepEnabled is on, but memorySweepTypes and memorySweepPaths are both empty, so the sweep reads no notes']);
  });

  it('reads the explicit switches for filing notes and filling fields (#756)', () => {
    const rows = features({ curator: { orgSweepEnabled: true, orgMoveEnabled: false, fieldGuessEnabled: false } });
    expect(row(rows, 'filing-notes')).toMatchObject({ state: { id: 'off' }, summary: 'notes are not moved at night (orgMoveEnabled is off)' });
    expect(row(rows, 'typing-notes').state?.id).toBe('on');
    expect(row(rows, 'filling-fields')).toMatchObject({ state: { id: 'off' }, summary: 'empty fields are not filled at night (fieldGuessEnabled is off)' });
    expect(row(features(), 'filling-fields').summary).not.toContain('no switch');
  });

  it('shows the hidden off switches', () => {
    const rows = features({ curator: { orgSweepEnabled: true, orgMovePaths: [], fieldGuessCap: 0 } });
    expect(row(rows, 'filing-notes')).toMatchObject({ state: { id: 'off' }, summary: 'notes are not moved: orgMovePaths is empty' });
    expect(row(rows, 'typing-notes').state?.id).toBe('on');
    expect(row(rows, 'filling-fields')).toMatchObject({ state: { id: 'off' }, summary: 'empty fields are not filled at night (fieldGuessCap is 0)' });
  });

  it('describes a feature that is off by what it would do when turned on', () => {
    const r = row(features({ curator: { linkSweepEnabled: false, linkSweepMode: 'apply' } }), 'adding-links');
    expect(r).toMatchObject({ state: { id: 'off' }, summary: 'set to add links when turned on' });
    expect(r.notices).toBeUndefined();
  });

  it('flags the wiki stage settings that fail every build', () => {
    const notices = (curator: Record<string, unknown>) => row(features({ curator }), 'wiki-builds').notices ?? [];
    expect(notices({ wikiHomeModel: 'Qwen3.7 Plus', wikiHomeReasoningBudget: 8000, wikiHomeReasoningEffort: 'medium' })).toEqual([
      'Wiki homes and dossiers: wiki builds fail: wikiHomeReasoningBudget is set and wikiHomeReasoningEffort is "medium"; a budget replaces the level, so set the level to inherit or provider-default',
    ]);
    expect(notices({ wikiHomeModel: 'Qwen3.7 Plus', wikiHomeReasoningBudget: 16000 })).toEqual([
      'Wiki homes and dossiers: wiki builds fail: wikiHomeReasoningBudget (16,000) must be below the stage\'s output cap (16,000)',
    ]);
    // The default model is Claude Sonnet 4.6, on Anthropic.
    expect(notices({ wikiPageReasoningBudget: 8000 })).toEqual([
      'Wiki pages: wiki builds fail: a reasoning budget works only on OpenRouter models, and this stage runs on Claude Sonnet 4.6',
    ]);
    expect(notices({ wikiPlanningReasoningEffort: 'low' })).toEqual([
      'Wiki planning: wiki builds fail: Claude Sonnet 4.6 is an Anthropic model, which takes no reasoning level here; set wikiPlanningReasoningEffort to inherit or provider-default',
    ]);
  });

  it('flags a level a wiki stage inherits from reasoningEffort when its model ignores it, unless a budget replaces it', () => {
    const rows = features({ curator: { reasoningEffort: 'high', model: 'Qwen3.7 Plus', wikiHomeReasoningBudget: 8000 } });
    expect(row(rows, 'wiki-builds').notices).toEqual([
      'Wiki planning: reasoning "high" (from reasoningEffort) has no effect on Qwen3.7 Plus, which honors only "none"',
      'Wiki pages: reasoning "high" (from reasoningEffort) has no effect on Qwen3.7 Plus, which honors only "none"',
    ]);
    // 8 of the 9 jobs that read it directly (filling fields keeps its own default model) and the two wiki stages left at inherit.
    expect(row(rows, 'defaults').notices).toEqual([
      'reasoningEffort "high" has no effect on Qwen3.7 Plus, which honors only "none"; 10 jobs run on it with this setting',
    ]);
    expect(row(features({ curator: { reasoningEffort: 'high', model: 'Qwen3.7 Plus', wikiPageReasoningEffort: 'provider-default', wikiPlanningReasoningEffort: 'none', wikiHomeReasoningBudget: 8000 } }), 'wiki-builds').notices)
      .toBeUndefined();
  });

  it('calls a link sweep with no kinds to look for inactive', () => {
    const r = row(features({
      curator: { linkSweepEnabled: true, linkSweepMode: 'apply' },
      vault: { projectType: null, personType: null, companyType: null },
    }), 'adding-links');
    expect(r.state).toEqual({ id: 'inactive', label: 'Inactive' });
    expect(r.notices).toEqual(['linkSweepEnabled is on, but linkSweepTargetTypes is empty and the vault map names no project, person or company kind, so the sweep reads nothing']);
    const report = row(features({ curator: { linkSweepEnabled: true }, vault: { projectType: null } }), 'adding-links');
    expect(report.summary).toMatch(/^lists nightly in the journal the mentions of people and companies it could link/);
    expect(row(features({ curator: { linkSweepEnabled: true, linkSweepTargetTypes: ['client'] }, vault: { projectType: null, personType: null, companyType: null } }), 'adding-links').state?.id)
      .toBe('report');
  });

  it('flags the stale-project nudge only when someone set it, and turns it off with no project status field', () => {
    expect(row(features({ curator: { staleProjectDays: 30 } }), 'stale-project-nudge').notices)
      .toEqual(['staleProjectStatus is "backlog": the nightly run skips the nudge while wiki upkeep is off, but a sweep of every wiki you start yourself still applies it']);
    // Preview runs the nightly sweep as a dry run, which never sets a status either.
    expect(row(features({ curator: { staleProjectDays: 30, wikiReconciliationMode: 'dry-run' } }), 'stale-project-nudge')).toMatchObject({
      state: { id: 'inactive' },
      notices: ['staleProjectStatus is "backlog": the nightly run skips the nudge while wiki upkeep is in preview, but a sweep of every wiki you start yourself still applies it'],
    });
    expect(row(features({ curator: { wikiReconciliationMode: 'live' } }), 'stale-project-nudge')).toMatchObject({
      state: { id: 'on' }, summary: 'sets a project\'s status to "backlog" when its wiki is more than 14 days old, except projects that are backlog, done or dropped',
    });
    expect(row(features({ vault: { projectStatusField: null } }), 'stale-project-nudge').state?.id).toBe('off');
  });

  it('passes on a model setting that names no model', () => {
    const r = row(features({ curator: { fieldGuessModel: '[[Nobody]]' } }), 'filling-fields');
    expect(r.notices).toEqual(['Filling fields: "Nobody" matches no enabled model in Settings/Models: fields are not filled until it names an enabled model']);
  });

  it('shows a wiki stage cap of 0 as the homeMaxTokens it falls back to', () => {
    const r = row(features({ curator: { wikiPageMaxTokens: 0, homeMaxTokens: 6000 } }), 'wiki-builds');
    expect(r.summary).toContain('pages: Claude Sonnet 4.6, 6,000 tokens');
  });
});

describe('setting a feature\'s state (#756)', () => {
  it('puts every feature in every state it offers, read back the same way', () => {
    // Wiki upkeep live and a memory sweep scope, so On reads as On rather than Inactive or reading nothing.
    const base: Stored = { curator: { wikiReconciliationMode: 'live', memorySweepTypes: ['meeting'] } };
    for (const f of FEATURES.filter(x => x.sets)) {
      for (const state of Object.keys(f.sets!)) {
        expect(f.states?.map(st => st.id), `${f.feature} sets a state it doesn't list`).toContain(state);
        const change = featureStateChange(f.feature, state, inputFor(base));
        if (!change.ok) throw new Error(change.error);
        expect(change.domain).toBe(f.domain);
        const domain = change.domain;
        const after = features({ ...base, [domain]: { ...(base as Record<string, Record<string, unknown>>)[domain], ...change.patch } });
        expect(row(after, f.feature).state?.id, `${f.feature} → ${state}`).toBe(state);
      }
    }
  });

  it('writes only the keys whose values differ, filling in what an off switch emptied', () => {
    // linkSweepMode is report by default, so only the switch moves.
    expect(featureStateChange('adding-links', 'report', inputFor())).toEqual({ ok: true, domain: 'curator', patch: { linkSweepEnabled: true } });
    expect(featureStateChange('adding-links', 'apply', inputFor())).toEqual({ ok: true, domain: 'curator', patch: { linkSweepEnabled: true, linkSweepMode: 'apply' } });
    expect(featureStateChange('filing-notes', 'on', inputFor({ curator: { orgMovePaths: [] } }))).toEqual({
      ok: true, domain: 'curator', patch: { orgSweepEnabled: true, orgMovePaths: ['/'] },
    });
    expect(featureStateChange('filling-fields', 'on', inputFor({ curator: { fieldGuessCap: 0 } }))).toEqual({
      ok: true, domain: 'curator', patch: { fieldGuessCap: 25 },
    });
    expect(featureStateChange('filling-fields', 'off', inputFor({ curator: { fieldGuessEnabled: false } }))).toEqual({ ok: true, domain: 'curator', patch: {} });
    expect(featureStateChange('stale-project-nudge', 'on', inputFor())).toEqual({ ok: true, domain: 'curator', patch: {} });
    expect(featureStateChange('feature-notes', 'on', inputFor())).toEqual({ ok: true, domain: 'engine', patch: { featureNotes: true } });
  });

  it('says why a state can\'t be set', () => {
    const error = (feature: string, state: string) => {
      const change = featureStateChange(feature, state, inputFor());
      return change.ok ? null : change.error;
    };
    expect(error('nobody', 'on')).toMatch(/^No feature "nobody"\. Features with states you can set: journal, wiki-upkeep, /);
    expect(error('wiki-builds', 'on')).toBe('Wiki builds has no states to set; change its settings instead: ' + FEATURES.find(f => f.feature === 'wiki-builds')!.keys.join(', ') + '.');
    expect(error('memories-from-notes', 'reads-nothing')).toBe('Memories from notes: "On, reading nothing" is a state the settings put it in, not one you can set. You can set: off (Off), on (On).');
    expect(error('nightly-tidy', 'on')).toBe('Nightly tidy: "On" is a state the settings put it in, not one you can set. You can set: off (Off).');
    expect(error('adding-links', 'maybe')).toBe('Adding links has no state "maybe". You can set: off (Off), report (Report only), apply (Adding links).');
  });

  it('lists the features a change moves, with what they do after it', () => {
    const before = features(PROD);
    const report = features({ ...PROD, curator: { ...PROD.curator, linkSweepMode: 'report' } });
    expect(featureChanges(before, report)).toEqual([{
      feature: 'adding-links', label: 'Adding links', state_from: 'Adding links', state_to: 'Report only',
      summary: 'lists nightly in the journal the mentions of people, companies and projects it could link, and changes no note; new notes first, then those it has never read, fewest links first, up to 150 notes a run; skips notes edited in the last 30 minutes',
    }]);
    // A cap moves only the sentence; turning the whole sweep off moves filing notes too.
    const capped = featureChanges(before, features({ ...PROD, curator: { ...PROD.curator, orgTypeCap: 50 } }));
    expect(capped.map(c => [c.feature, c.state_to])).toEqual([['typing-notes', undefined]]);
    const sweepOff = featureChanges(before, features({ ...PROD, curator: { ...PROD.curator, orgSweepEnabled: false } }));
    expect(sweepOff.map(c => [c.feature, c.state_from, c.state_to])).toEqual([['typing-notes', 'On', 'Off'], ['filing-notes', 'On', 'Off']]);
  });

  it('lists each feature\'s states with the ones a caller may set (Codex, #817)', () => {
    const rows = features();
    expect(row(rows, 'adding-links').states).toEqual([
      { id: 'off', label: 'Off', settable: true }, { id: 'report', label: 'Report only', settable: true },
      { id: 'apply', label: 'Adding links', settable: true }, { id: 'inactive', label: 'Inactive', settable: false },
    ]);
    expect(row(rows, 'nightly-tidy').states?.filter(st => st.settable).map(st => st.id)).toEqual(['off']);
    expect(row(rows, 'wiki-builds')).not.toHaveProperty('states');
  });
});

