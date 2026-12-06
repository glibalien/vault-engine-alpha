import { describe, expect, it } from 'vitest';
import {
  CURATOR_DESCRIPTORS,
  descriptorsFor,
  effectiveSettings,
  MODEL_JOBS,
  modelJobChanges,
  modelJobs,
  modelKeyChain,
  resolveModelRef,
} from '../src/index.js';
import type { ModelCatalogEntry, ModelJobDomain, ModelJobInput, ModelJobRow, SettingIssue } from '../src/index.js';

const CATALOG: ModelCatalogEntry[] = [
  { title: 'Qwen 3.7 Plus', provider: 'fireworks', model: 'accounts/fireworks/models/qwen3p7-plus', enabled: true },
  { title: 'Claude Sonnet 4.6', provider: 'anthropic', model: 'claude-sonnet-4-6', enabled: true },
  { title: 'GPT-OSS 120B', provider: 'fireworks', model: 'accounts/fireworks/models/gpt-oss-120b', enabled: true },
  { title: 'Alpha', provider: 'openrouter', model: 'acme/alpha', enabled: true },
  { title: 'Beta', provider: 'openrouter', model: 'acme/beta', enabled: true },
  { title: 'Vista', provider: 'openai', model: 'vista-1', enabled: true, vision: true },
  { title: 'Lens', provider: 'openrouter', model: 'acme/lens', enabled: true, vision: true },
  { title: 'Retired', provider: 'openrouter', model: 'acme/retired', enabled: false },
];

/** The table for these stored settings, as get-settings would compute it. */
function table(
  stored: Partial<Record<ModelJobDomain, Record<string, unknown>>> = {},
  options: { issues?: ModelJobInput['issues']; catalog?: ModelCatalogEntry[] } = {},
): ModelJobRow[] {
  const domains: ModelJobDomain[] = ['curator', 'engine', 'chat'];
  return modelJobs({
    effective: Object.fromEntries(domains.map(d => [d, effectiveSettings(d, stored[d] ?? {})])),
    stored,
    resolve: ref => resolveModelRef(options.catalog ?? CATALOG, ref),
    ...(options.issues ? { issues: options.issues } : {}),
  });
}
const row = (rows: ModelJobRow[], job: string): ModelJobRow => rows.find(r => r.job === job)!;

