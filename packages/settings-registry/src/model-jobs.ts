// Which model each job uses (#568). About twenty model settings sit across the curator,
// engine and chat domains, many nullable and inheriting, and a few that only apply in one
// mode. This module is the one table of jobs and the one reading of how each picks its
// model, so `get-settings`, the settings notes and an `update-settings` preview say the
// same thing, and the Curator's call sites follow the same fallback chain
// (`modelKeyChain`, from each descriptor's `inheritsFrom`).

import { descriptorsFor, defaultsFor } from './registry.js';
import { FALLBACK_MODELS, normalizeModelRef, type ModelCatalogEntry } from './models.js';
import { PROVIDERS, type ModelProvider } from './providers.js';
import type { SettingIssue } from './types.js';

export type ModelJobDomain = 'curator' | 'engine' | 'chat';
export const MODEL_JOB_DOMAINS: readonly ModelJobDomain[] = ['curator', 'engine', 'chat'];

/**
 * The keys a model setting's job reads, in order: the key, then each key its value inherits
 * from when null (`inheritsFrom`). `conversationCaptureCoverageModel` gives
 * `[conversationCaptureCoverageModel, conversationCaptureModel, model]`.
 */
export function modelKeyChain(domain: ModelJobDomain, key: string): string[] {
  const byKey = new Map(descriptorsFor(domain).map(d => [d.key, d]));
  const chain: string[] = [];
  for (let at: string | undefined = key; at !== undefined && !chain.includes(at); at = byKey.get(at)?.inheritsFrom) {
    chain.push(at);
  }
  return chain;
}

/**
 * What a reader does when a key's value names no enabled catalog model:
 * - `home`: the Curator's nullable keys run on its `model`, as resolved.
 * - `default`: the key's registry default, else a built-in seed model.
 * - `off`: the job does not run (or, for chat titles, makes a title without a model).
 */
type IfUnresolved =
  | { kind: 'home' } | { kind: 'default'; lastResort: string } | { kind: 'off'; what: string } | { kind: 'client' };

function ifUnresolved(domain: ModelJobDomain, key: string): IfUnresolved {
  if (domain === 'curator') {
    if (key === 'model') return { kind: 'default', lastResort: 'Claude Sonnet 4.6' };
    if (key === 'fieldGuessModel') return { kind: 'off', what: 'fields are not filled until it names an enabled model' };
    return { kind: 'home' };
  }
  if (domain === 'chat') {
    if (key === 'titleModel') return { kind: 'off', what: 'titles are made from the first message instead' };
    if (key === 'vizModel') return { kind: 'off', what: 'the board composer reports an error instead' };
    // The chat app picks its fallback by the provider keys it holds, which the Engine can't see.
    return { kind: 'client' };
  }
  return { kind: 'default', lastResort: 'Qwen 3.7 Plus' };
}

/** A model a job runs on that is no catalog entry (Gemini vision, Deepgram, the local embedder). */
interface FixedModel { readonly title: string; readonly provider: string; readonly model: string }
const GEMINI: FixedModel = { title: 'Gemini 2.5 Flash', provider: 'gemini', model: 'gemini-2.5-flash' };
const CLAUDE_VISION: FixedModel = { title: 'Claude Sonnet 4.6', provider: 'anthropic', model: 'claude-sonnet-4-6' };
const DEEPGRAM: FixedModel = { title: 'Deepgram Nova-3', provider: 'deepgram', model: 'nova-3' };
const EMBEDDER: FixedModel = { title: 'Nomic Embed Text v1.5', provider: 'local', model: 'nomic-ai/nomic-embed-text-v1.5' };
const MERGE_SCORER: FixedModel = { title: 'BGE Reranker Base', provider: 'local', model: 'Xenova/bge-reranker-base' };

type Settings = Record<string, unknown>;

/** One job, as the table lists it. */
export interface ModelJob {
  readonly job: string;
  readonly domain: ModelJobDomain;
  readonly label: string;
  /** What the job does, in a sentence. */
  readonly does: string;
  /** The model-ref setting the job reads, or null for a job on a fixed model. */
  readonly key: string | null;
  readonly maxTokensKeys?: readonly string[];
  readonly reasoningKeys?: readonly string[];
  /** Why the job's setting has no effect now, given the domain's settings; null when it does. */
  readonly inactiveWhen?: (settings: Settings) => string | null;
  /** The model the job runs on that no setting names: always, for a job with no key; for one with a
   *  key, in place of its setting's (`resolved`, what the setting's reader would run), with
   *  `replaces` saying why (vision through Gemini, say). */
  readonly fixedWhen?: (settings: Settings, resolved: JobModel | null) => Fixed | null;
  /** A chat job: the chat app runs its model only with that provider's key, and this happens without it. */
  readonly withoutKey?: string;
}

interface Fixed { readonly model: FixedModel; readonly replaces?: string }

const off = (key: string, what: string) => (settings: Settings): string | null =>
  settings[key] === false ? `${key} is off, so ${what}` : null;
const CURATOR_REASONING = ['reasoningEffort'];
const wikiStage = (stage: string): Pick<ModelJob, 'maxTokensKeys' | 'reasoningKeys'> => ({
  maxTokensKeys: [`${stage}MaxTokens`],
  reasoningKeys: [`${stage}ReasoningEffort`, `${stage}ReasoningBudget`],
});
const extractionOff = off('extractionEnabled', 'attachments are read only by the free local extractors');

/** Vision with `visionProvider` other than `model` runs on a fixed model, not `visionModel`. */
function visionFixed(settings: Settings): Fixed | null {
  const model = settings.visionProvider === 'gemini' ? GEMINI : settings.visionProvider === 'claude' ? CLAUDE_VISION : null;
  return model && { model, replaces: `visionProvider is "${String(settings.visionProvider)}", so visionModel is not used` };
}

export const MODEL_JOBS: readonly ModelJob[] = [
  { job: 'wiki-planning', domain: 'curator', label: 'Wiki planning', key: 'wikiPlanningModel', ...wikiStage('wikiPlanning'),
    does: 'Plans a wiki\'s pages, repairs a plan, settles a page\'s scope, and proposes topic wikis.' },
  { job: 'wiki-pages', domain: 'curator', label: 'Wiki pages', key: 'wikiPageModel', ...wikiStage('wikiPage'),
    does: 'Writes a wiki\'s sub-pages and checks them against their rules.' },
  { job: 'wiki-home', domain: 'curator', label: 'Wiki homes and dossiers', key: 'wikiHomeModel', ...wikiStage('wikiHome'),
    does: 'Writes a wiki\'s home page, and every dossier.' },
  { job: 'topic-refresh-check', domain: 'curator', label: 'Topic refresh check', key: 'topicEarlyRefreshAssessmentModel',
    maxTokensKeys: ['topicEarlyRefreshAssessmentMaxTokens'], reasoningKeys: CURATOR_REASONING,
    inactiveWhen: off('topicEarlyRefreshEnabled', 'topic wikis are rebuilt on their schedule only'),
    does: 'Decides whether new web results matter enough to rebuild a topic wiki early.' },
  { job: 'memory-sweep', domain: 'curator', label: 'Memories from notes', key: 'memorySweepModel',
    maxTokensKeys: ['memorySweepMaxTokens'], reasoningKeys: CURATOR_REASONING,
    does: 'Draws memories from notes, nightly and in extract-memories runs, and names who memories are about (guess-memory-subjects).' },
  { job: 'conversation-sweep', domain: 'curator', label: 'Memories from chats', key: 'conversationSweepModel',
    maxTokensKeys: ['conversationSweepMaxTokens'], reasoningKeys: CURATOR_REASONING,
    inactiveWhen: off('conversationSweepEnabled', 'no memories are drawn from chats'),
    does: 'Draws memories from finished chats.' },
  { job: 'conversation-capture', domain: 'curator', label: 'Notes from chats', key: 'conversationCaptureModel',
    maxTokensKeys: ['conversationCapturePlannerMaxTokens', 'conversationCaptureComposerMaxTokens'], reasoningKeys: CURATOR_REASONING,
    inactiveWhen: s => s.conversationCaptureMode === 'off' ? 'conversationCaptureMode is off, so no notes are written from chats' : null,
    does: 'Plans and writes notes from finished chats.' },
  { job: 'conversation-capture-coverage', domain: 'curator', label: 'Notes from chats: coverage check',
    key: 'conversationCaptureCoverageModel', maxTokensKeys: ['conversationCaptureCoverageMaxTokens'], reasoningKeys: CURATOR_REASONING,
    inactiveWhen: s => s.conversationCaptureMode === 'off' ? 'conversationCaptureMode is off, so no notes are written from chats' : null,
    does: 'Checks whether a note already covers what a chat would add.' },
  { job: 'memory-reconcile', domain: 'curator', label: 'Settling contradictions', key: 'reconcileModel',
    reasoningKeys: CURATOR_REASONING,
    inactiveWhen: off('reconcileEnabled', 'contradicting memories are not settled'),
    does: 'Decides which of two contradicting memories still holds, nightly.' },
  { job: 'note-typing', domain: 'curator', label: 'Typing notes', key: 'orgSweepModel',
    maxTokensKeys: ['orgSweepMaxTokens'], reasoningKeys: CURATOR_REASONING,
    does: 'Gives untyped notes a type, nightly and in type-notes runs.' },
  { job: 'field-guess', domain: 'curator', label: 'Filling fields', key: 'fieldGuessModel',
    maxTokensKeys: ['fieldGuessMaxTokens'], reasoningKeys: CURATOR_REASONING,
    does: 'Fills empty fields, nightly and in fill-fields runs.' },
  { job: 'journal', domain: 'curator', label: 'Journal summaries', key: 'journalModel',
    reasoningKeys: CURATOR_REASONING,
    inactiveWhen: off('journalEnabled', 'no journal entries are written'),
    does: 'Writes the opening lines of each Curator journal entry.' },

  { job: 'memory-merging', domain: 'engine', label: 'Merging memories', key: 'memoryConsolidationModel',
    does: 'Decides whether a new memory repeats, updates or contradicts one already kept.' },
  { job: 'images', domain: 'engine', label: 'Reading images', key: 'visionModel',
    inactiveWhen: extractionOff, fixedWhen: settings => visionFixed(settings),
    does: 'Reads the text and content of images in notes.' },
  { job: 'scanned-pdfs', domain: 'engine', label: 'Reading scanned PDFs', key: 'visionModel',
    inactiveWhen: extractionOff,
    fixedWhen: (settings, resolved) => visionFixed(settings)
      ?? (resolved !== null && !pdfInputOf(resolved.provider)
        ? { model: GEMINI, replaces: `${providerName(resolved.provider)} takes no PDFs, so scanned PDFs go to Gemini` }
        : null),
    does: 'Reads PDFs with no text layer. A vision model whose provider takes no PDFs hands them to Gemini.' },
  { job: 'audio', domain: 'engine', label: 'Transcribing audio', key: null,
    inactiveWhen: extractionOff, fixedWhen: () => ({ model: DEEPGRAM }),
    does: 'Transcribes audio attachments.' },
  { job: 'embeddings', domain: 'engine', label: 'Search embeddings', key: null, fixedWhen: () => ({ model: EMBEDDER }),
    does: 'Embeds notes and memories for search, on this machine.' },
  { job: 'merge-scores', domain: 'engine', label: 'Scoring merges (trial)', key: null, fixedWhen: () => ({ model: MERGE_SCORER }),
    inactiveWhen: s => s.memoryMergeScores === 'record' ? null : 'memoryMergeScores is off, so merge decisions are not scored',
    does: 'Scores each memory merge decision on this machine and records the score beside the verdict; it decides nothing (#775).' },

  { job: 'chat-replies', domain: 'chat', label: 'Chat replies', key: 'defaultModel',
    withoutKey: 'it uses the default model, or else the first enabled model it has a key for',
    does: 'Answers in chat. A conversation can pick another model.' },
  { job: 'chat-titles', domain: 'chat', label: 'Chat titles', key: 'titleModel',
    withoutKey: 'titles are made from the first message',
    does: 'Titles a conversation after its first exchange.' },
  { job: 'board-requests', domain: 'chat', label: 'Board requests', key: 'vizModel',
    withoutKey: 'the board composer reports an error',
    does: 'Turns a plain-language board request into a view.' },
];