describe('which model each job uses (#568)', () => {
  it('shows a job with no model of its own on the model it inherits', () => {
    const rows = table({ curator: { model: '[[Alpha]]', wikiPageModel: null } });
    expect(row(rows, 'wiki-pages')).toMatchObject({
      key: 'wikiPageModel', ref: 'Alpha', source: 'inherited', inherited_from: 'model',
      model: { title: 'Alpha', provider: 'openrouter', model: 'acme/alpha' },
      max_tokens: [{ key: 'wikiPageMaxTokens', value: 32000 }],
      reasoning: [{ key: 'wikiPageReasoningEffort', value: 'inherit' }, { key: 'wikiPageReasoningBudget', value: 0 }],
    });
    expect(row(rows, 'wiki-pages')).not.toHaveProperty('unresolved');
  });

  it('tells a job\'s own setting from a default', () => {
    const rows = table({ curator: { model: '[[Alpha]]', memorySweepModel: '[[Beta]]' } });
    expect(row(rows, 'memory-sweep')).toMatchObject({ source: 'explicit', ref: 'Beta', model: { title: 'Beta' } });
    expect(row(rows, 'field-guess')).toMatchObject({ source: 'default', ref: 'GPT-OSS 120B' });
  });

  it('follows the coverage check through the capture model, then the main model', () => {
    expect(modelKeyChain('curator', 'conversationCaptureCoverageModel'))
      .toEqual(['conversationCaptureCoverageModel', 'conversationCaptureModel', 'model']);
    const rows = table({ curator: { model: '[[Alpha]]', conversationCaptureModel: '[[Beta]]' } });
    expect(row(rows, 'conversation-capture-coverage'))
      .toMatchObject({ source: 'inherited', inherited_from: 'conversationCaptureModel', model: { title: 'Beta' } });
    expect(modelKeyChain('curator', 'fieldGuessModel')).toEqual(['fieldGuessModel']);
  });

  it('declares a fallback on every nullable Curator model setting, and only there', () => {
    for (const d of CURATOR_DESCRIPTORS) {
      const nullableModel = d.type.kind === 'model-ref' && d.type.nullable === true;
      expect(d.inheritsFrom !== undefined, d.key).toBe(nullableModel);
      if (d.inheritsFrom) expect(descriptorsFor('curator').some(o => o.key === d.inheritsFrom), d.key).toBe(true);
    }
  });

  it('lists every model setting of the three domains as some job\'s', () => {
    const keys = new Set(MODEL_JOBS.flatMap(job => job.key === null ? [] : modelKeyChain(job.domain, job.key)));
    for (const domain of ['curator', 'engine', 'chat'] as const) {
      for (const d of descriptorsFor(domain).filter(d => d.type.kind === 'model-ref')) expect(keys.has(d.key), d.key).toBe(true);
    }
  });

  it('shows the last good model in effect beside a refused value\'s issue', () => {
    const issues: Partial<Record<ModelJobDomain, SettingIssue[]>> = { curator: [
      { key: 'wikiHomeModel', code: 'SETTINGS_MODEL_REF_UNRESOLVED', message: 'Model reference "[[Nope]]" does not resolve' },
    ] };
    const rows = table({ curator: { wikiHomeModel: '[[Beta]]' } }, { issues });
    expect(row(rows, 'wiki-home')).toMatchObject({
      ref: 'Beta', model: { title: 'Beta' }, issue: 'Model reference "[[Nope]]" does not resolve',
    });
  });

  it('says what runs when a stored model was disabled since', () => {
    const rows = table({ curator: { model: '[[Alpha]]', orgSweepModel: '[[Retired]]', fieldGuessModel: '[[Retired]]' } });
    expect(row(rows, 'note-typing')).toMatchObject({
      ref: 'Retired', model: { title: 'Alpha' },
      unresolved: '"Retired" matches no enabled model in Settings/Models, so it runs on the Curator\'s main model (Alpha) instead',
    });
    expect(row(rows, 'field-guess')).toMatchObject({ ref: 'Retired', model: null });
    expect(row(rows, 'field-guess').unresolved).toContain('fields are not filled');
    const main = table({ curator: { model: '[[Retired]]' } });
    expect(row(main, 'wiki-pages')).toMatchObject({ model: { title: 'Claude Sonnet 4.6' } });
    expect(row(main, 'wiki-pages').unresolved).toContain('runs on the default (Claude Sonnet 4.6)');
  });

  it('marks visionModel unused and names Gemini when vision goes through Gemini', () => {
    const rows = table({ engine: { visionProvider: 'gemini', visionModel: '[[Vista]]' } });
    for (const job of ['images', 'scanned-pdfs']) {
      expect(row(rows, job)).toMatchObject({
        key: 'visionModel', source: 'fixed', model: { title: 'Gemini 2.5 Flash', provider: 'gemini' },
        inactive: 'visionProvider is "gemini", so visionModel is not used',
      });
    }
    expect(row(table({ engine: { visionProvider: 'claude' } }), 'images'))
      .toMatchObject({ model: { title: 'Claude Sonnet 4.6', provider: 'anthropic' } });
  });

  it('sends scanned PDFs to Gemini when the vision model\'s provider takes no PDFs', () => {
    const pdfs = table({ engine: { visionProvider: 'model', visionModel: '[[Lens]]' } });
    expect(row(pdfs, 'images')).toMatchObject({ source: 'explicit', model: { title: 'Lens' } });
    expect(row(pdfs, 'scanned-pdfs')).toMatchObject({
      source: 'fixed', model: { title: 'Gemini 2.5 Flash' }, inactive: 'OpenRouter takes no PDFs, so scanned PDFs go to Gemini',
    });
    const openai = table({ engine: { visionProvider: 'model', visionModel: '[[Vista]]' } });
    expect(row(openai, 'scanned-pdfs')).toMatchObject({ source: 'explicit', model: { title: 'Vista' } });
    expect(row(openai, 'scanned-pdfs')).not.toHaveProperty('inactive');
  });

  it('does not run vision on a model that is not marked for it', () => {
    const rows = table({ engine: { visionProvider: 'model', visionModel: '[[Alpha]]' } });
    expect(row(rows, 'images').model?.title).toBe('Qwen 3.7 Plus');
    expect(row(rows, 'images').unresolved).toContain('"Alpha" is not marked as a vision model');
  });

  it('says which jobs a feature switch turns off, and lists the fixed models', () => {
    const rows = table({ curator: { journalEnabled: false }, engine: { extractionEnabled: false } });
    expect(row(rows, 'journal').inactive).toBe('journalEnabled is off, so no journal entries are written');
    expect(row(rows, 'conversation-capture').inactive).toContain('conversationCaptureMode is off');
    expect(row(rows, 'audio')).toMatchObject({ key: null, source: 'fixed', model: { title: 'Deepgram Nova-3' } });
    expect(row(rows, 'audio').inactive).toContain('extractionEnabled is off');
    expect(row(rows, 'embeddings')).toMatchObject({ source: 'fixed', model: { provider: 'local' } });
    expect(row(rows, 'embeddings')).not.toHaveProperty('inactive');
    // The #775 trial's scorer is listed, off until memoryMergeScores is record.
    expect(row(rows, 'merge-scores')).toMatchObject({ key: null, source: 'fixed', model: { title: 'BGE Reranker Base', provider: 'local' } });
    expect(row(rows, 'merge-scores').inactive).toContain('memoryMergeScores is off');
    expect(row(table({ engine: { memoryMergeScores: 'record' } }), 'merge-scores')).not.toHaveProperty('inactive');
  });

  it('lists every job that inherits a changed main model, and none that sets its own', () => {
    const before = table({ curator: { model: '[[Alpha]]', memorySweepModel: '[[Beta]]' } });
    const after = table({ curator: { model: '[[Claude Sonnet 4.6]]', memorySweepModel: '[[Beta]]' } });
    const moved = modelJobChanges(before, after);
    const inheriting = MODEL_JOBS.filter(job => job.domain === 'curator' && job.key !== null
      && job.key !== 'memorySweepModel' && modelKeyChain('curator', job.key).at(-1) === 'model' && job.key !== 'model')
      .map(job => job.job);
    expect(moved.map(m => m.job).sort()).toEqual(inheriting.sort());
    expect(moved.find(m => m.job === 'wiki-pages')).toEqual({ job: 'wiki-pages', label: 'Wiki pages', from: 'Alpha', to: 'Claude Sonnet 4.6' });
    expect(moved.some(m => m.job === 'memory-sweep' || m.job === 'field-guess')).toBe(false);
  });

  it('counts a job turned off as a change', () => {
    const moved = modelJobChanges(table(), table({ curator: { journalEnabled: false } }));
    expect(moved).toEqual([expect.objectContaining({ job: 'journal', inactive_to: 'journalEnabled is off, so no journal entries are written' })]);
  });

  it('says a chat job\'s model runs only where the chat app has its provider\'s key (Codex, #796)', () => {
    const rows = table({ chat: { defaultModel: '[[Claude Sonnet 4.6]]' } });
    expect(row(rows, 'chat-replies')).toMatchObject({
      model: { title: 'Claude Sonnet 4.6' },
      client_dependent: 'the chat app runs it only with an Anthropic key; without one, it uses the default model, or else the first enabled model it has a key for',
    });
    expect(row(rows, 'chat-titles').client_dependent).toContain('without one, titles are made from the first message');
    expect(row(rows, 'board-requests').client_dependent).toContain('without one, the board composer reports an error');
  });

  it('names no chat model when the chat app\'s own fallback decides it (Codex, #796)', () => {
    const rows = table({ chat: { defaultModel: '[[Retired]]' } });
    expect(row(rows, 'chat-replies')).toMatchObject({ ref: 'Retired', model: null });
    expect(row(rows, 'chat-replies').unresolved).toBe('"Retired" matches no enabled model in Settings/Models: the chat app uses the default (Qwen 3.7 Plus) where it has that model\'s provider key, else the first enabled model it has a key for');
    expect(row(rows, 'chat-replies')).not.toHaveProperty('client_dependent');
  });

  it('sends scanned PDFs to Gemini when vision falls back to a seed model with no PDF input (Codex, #796)', () => {
    const noSeed = CATALOG.filter(entry => entry.title !== 'Qwen 3.7 Plus');
    const rows = table({ engine: { visionProvider: 'model', visionModel: '[[Retired]]' } }, { catalog: noSeed });
    expect(row(rows, 'images')).toMatchObject({ model: { title: 'Qwen 3.7 Plus', provider: 'fireworks' } });
    expect(row(rows, 'scanned-pdfs')).toMatchObject({
      source: 'fixed', model: { title: 'Gemini 2.5 Flash' }, inactive: 'Fireworks takes no PDFs, so scanned PDFs go to Gemini',
    });
  });

  it('gives only the domains asked for', () => {
    const rows = modelJobs({ effective: { chat: effectiveSettings('chat', {}) }, stored: {}, resolve: ref => resolveModelRef(CATALOG, ref) }, ['chat']);
    expect(rows.map(r => r.job)).toEqual(['chat-replies', 'chat-titles', 'board-requests']);
    expect(rows[1]).toMatchObject({ source: 'default', model: { title: 'GPT-OSS 120B' } });
  });
});