const providerInfo = (provider: string) =>
  (PROVIDERS as Record<string, (typeof PROVIDERS)[ModelProvider] | undefined>)[provider];

function pdfInputOf(provider: string): boolean {
  return providerInfo(provider)?.pdfInput === true;
}

function providerName(provider: string): string {
  return providerInfo(provider)?.label ?? provider;
}

/** "an OpenRouter", "a Fireworks". */
function withArticle(name: string): string {
  return `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
}

/** The model a job runs on: a catalog entry or a fixed model. */
export interface JobModel { readonly title: string; readonly provider: string; readonly model: string }

/** One job's row: what it runs on, and why. */
export interface ModelJobRow {
  readonly job: string;
  readonly domain: ModelJobDomain;
  readonly label: string;
  readonly does: string;
  /** The model-ref setting the job reads; null for a job on a fixed model. */
  readonly key: string | null;
  /** The catalog title the job's setting chain names (its own value, or the one it inherits), or null. */
  readonly ref: string | null;
  /** `explicit`: its own setting is set; `inherited`: its setting is empty and it uses `inherited_from`'s;
   *  `default`: its own setting is at its default; `fixed`: it runs on a model no setting names. */
  readonly source: 'explicit' | 'inherited' | 'default' | 'fixed';
  readonly inherited_from?: string;
  /** What runs. Null when the job cannot run until its setting is fixed, or when what runs depends on
   *  the chat app's provider keys (`client_dependent`). */
  readonly model: JobModel | null;
  /** A chat job: the chat app runs `model` only with its provider's key, which the Engine can't see,
   *  and this is what happens without one. */
  readonly client_dependent?: string;
  /** The ref matches no enabled catalog model: what happens instead. */
  readonly unresolved?: string;
  /** Why the job's setting has no effect now. */
  readonly inactive?: string;
  /** The setting's current issue: a value the settings note holds that was refused, the last good one in effect. */
  readonly issue?: string;
  readonly max_tokens?: ReadonlyArray<{ key: string; value: unknown }>;
  readonly reasoning?: ReadonlyArray<{ key: string; value: unknown }>;
}

export interface ModelJobInput {
  /** Each domain's effective settings (`effectiveSettings`). */
  readonly effective: Partial<Record<ModelJobDomain, Settings>>;
  /** Each domain's stored deviations from its defaults. */
  readonly stored: Partial<Record<ModelJobDomain, Settings>>;
  /** Resolve a `[[Title]]` or bare title against the ENABLED catalog entries. */
  readonly resolve: (ref: unknown) => ModelCatalogEntry | null;
  readonly issues?: Partial<Record<ModelJobDomain, readonly SettingIssue[]>>;
}

const asModel = (entry: ModelCatalogEntry | FixedModel): JobModel =>
  ({ title: entry.title, provider: entry.provider, model: entry.model });

/** A key's value as a reader resolves it, following `ifUnresolved` when it names no enabled model. */
function resolveKey(
  domain: ModelJobDomain, key: string, ref: string, input: ModelJobInput, vision: boolean,
): { model: JobModel | null; entry: ModelCatalogEntry | null; unresolved?: string } {
  const usable = (entry: ModelCatalogEntry | null): ModelCatalogEntry | null =>
    entry !== null && (!vision || entry.vision === true || (entry.vision === undefined && entry.title === 'Qwen 3.7 Plus'))
      ? entry : null;
  const direct = usable(input.resolve(ref));
  if (direct) return { model: asModel(direct), entry: direct };
  const missing = vision && input.resolve(ref) !== null
    ? `"${ref}" is not marked as a vision model`
    : `"${ref}" matches no enabled model in Settings/Models`;
  const rule = ifUnresolved(domain, key);
  if (rule.kind === 'off') return { model: null, entry: null, unresolved: `${missing}: ${rule.what}` };
  if (rule.kind === 'client') {
    const fallback = usable(input.resolve(defaultsFor(domain)[key]));
    return { model: null, entry: null,
      unresolved: `${missing}: the chat app uses ${fallback ? `the default (${fallback.title})` : 'the default'} where it has that model's provider key, else the first enabled model it has a key for` };
  }
  if (rule.kind === 'home') {
    const home = resolveKey(domain, 'model', refOf(input.effective[domain]?.model), input, false);
    return { model: home.model, entry: home.entry,
      unresolved: `${missing}, so it runs on the Curator's main model${home.model ? ` (${home.model.title})` : ''} instead` };
  }
  const fromDefault = usable(input.resolve(defaultsFor(domain)[key]));
  if (fromDefault) {
    return { model: asModel(fromDefault), entry: fromDefault, unresolved: `${missing}, so it runs on the default (${fromDefault.title})` };
  }
  const last = FALLBACK_MODELS[rule.lastResort]!;
  return { model: { title: rule.lastResort, provider: last.provider, model: last.model }, entry: null,
    unresolved: `${missing}, and so does its default, so it runs on ${rule.lastResort}` };
}

function refOf(value: unknown): string {
  return normalizeModelRef(value);
}

function rowFor(job: ModelJob, input: ModelJobInput): ModelJobRow {
  const settings = input.effective[job.domain] ?? {};
  const stored = input.stored[job.domain] ?? {};
  const keyed = (keys: readonly string[] | undefined) =>
    keys?.filter(key => Object.hasOwn(settings, key)).map(key => ({ key, value: settings[key] }));
  const base = {
    job: job.job, domain: job.domain, label: job.label, does: job.does, key: job.key,
    ...(job.maxTokensKeys ? { max_tokens: keyed(job.maxTokensKeys) } : {}),
    ...(job.reasoningKeys ? { reasoning: keyed(job.reasoningKeys) } : {}),
  };
  const issue = job.key === null ? undefined
    : input.issues?.[job.domain]?.find(i => i.key === job.key)?.message;
  const extras = (inactive: string | null) => ({ ...(inactive ? { inactive } : {}), ...(issue ? { issue } : {}) });

  if (job.key === null) {
    const fixed = job.fixedWhen?.(settings, null) ?? null;
    return { ...base, ref: null, source: 'fixed', model: fixed ? asModel(fixed.model) : null,
      ...extras(job.inactiveWhen?.(settings) ?? null) };
  }
  const chain = modelKeyChain(job.domain, job.key);
  const from = chain.find(key => typeof settings[key] === 'string' && refOf(settings[key]) !== '') ?? null;
  const ref = from === null ? null : refOf(settings[from]);
  const source: ModelJobRow['source'] = from !== job.key ? 'inherited'
    : Object.hasOwn(stored, job.key) ? 'explicit' : 'default';
  const resolved = from === null || ref === null
    ? { model: null, entry: null, unresolved: `${job.key} names no model` }
    : resolveKey(job.domain, from, ref, input, job.key === 'visionModel');
  const fixed = job.fixedWhen?.(settings, resolved.model) ?? null;
  const inactive = job.inactiveWhen?.(settings) ?? fixed?.replaces ?? null;
  if (fixed) {
    // The setting's model is not what runs, so whether it resolves doesn't matter here.
    return { ...base, ref, source: 'fixed', model: asModel(fixed.model), ...extras(inactive) };
  }
  const clientDependent = job.withoutKey !== undefined && resolved.model !== null
    ? `the chat app runs it only with ${withArticle(providerName(resolved.model.provider))} key; without one, ${job.withoutKey}`
    : undefined;
  return {
    ...base, ref, source,
    ...(source === 'inherited' && from !== null ? { inherited_from: from } : {}),
    model: resolved.model,
    ...(clientDependent ? { client_dependent: clientDependent } : {}),
    ...(resolved.unresolved ? { unresolved: resolved.unresolved } : {}),
    ...extras(inactive),
  };
}

/** Every job's row, or only `domains`' jobs, in table order. */
export function modelJobs(input: ModelJobInput, domains: readonly ModelJobDomain[] = MODEL_JOB_DOMAINS): ModelJobRow[] {
  return MODEL_JOBS.filter(job => domains.includes(job.domain)).map(job => rowFor(job, input));
}

/** A job whose model, or whether its setting has effect, differs between two tables. */
export interface ModelJobChange {
  readonly job: string;
  readonly label: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly inactive_from?: string;
  readonly inactive_to?: string;
}

const modelId = (row: ModelJobRow): string | null => row.model ? `${row.model.provider}:${row.model.model}` : null;

/** The jobs whose model moves from `before` to `after` (an `update-settings` patch, say). */
export function modelJobChanges(before: readonly ModelJobRow[], after: readonly ModelJobRow[]): ModelJobChange[] {
  const old = new Map(before.map(row => [row.job, row]));
  const changes: ModelJobChange[] = [];
  for (const row of after) {
    const was = old.get(row.job);
    if (!was) continue;
    if (modelId(was) === modelId(row) && (was.inactive ?? null) === (row.inactive ?? null)) continue;
    changes.push({
      job: row.job, label: row.label, from: was.model?.title ?? null, to: row.model?.title ?? null,
      ...((was.inactive ?? null) !== (row.inactive ?? null)
        ? { ...(was.inactive ? { inactive_from: was.inactive } : {}), ...(row.inactive ? { inactive_to: row.inactive } : {}) }
        : {}),
    });
  }
  return changes;
}
