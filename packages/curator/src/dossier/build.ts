import { randomUUID } from 'node:crypto';
import { estimateCostUsdWith } from '@vault/pricing';
import type { ModelProvider } from '@vault/settings-registry';
import { projectBuildKey } from '../background-builds.js';
import { budgetRefusalDetail, isBudgetRefusal, isShutdownRefusal, worstCaseCallUsd } from '../budget.js';
import { vaultOf } from '../config.js';
import type { CoreDeps } from '../core.js';
import { localDate, stampLog } from '../date-line.js';
import { curateResultToRunRow, recordRun } from '../db/runs.js';
import { EngineError, type WikiReconcileInput } from '../engine.js';
import { recordDossierReadFallback } from '../fallbacks.js';
import { StructuredCallFailure, type LlmClient, type PreparedCapture, type StructuredCallRequest } from '../llm/types.js';
import { modelFailureDetail, modelFailureLog, type DossierCall, type DossierCallInfo } from './failure.js';
import { ownerName } from '../memory-extract.js';
import { roundUsd } from '../on-demand/cost.js';
import { catalogPricing, estimateCostByModel } from '../pricing.js';
import { buildDossierRequest, parseDossierLines, type DossierShape, type DossierWebPrompt } from '../prompts/dossier.js';
import { measureBundle, readCaptureLimits, type CaptureLimits } from '../provenance-budget.js';
import { canonical, capturedBundle, type CaptureTransformLabels } from '../provenance-evidence.js';
import { HomeCapture, closedCaptureReason } from '../provenance-home.js';
import type { Contribution, Json, OutputReceipt } from '../provenance-types.js';
import type { CurateResult, TokenUsage } from '../types.js';
import { bindWikiStageClient, resolveConfiguredWikiStage, type ResolvedWikiStagePolicy } from '../wiki-output-policy.js';
import { memoryDay } from '../wiki-memories.js';
import {
  DossierError, assembleDossierEvidence, memoryCountPhrase, readDossierEvidence, resolveDossierSubject, sourcesPhrase, titleKey,
  type DossierEvidence, type DossierSubject, type DossierTarget,
} from './evidence.js';
import {
  DOSSIER_WEB_FIELD, WEB_SECTION, asksForWeb, dossierWebPlan, searchDossierWeb, webBytesBound, webBytesEstimate, withWebSection,
  type DossierWebPlan, type DossierWebSearch,
} from './web.js';
import { isDossierPlaceholder, recordDossierBuild } from '../db/dossiers.js';
import { wikiRootFor } from '../db/wiki-roots.js';
import { buildStatusTracker } from '../wiki-status.js';
import { journalDossierRuns } from './journal.js';
import { markPlaceholderFailed, writeDossierPlaceholder } from './placeholder.js';
import { finishDossierBuild, leftDossierBuilds, markDossierCalling, markDossierPublishing, queueDossierBuild, type DossierBuildRow } from '../db/dossier-builds.js';
import { processAlive } from '../on-demand/run.js';
import { fieldValue } from '../evidence.js';
import { DOSSIER_FIELD, rebuildOf, scheduledRebuildWanted, type DossierRebuild } from './freshness.js';
import { droppedPhrase, renderDossierLines, renderDossierPage, unknownLinkNames } from './page.js';
import { addedPhrase, addMissingVaultFacts, leftOutPhrase, parseDossierDisagreements, vaultFactsLeftOut, writtenVaultFacts } from './disagreements.js';
import { dossierSectionsFor, type DossierSections } from './sections.js';
import { applyDossierRuleCheck, buildDossierRuleCheckRequest } from './rules.js';
import { BUILD_TIME } from '../build-time.js';

/**
 * Dossiers (#554, slice 3): one wiki home per person or company note, built on request. Owner's
 * decisions (2026-11-20): live facts only, dated; every line cites its source and the page's
 * capture records its inputs; no privacy filter; named "<Name> Dossier"; paid from the daily cap
 * after a free dry run. Path "c": the page is a captured wiki home whose root is the entity note,
 * written through `wiki-reconcile` like a project home, with only At a glance and Log. It is not
 * registered in `wiki_roots`, so no sweep keeps it current, and the Engine's behind check skips it.
 */

export const DOSSIER_ASSEMBLY = 'entity-dossier-evidence-v1';
export const DOSSIER_TRANSFORM: CaptureTransformLabels = {
  prompt: 'entity-dossier-v1', schema: 'entity-dossier-lines-v1', output: 'managed-dossier-contribution-v1',
};
/** A build that shows web pages (#745) records its own labels: its prompt and schema differ. */
export const DOSSIER_WEB_ASSEMBLY = 'entity-dossier-web-evidence-v1';
export const DOSSIER_WEB_TRANSFORM: CaptureTransformLabels = {
  prompt: 'entity-dossier-web-v1', schema: 'entity-dossier-lines-web-v1', output: DOSSIER_TRANSFORM.output,
};
/**
 * The estimate's guess at the answer, reasoning included, when no dossier call on the model is in
 * the ledger yet. The first real build (2026-11-21, the production home model, a reasoning model)
 * wrote 41 lines in 10,829 output tokens, most of them reasoning; the guess of 2,500 put the
 * estimate at a third of the cost. The worst case uses the cap.
 */
export const ESTIMATED_OUTPUT_TOKENS = 11_000;
/** The estimate's guess at a rule check's answer (#721), reasoning included, before any is in the
 *  ledger: the check reads the lines and the rules and names few or none. */
export const ESTIMATED_CHECK_OUTPUT_TOKENS = 4_000;
/** The estimate's guess at the lines the check reads, in bytes: the first real build wrote 41 lines. */
const ESTIMATED_LINES_BYTES = 8_000;
/** The worst case for the lines the check reads, in bytes per token of the page call's cap: lines are
 *  at most the page call's output, and a token is rarely more than 4 bytes of text. */
const WORST_BYTES_PER_OUTPUT_TOKEN = 4;
/** How far back the estimate looks for dossier calls on the same model (#724). */
export const RECENT_ANSWER_DAYS = 30;
/** The estimate's guess at input tokens per byte of request. The worst case counts one per byte. */
const BYTES_PER_TOKEN = 4;

/** The in-flight key for a note's dossier, beside the page title's, which curator-status reads. */
export const dossierBuildKey = (nodeId: string): string => `dossier:${nodeId}`;

/** At most this many of a page's link targets are looked up in the vault (#772); any further one is written as text. */
export const DOSSIER_LINK_LOOKUPS = 40;

/**
 * The link targets a vault section's lines name beyond the build's own notes that the vault has
 * (#772), by `titleKey`: one Engine count of notes with that title each (`title_eq`, letter case
 * aside, as Obsidian and the Engine resolve a `[[Title]]`; an alias is not a title, and a link to
 * one makes a note of that name too). A client named in a memory, whose note the build never read,
 * keeps its link. When the Engine can't answer, every target not yet checked keeps its link, as
 * before #772: the page's write needs the Engine too.
 */
export async function vaultLinkTitles(engine: Pick<CoreDeps['engine'], 'countTitled'>, names: readonly string[], page: string): Promise<Set<string>> {
  const found = new Set<string>();
  const checked = names.slice(0, DOSSIER_LINK_LOOKUPS);
  for (const [index, name] of checked.entries()) {
    try {
      if (await engine.countTitled(name) > 0) found.add(titleKey(name));
    } catch (error) {
      console.warn(`[curator] dossier "${page}": could not look up ${checked.length - index} link ${checked.length - index === 1 ? 'target' : 'targets'}, kept as links: ${message(error)}`);
      recordDossierReadFallback('dossier-links', `"${page}"`, 'links kept as written', error);
      for (const rest of checked.slice(index)) found.add(titleKey(rest));
      break;
    }
  }
  return found;
}

/** "; 2 links to notes the vault doesn't have written as text" (#772), or nothing. */
export function unlinkedPhrase(unlinked: number): string {
  return unlinked > 0 ? `; ${unlinked} ${unlinked === 1 ? 'link' : 'links'} to notes the vault doesn't have written as text` : '';
}

interface PreparedDossier {
  readonly subject: DossierSubject;
  readonly gathered: DossierEvidence;
  readonly policy: ResolvedWikiStagePolicy;
  readonly llm: LlmClient;
  readonly request: StructuredCallRequest;
  readonly preview: PreparedCapture;
  readonly limits: CaptureLimits;
  /** The page as the Engine's dry run names it: a new "<Name> Dossier", or the existing home. */
  readonly page: { readonly title: string; readonly file_path: string; readonly node_id: string | null; readonly created: boolean };
  readonly homeVersion: number | undefined;
  /** The note's section list (#716): from the `dossierSections` setting, else built in. */
  readonly sections: DossierSections;
  /** The sections the model fills: the note's list, then "From the web" when pages are shown (#745). */
  readonly shape: DossierShape;
  /** Whether this build searches the web, and with what (#745). */
  readonly webPlan: DossierWebPlan;
  readonly webPrompt: DossierWebPrompt | null;
  /** The capture's labels: a build with web pages has its own. */
  readonly assembly: string;
  readonly transform: CaptureTransformLabels;
}

/** How a build treats the web (#745): `wanted` is the `web` argument (else the note's field), and only
 *  a live build in the lane searches; a dry run and the up-front checks never do. */
interface WebOption { readonly wanted?: boolean | undefined; readonly search: boolean }

/** Two calls' token counts added together. */
function plusUsage(a: TokenUsage | undefined, b: TokenUsage): TokenUsage {
  if (!a) return b;
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** An Engine from before the dossier title option refuses `home.title_suffix` as an unknown key. */
function olderEngine(error: unknown): boolean {
  return error instanceof Error && /title_suffix|unrecognized key/i.test(error.message);
}

/** The free part of a build: resolve the note, read its evidence, build the request and preview it,
 *  measure it against the capture limits, and ask the Engine what page it would write. With
 *  `web.search`, the build's web search too (#745), and web pages left out from the last until the
 *  capture fits. */
async function prepareDossier(deps: CoreDeps, target: DossierTarget, generatedAt: Date, runRef: string,
  known?: DossierSubject, web: WebOption = { search: false }): Promise<PreparedDossier> {
  const subject = known ?? await resolveDossierSubject(deps, target);
  const webPlan = dossierWebPlan(deps.config, subject, web.wanted ?? asksForWeb(subject.node.fields?.[DOSSIER_WEB_FIELD]));
  const status = await deps.engine.inspectProvenance({ select: 'status' });
  if (status.select !== 'status' || status.capability_version !== 1) {
    throw new DossierError('UPGRADE_REQUIRED', 'This Engine cannot record what a page was built from; update it to build dossiers.');
  }
  let limits: CaptureLimits;
  try { limits = readCaptureLimits(status.limits); }
  catch { throw new DossierError('UPGRADE_REQUIRED', 'This Engine reports capture limits the Curator cannot read; update the Engine.'); }
  let policy: ResolvedWikiStagePolicy;
  let llm: LlmClient;
  try {
    policy = resolveConfiguredWikiStage(deps.config, deps.llm, 'home');
    llm = bindWikiStageClient(deps.llm, policy);
  } catch (error) {
    throw new DossierError('MODEL_UNAVAILABLE', `The wiki home model (wikiHomeModel, else model) can't be used: ${message(error)}`);
  }
  if (!llm.supportsPreparedCapture || !llm.previewStructuredCall) {
    throw new DossierError('CAPTURE_UNAVAILABLE', 'The home model\'s client cannot record its request, so a dossier\'s inputs could not be captured.');
  }
  const reads = await readDossierEvidence(deps, subject, generatedAt);
  const sections = dossierSectionsFor(deps.config.dossierSections, vaultOf(deps.config), subject.types);
  if (sections.issues.length > 0) console.warn(`[dossier] dossierSections: ${sections.issues.join(' ')}`);
  let search: DossierWebSearch | null = web.search && webPlan.on && webPlan.query !== null
    ? await searchDossierWeb(deps.engine, deps.config, { ...webPlan, query: webPlan.query }, subject.kind !== 'person') : null;
  const owner = ownerName(vaultOf(deps.config).ownerNote);
  const previewCall = llm.previewStructuredCall.bind(llm);
  const assemble = async (found: DossierWebSearch | null) => {
    const gathered = assembleDossierEvidence(reads, found);
    const webPrompt: DossierWebPrompt | null = gathered.webRefs.size > 0 ? { section: WEB_SECTION, who: webPlan.who } : null;
    const shape: DossierShape = webPrompt ? withWebSection(sections, subject.kind) : { noun: sections.noun, sections: sections.sections };
    const request = buildDossierRequest({ shape, owner, evidence: gathered.text, model: policy.model, maxTokens: policy.maxTokens,
      generatedAt, timeZone: deps.config.curatorTz, web: webPrompt });
    const prepared = await previewCall(request);
    const assembly = webPrompt ? DOSSIER_WEB_ASSEMBLY : DOSSIER_ASSEMBLY;
    const transform = webPrompt ? DOSSIER_WEB_TRANSFORM : DOSSIER_TRANSFORM;
    return { gathered, webPrompt, shape, request, preview: prepared, assembly, transform,
      issue: measureBundle(capturedBundle(prepared, gathered.collector, assembly, transform), limits) };
  };
  let built = await assemble(search);
  // Web pages are dropped from the last until the capture fits: the vault's part fits on its own, as
  // the dry run found.
  while (built.issue && search && search.results.length > 0) {
    search = { ...search, results: search.results.slice(0, -1), trimmed: search.trimmed + 1 };
    built = await assemble(search);
  }
  const { gathered, request, issue } = built;
  if (issue) {
    throw new DossierError('EVIDENCE_TOO_LARGE', `What this dossier would read is over the Engine's capture limits (${issue.dimension}: `
      + `${issue.measured} of ${issue.allowed}). Shorten the note itself, or raise the capture limits.`);
  }
  const homeVersion = gathered.evidence.existing_wiki.home?.version;
  let page: PreparedDossier['page'];
  try {
    const { data } = await deps.engine.wikiReconcile({ project: subject.title, project_id: subject.id,
      reconcile_key: `dossier-preview:${runRef}`, pages: [], dry_run: true,
      home: { ...(homeVersion === undefined ? {} : { expected_version: homeVersion }),
        sections: [{ name: 'At a glance', mode: 'replace', content: 'Dossier preview.' }],
        evidence_hash: gathered.evidence.evidence_hash, curated_at: generatedAt.toISOString(), refresh_live: true, title_suffix: 'Dossier' } });
    page = { title: data.home.title, file_path: data.home.file_path, node_id: data.home.node_id, created: data.home.created };
  } catch (error) {
    if (olderEngine(error)) throw new DossierError('UPGRADE_REQUIRED', 'This Engine cannot name a page "<Name> Dossier"; deploy the Engine with this Curator.');
    throw error;
  }
  return { subject, gathered, policy, llm, request, preview: built.preview, limits, page, homeVersion, sections, shape: built.shape, webPlan,
    webPrompt: built.webPrompt, assembly: built.assembly, transform: built.transform };
}

interface CostEstimate { readonly priced: boolean; readonly estimated_usd: number | null; readonly worst_case_usd: number | null }

/** The average answer of recent dossier calls on one model, reasoning included. */
export interface RecentAnswer { readonly tokens: number; readonly calls: number }

/**
 * What recent dossier calls on this model answered with, on average, from the ledger (#724): real
 * builds on the production home model used 10,829 and 16,827 output tokens, and one ran past its
 * 16,000 cap, against a fixed guess of 11,000. A call that failed counts: it was paid. Best effort:
 * null when there are none or the ledger can't be read, and the fixed guess stands.
 */
export async function recentAnswer(deps: Pick<CoreDeps, 'engine'>, model: string, now = new Date(),
  purpose: 'entity-dossier' | 'entity-dossier-rules' = 'entity-dossier'): Promise<RecentAnswer | null> {
  try {
    const since = new Date(now.getTime() - RECENT_ANSWER_DAYS * 86_400_000).toISOString();
    const { data } = await deps.engine.usageReport({ purpose, model, since, limit: 1 });
    const calls = Number(data.totals['events'] ?? 0);
    const output = Number(data.totals['output_tokens'] ?? Number.NaN);
    if (!(calls > 0) || !Number.isFinite(output) || output <= 0) return null;
    return { tokens: Math.ceil(output / calls), calls };
  } catch (error) {
    console.warn(`[curator] dossier: recent calls unreadable, the estimate takes its fixed guess: ${message(error)}`);
    return null;
  }
}

const requestBytes = (request: StructuredCallRequest): number =>
  [request.system, request.user, request.toolName, request.toolDescription, JSON.stringify(request.schema)]
    .reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0);

/** The rule check a build will make (#721): none when the subject has no rules. */
interface CheckPlan { readonly rules: DossierEvidence['memories']['rules']; readonly answer: RecentAnswer | null }

/**
 * What the build's calls should cost and the most they can: the page call, then the rule check when
 * the subject has rules (#721). The worst case is what the daily cap holds for each: the check's
 * lines are not known before the page call, so it counts them at their largest.
 */
function costOf(deps: CoreDeps, request: StructuredCallRequest, answer: RecentAnswer | null = null, check: CheckPlan | null = null,
  web: { readonly estimate: number; readonly bound: number } | null = null): CostEstimate {
  const pricing = catalogPricing(deps.config)(request.model);
  if (!pricing) return { priced: false, estimated_usd: null, worst_case_usd: null };
  let estimated = estimateCostUsdWith(pricing, { input: Math.ceil(requestBytes(request) / BYTES_PER_TOKEN),
    output: Math.min(request.maxTokens, answer?.tokens ?? ESTIMATED_OUTPUT_TOKENS), cacheRead: 0, cacheWrite: 0 });
  let worst = worstCaseCallUsd(request, pricing);
  if (web !== null) {
    // The pages a build would add to the request (#745), not known before it searches: the estimate
    // takes a typical size, the worst case every page at its cap, one token a byte.
    estimated += estimateCostUsdWith(pricing, { input: Math.ceil(web.estimate / BYTES_PER_TOKEN), output: 0, cacheRead: 0, cacheWrite: 0 });
    worst += estimateCostUsdWith(pricing, { input: web.bound, output: 0, cacheRead: 0, cacheWrite: 0 });
  }
  if (check !== null && check.rules.length > 0) {
    const empty = buildDossierRuleCheckRequest({ model: request.model, maxTokens: request.maxTokens, lines: [], rules: check.rules });
    estimated += estimateCostUsdWith(pricing, { input: Math.ceil((requestBytes(empty) + ESTIMATED_LINES_BYTES) / BYTES_PER_TOKEN),
      output: Math.min(request.maxTokens, check.answer?.tokens ?? ESTIMATED_CHECK_OUTPUT_TOKENS), cacheRead: 0, cacheWrite: 0 });
    const largest = buildDossierRuleCheckRequest({ model: request.model, maxTokens: request.maxTokens,
      lines: [{ section: 'Who', text: 'x'.repeat(WORST_BYTES_PER_OUTPUT_TOKEN * request.maxTokens) }], rules: check.rules });
    worst += worstCaseCallUsd(largest, pricing);
  }
  return { priced: true, estimated_usd: roundUsd(estimated), worst_case_usd: roundUsd(worst) };
}

/** How the dry run words its estimate. */
export function estimateNote(answer: RecentAnswer | null, check: CheckPlan | null = null): string {
  const tokens = (answer?.tokens ?? ESTIMATED_OUTPUT_TOKENS).toLocaleString('en-US');
  const basis = answer === null ? ''
    : `, the average of the last ${answer.calls === 1 ? 'dossier call' : `${answer.calls} dossier calls`} on this model`;
  if (check === null || check.rules.length === 0) {
    return `One call. The estimate takes about ${BYTES_PER_TOKEN} bytes a token and an answer of about ${tokens} tokens${basis}; the worst case is what today's cap holds for it.`;
  }
  const checkTokens = (check.answer?.tokens ?? ESTIMATED_CHECK_OUTPUT_TOKENS).toLocaleString('en-US');
  return `Two calls: the page, then a check of its lines against ${check.rules.length === 1 ? 'the subject\'s rule' : `the subject's ${check.rules.length} rules`} `
    + `on what may be said, which leaves out any line that breaks one. The estimate takes about ${BYTES_PER_TOKEN} bytes a token, an answer of about ${tokens} tokens${basis}, `
    + `and a check of about ${checkTokens}${check.answer === null ? '' : ', its recent average'}; the worst case is what today's cap holds for both.`;
}

interface DailyCap { readonly cap_usd: number | null; readonly remaining_usd: number | null; readonly fits: boolean; readonly refusal: string | null }

/** Whether the call fits today's cap and the home provider's key limit, worded as the budget words a
 *  refusal. Only the home model's provider is asked: a dossier makes no planning or page call, so a
 *  spent key there must not refuse it (Codex, #712). */
async function dailyCapFor(deps: CoreDeps, model: string, provider: ModelProvider, cost: CostEstimate): Promise<DailyCap> {
  const capUsd = typeof deps.config.dailyBudgetCents === 'number' ? deps.config.dailyBudgetCents / 100 : null;
  const remaining = deps.budget ? await deps.budget.remainingUsd() : null;
  const providerSpent = await deps.budget?.providerSpent?.([provider]) ?? null;
  let refusal: string | null = null;
  if (providerSpent) refusal = providerSpent;
  else if (capUsd !== null && !cost.priced) {
    refusal = `daily budget: no pricing for model ${model}; add pricing to its Settings/Models note or clear dailyBudgetCents`;
  } else if (capUsd !== null && remaining !== null && cost.worst_case_usd !== null && cost.worst_case_usd > remaining) {
    refusal = `daily budget: $${Math.max(0, capUsd - remaining).toFixed(4)} spent or in flight of $${capUsd.toFixed(2)}; `
      + `this build could cost up to $${cost.worst_case_usd.toFixed(4)}`;
  }
  return { cap_usd: capUsd, remaining_usd: remaining === null ? null : roundUsd(Math.max(0, remaining)), fits: refusal === null, refusal };
}

function readsOf(gathered: DossierEvidence) {
  const m = gathered.memories;
  return {
    memories: { about: m.total, shown: m.rules.length + m.facts.length, past: m.past.length, left_out: m.omitted, rules: m.rules.length,
      preferences: m.facts.filter(memory => memory.category === 'preference').length, owner: m.owner.length },
    notes: gathered.counts.notes, meetings: gathered.counts.meetings, read_in_full: gathered.counts.bodies, tasks: gathered.counts.tasks,
    people: gathered.counts.people, companies: gathered.counts.companies,
    last_contact: gathered.lastContact,
    ...(gathered.contactSearched !== null ? { last_contact_searched: gathered.contactSearched } : {}),
  };
}

function subjectOf(subject: DossierSubject) {
  return { node_id: subject.id, title: subject.title, kind: subject.kind };
}

/** The free dry run: what would be read, the page, the model, the request's size, the Engine's own
 *  dry run of the capture, the cost and today's cap. No model call, no reservation, no write. */
/** The page's sections (#716): which list, from where, and what in the setting could not be used. */
function sectionsView(sections: DossierSections) {
  return { list: sections.list, from: sections.from, names: sections.sections.map(section => section.name),
    ...(sections.issues.length > 0 ? { setting_issues: sections.issues } : {}),
    note: sections.from === 'setting'
      ? `The "${sections.list}" list of the dossierSections setting (Settings/Curator/Wikis.md).`
      : `The built-in "${sections.list}" list. The dossierSections setting (Settings/Curator/Wikis.md) can give this kind its own.` };
}

/** The note's `dossier` field as a rebuild mode (#714), and what a live build with `rebuild` would set. */
function rebuildView(subject: DossierSubject, requested: DossierRebuild | undefined) {
  const current = rebuildOf(subject.node.fields?.[DOSSIER_FIELD]);
  return { current, ...(requested !== undefined && requested !== current ? { would_set: requested } : {}),
    note: current === 'on-change'
      ? 'The nightly sweep rebuilds this dossier when it is behind (a memory about its subject, or a note it read, changed), at most 5 a night, from the daily cap.'
      : `Built only when asked. ${requested === 'on-change' ? 'This build would' : 'rebuild "on-change" would'} set "${DOSSIER_FIELD}: on-change" on the note, so the nightly sweep rebuilds it when it is behind.` };
}

/** What recent web searches cost on average, from the ledger (#745): the Engine records them on its
 *  own account, under `web-search`. Best effort: null when there are none or the ledger can't be read. */
export async function recentSearchUsd(deps: Pick<CoreDeps, 'engine'>, now = new Date()): Promise<{ usd: number; searches: number } | null> {
  try {
    const since = new Date(now.getTime() - RECENT_ANSWER_DAYS * 86_400_000).toISOString();
    const { data } = await deps.engine.usageReport({ purpose: 'web-search', since, limit: 1 });
    const searches = Number(data.totals['events'] ?? 0);
    const usd = Number(data.totals['cost_usd'] ?? Number.NaN);
    if (!(searches > 0) || !Number.isFinite(usd) || usd < 0) return null;
    return { usd: roundUsd(usd / searches), searches };
  } catch (error) {
    console.warn(`[curator] dossier: recent web searches unreadable: ${message(error)}`);
    recordDossierReadFallback('dossier-search-cost', 'recent web searches', 'the default estimate', error);
    return null;
  }
}

/** What the build would cost with its web search turned the other way (#745): `with_web` for a dry
 *  run that would not search, `without_web` for one that would. The dialog's box shows it when
 *  changed, with no second check. */
interface WithWeb { readonly estimated_usd: number | null; readonly worst_case_usd: number | null; readonly fits: boolean; readonly refusal: string | null }

/** The web part of the dry run (#745): the note's field, what `web` would set, whether this build
 *  would search and with what, whether the subject can be searched for at all, and what it keeps.
 *  It searches nothing. */
function webView(deps: CoreDeps, prepared: PreparedDossier, requested: boolean | undefined, searchCost: { usd: number; searches: number } | null,
  other: { readonly withWeb: WithWeb | null; readonly withoutWeb: WithWeb | null }) {
  const plan = prepared.webPlan;
  // Whether a build that asked for the web would search: what a box can offer.
  const eligible = plan.wanted ? plan : dossierWebPlan(deps.config, prepared.subject, true);
  const current = asksForWeb(prepared.subject.node.fields?.[DOSSIER_WEB_FIELD]);
  const config = deps.config;
  const keeps = eligible.companies.length > 0
    ? `results whose title or text names ${eligible.names.map(name => `"${name}"`).join(' or ')} and one of ${eligible.companies.map(name => `"${name}"`).join(', ')}`
    : `results whose title or text names ${eligible.names.map(name => `"${name}"`).join(' or ')}`;
  const setNote = requested !== undefined && requested !== current
    ? ` This build would ${requested ? `set "${DOSSIER_WEB_FIELD}: true" on the note, so later builds and nightly rebuilds search too` : `take "${DOSSIER_WEB_FIELD}" off the note`}.`
    : '';
  const note = plan.on
    ? `The build makes one web search through the Engine for "${plan.query}", reads the first ${Math.min(config.webFetchTop, config.webSearchResults)} `
      + `of up to ${config.webSearchResults} results in full (${config.webFetchCharCap.toLocaleString('en-US')} characters each), and keeps the ${keeps}. `
      + `What they add goes in "${WEB_SECTION}", each line linking its page; the vault wins where they disagree. `
      + `The search is recorded on the Engine's account${searchCost ? `, about $${searchCost.usd.toFixed(4)} a search lately` : ''}; the larger request is in the cost. This dry run searched nothing.${setNote}`
    : plan.wanted
      ? `${plan.reason} The dossier is built from the vault alone.${setNote}`
      : `Off: built from the vault alone. web true would set "${DOSSIER_WEB_FIELD}: true" on the note, so builds search the web: `
        + 'a company\'s always, a person\'s only with the company their note links them to.';
  return { current: current ? 'on' as const : 'off' as const, ...(requested !== undefined && requested !== current ? { would_set: requested ? 'on' as const : 'off' as const } : {}),
    searches: plan.on, can_search: eligible.on, ...(eligible.reason !== null ? { why_not: eligible.reason } : {}),
    ...(eligible.query !== null ? { query: eligible.query, keeps } : {}),
    ...(searchCost ? { search_usd: searchCost.usd } : {}), ...(other.withWeb ? { with_web: other.withWeb } : {}),
    ...(other.withoutWeb ? { without_web: other.withoutWeb } : {}), note };
}

export async function previewDossier(deps: CoreDeps, target: DossierTarget, opts: { readonly rebuild?: DossierRebuild; readonly web?: boolean } = {}) {
  const generatedAt = new Date();
  const runRef = randomUUID();
  const prepared = await prepareDossier(deps, target, generatedAt, runRef, undefined, { wanted: opts.web, search: false });
  let capture: { item_count: number; payload_bytes: number };
  try {
    const result = await deps.engine.prepareProvenance({ attempt_key: randomUUID(), run_ref: runRef, project_id: prepared.subject.id,
      bundle: capturedBundle(prepared.preview, prepared.gathered.collector, prepared.assembly, prepared.transform), dry_run: true });
    if (!('dry_run' in result) || !result.dry_run) throw new Error('PROVENANCE_PREVIEW_INVALID');
    capture = { item_count: result.item_count, payload_bytes: result.payload_bytes };
  } catch (error) {
    // An edit to a note or memory no longer refuses a capture (#821): what's left is storage, size or identity.
    throw new DossierError('CAPTURE_REFUSED', `The Engine would not record this build's inputs (${closedCaptureReason(error)}). Try the dry run again; `
      + "if it keeps refusing, the Engine's provenance storage or limits need a look.");
  }
  const answer = await recentAnswer(deps, prepared.request.model);
  const rules = prepared.gathered.memories.rules;
  const check: CheckPlan | null = rules.length > 0
    ? { rules, answer: await recentAnswer(deps, prepared.request.model, new Date(), 'entity-dossier-rules') } : null;
  const web = prepared.webPlan.on ? { estimate: webBytesEstimate(deps.config), bound: webBytesBound(deps.config) } : null;
  const cost = costOf(deps, prepared.request, answer, check, web);
  let cap: DailyCap;
  try {
    cap = await dailyCapFor(deps, prepared.request.model, prepared.preview.provider, cost);
  } catch (error) {
    cap = { cap_usd: null, remaining_usd: null, fits: false, refusal: budgetRefusalDetail(error) };
  }
  const reads = readsOf(prepared.gathered);
  const eligible = prepared.webPlan.wanted ? prepared.webPlan : dossierWebPlan(deps.config, prepared.subject, true);
  // The ledger is read for the search's cost only when this build would search.
  const searchCost = prepared.webPlan.on ? await recentSearchUsd(deps, generatedAt) : null;
  // The cost with the search turned the other way, so the dialog's box can change it in either
  // direction without a second check (Codex, #765: unticking a search the note asks for).
  const otherWay = async (bytes: { estimate: number; bound: number } | null): Promise<WithWeb> => {
    const otherCost = costOf(deps, prepared.request, answer, check, bytes);
    let otherCap: DailyCap;
    try {
      otherCap = await dailyCapFor(deps, prepared.request.model, prepared.preview.provider, otherCost);
    } catch (error) {
      otherCap = { cap_usd: null, remaining_usd: null, fits: false, refusal: budgetRefusalDetail(error) };
    }
    return { estimated_usd: otherCost.estimated_usd, worst_case_usd: otherCost.worst_case_usd, fits: otherCap.fits, refusal: otherCap.refusal };
  };
  const withWeb = !prepared.webPlan.on && eligible.on ? await otherWay({ estimate: webBytesEstimate(deps.config), bound: webBytesBound(deps.config) }) : null;
  const withoutWeb = prepared.webPlan.on ? await otherWay(null) : null;
  return {
    dry_run: true as const,
    subject: subjectOf(prepared.subject),
    // A placeholder no build has written yet (#762) is still a first build.
    page: { title: prepared.page.title, path: prepared.page.file_path, node_id: prepared.page.node_id,
      action: prepared.page.created || (deps.db !== undefined && isDossierPlaceholder(deps.db, prepared.subject.id)) ? 'create' as const : 'rebuild' as const },
    reads,
    sections: sectionsView(prepared.sections),
    rebuild: rebuildView(prepared.subject, opts.rebuild),
    web: webView(deps, prepared, opts.web, searchCost, { withWeb, withoutWeb }),
    ...(reads.memories.left_out > 0 ? { memories_note: `The page will say it was built from ${memoryCountPhrase(prepared.gathered.memories)}.` } : {}),
    model: { ref: prepared.policy.model, provider: prepared.preview.provider, max_output_tokens: prepared.policy.maxTokens },
    request_bytes: Buffer.byteLength(canonical(prepared.preview.payload as Json), 'utf8'),
    capture,
    cost: { ...cost, calls: check === null ? 1 : 2, note: cost.priced
      ? `${estimateNote(answer, check)}${web ? ' The web pages the build would add are counted at a typical size in the estimate and at their cap in the worst case.' : ''}`
      : 'The model has no pricing, so the cost is not known.' },
    daily_budget: cap,
    ...(cap.fits ? { next: { tool: 'build-dossier', arguments: { node_id: prepared.subject.id, dry_run: false, ...(opts.rebuild ? { rebuild: opts.rebuild } : {}),
      ...(opts.web !== undefined ? { web: opts.web } : {}) },
      purpose: `Write "${prepared.page.title}" with ${check === null ? 'one paid call' : 'two paid calls (the page and its rule check)'} on ${prepared.policy.model}, from today's cap.` } } : {}),
  };
}

export type DossierOutcome = {
  /** `current`: a scheduled rebuild found, when its turn came, that it was no longer behind. */
  readonly outcome: 'written' | 'skipped_budget' | 'error' | 'current';
  readonly page_title: string;
  readonly detail: string;
  readonly node_id?: string;
  readonly output_revision_id?: string;
  readonly lines?: number;
  readonly dropped?: number;
  /** Lines left out for breaking a rule on what may be said (#721). */
  readonly rule_dropped?: number;
  /** Lines from web pages (#745), when the build searched. */
  readonly web_lines?: number;
  /** Links to notes the vault doesn't have, written as plain text (#772). */
  readonly unlinked?: number;
  /** Memories the model said a web page disagrees with that no line of its own included, which code
   *  wrote itself (#790), and any still on no line after that; when the build searched. */
  readonly vault_facts_added?: number;
  readonly vault_facts_left_out?: number;
  readonly cost_usd?: number | null;
};

/** Best effort, as every run's record is: a failed insert warns and the build stands. */
function recordDossierRun(deps: CoreDeps, result: CurateResult, ts: string, durationMs: number): void {
  if (!deps.db) return;
  try {
    recordRun(deps.db, curateResultToRunRow(result, { trigger: 'on-demand', durationMs, ts }));
  } catch (error) {
    console.warn(`[curator] dossier run not recorded for ${result.project}: ${message(error)}`);
  }
}

function failureDetail(error: unknown, capture: HomeCapture | undefined, call?: DossierCallInfo): string {
  if (error instanceof DossierError) return error.message;
  if (isShutdownRefusal(error)) return `${budgetRefusalDetail(error)}. Nothing was written; build it again after the restart.`;
  if (isBudgetRefusal(error)) return `${budgetRefusalDetail(error)}. Nothing was written; build it again once there is budget.`;
  const captureReason = capture?.failureReason
    ?? (error instanceof Error && /^PROVENANCE_[A-Z_]+$/.test(error.message) ? error.message : null);
  if (captureReason) return `The Engine refused to record this build's inputs (${captureReason}); nothing was written. `
    + "Build it again; if it keeps refusing, the Engine's provenance storage or limits need a look.";
  // A failure while a model call was out is the call's: its own plain sentence.
  if (call) return modelFailureDetail(error, call);
  if (error instanceof StructuredCallFailure) return `The model call failed (${error.reason ?? 'unknown reason'}); nothing was written.`;
  return message(error).slice(0, 500);
}

/** What a build's web search came to (#745), for its Log line and reply: empty when it was not asked for. */
export function webPhrase(plan: DossierWebPlan, search: DossierWebSearch | null, lines: number): string {
  if (!plan.wanted) return '';
  if (!plan.on) return `; no web search: ${plan.reason}`;
  if (search === null) return '';
  if (search.failed !== null) return `; the web search failed (${search.failed}), so it was built from the vault alone`;
  if (search.found === 0) return '; the web search found nothing';
  if (search.results.length === 0 && search.trimmed === 0) {
    return `; none of the ${plural(search.found, 'web result')} named ${plan.companies.length > 0 ? 'them with their company' : 'them'}`;
  }
  const kept = search.results.length;
  return `; ${plural(lines, 'line')} from ${kept} of ${plural(search.found, 'web result')}`
    + `${search.leftOut > 0 ? ` (${search.leftOut} did not name ${plan.companies.length > 0 ? 'them with their company' : 'them'})` : ''}`
    + `${search.trimmed > 0 ? `, ${search.trimmed} more left out to fit the capture limits` : ''}`;
}

function plural(count: number, one: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : `${one}s`}`;
}

/** One build, in the curation lane: read afresh, capture, one paid call, stage, publish, record. Never throws.
 *  `placeholder`: a first build's page is written here first (#762), unless the note has a page that is
 *  not a placeholder by then. */
async function runDossier(deps: CoreDeps, target: DossierTarget, pageTitle: string, runRef: string = randomUUID(),
  opts: { readonly placeholder?: boolean } = {}): Promise<DossierOutcome> {
  const startedMs = Date.now();
  const ts = new Date().toISOString();
  const generatedAt = new Date();
  let title = pageTitle;
  let usage: TokenUsage | undefined;
  let model: string | undefined;
  let capture: HomeCapture | undefined;
  let evidenceHash: string | undefined;
  // The model call in flight, for a failure's detail and log line: the page's, then the rule check's.
  let call: { call: DossierCall; maxTokens: number; startedMs: number } | undefined;
  deps.recorder?.setContext({ runRef, trigger: 'on-demand', fn: 'entity-dossier', project: title });
  const costUsd = (): number | null => usage && model ? estimateCostByModel([[model, usage]], catalogPricing(deps.config)) : null;
  let status: ReturnType<typeof buildStatusTracker> | null = null;
  // When the page's write began, and for which note: an answer lost after it may hide a page that
  // went out (Codex, #777).
  let publishStartedAt: string | null = null;
  let subjectId: string | undefined;
  try {
    // The note is checked again here, in the lane, before anything is written (Codex, #777): it may
    // have become a project, or gained a registered wiki, while the build waited.
    const subject = await resolveDossierSubject(deps, target);
    subjectId = subject.id;
    if (deps.db && wikiRootFor(deps.db, subject.title, subject.id)) {
      throw new DossierError('HAS_WIKI', `"${subject.title}" already has a wiki of its own. A dossier is a page of its own and is not built over a wiki.`);
    }
    // A first build's page (#762), as a wiki gets its empty home: written in the lane, the one place
    // writes are serialized, so it can never land on a page another build of it has just published
    // (Codex, #777). Only where the note has no page, or a placeholder no build has written.
    if (opts.placeholder && deps.db
      && ((await deps.engine.wikiStatus(subject.id)).home_node_id === null || isDossierPlaceholder(deps.db, subject.id))) {
      await writeDossierPlaceholder({ engine: deps.engine, db: deps.db }, subject, pageTitle);
    }
    // The page shows the build while it runs, as a wiki's home does: `building` now, `failed` when it
    // ends without writing the page. A written page is stamped current by its own write.
    status = buildStatusTracker(deps, pageTitle, subject.id);
    // The tracker finds the home by its root; the hook's argument is the pipeline's.
    await status.hooks.onBuildStart(subject.id);
    // The search is the build's own (#745): it runs here, in the lane, never in a dry run.
    const p = await prepareDossier(deps, target, generatedAt, runRef, subject, { search: true });
    title = p.page.title;
    model = p.request.model;
    evidenceHash = p.gathered.evidence.evidence_hash;
    capture = new HomeCapture(deps.engine, p.subject.id, runRef, false, p.gathered.collector, generatedAt, p.assembly, {},
      deps.config.curatorTz, p.transform);
    await capture.preflight(p.preview);
    // From here a restart can't tell whether the call was paid (#722): it is reported, not re-run.
    if (deps.db) markDossierCalling(deps.db, runRef);
    const onPrepared = capture.onPrepared;
    const pageCall = () => p.llm.structuredCall({ ...p.request, onPrepared });
    call = { call: 'page', maxTokens: p.request.maxTokens, startedMs: Date.now() };
    const result = deps.usage ? await deps.usage.withContext({ project: title, runRef, purpose: 'entity-dossier' }, pageCall) : await pageCall();
    call = undefined;
    usage = result.usage;
    const modelLines = parseDossierLines(result.output);
    if (modelLines === null) throw new DossierError('MODEL_OUTPUT_INVALID', 'The model returned no lines; nothing was written.');
    const webSection = p.webPrompt?.section ?? null;
    const baseInput = { kind: p.subject.kind, sections: p.shape.sections.map(section => section.name), memories: p.gathered.memoryById, refs: p.gathered.refs,
      sourceTitles: p.gathered.sourceTitles, day: memoryDay(deps.config.curatorTz), today: localDate(generatedAt, deps.config.curatorTz),
      web: p.gathered.webRefs, webSection, noteTitles: p.gathered.noteTitles };
    // A vault fact a web page disagrees with must stay on the page (#790): the model names them, and
    // code writes one no line kept, before the rule check, which reads it with the model's lines.
    const disagreements = p.webPrompt ? parseDossierDisagreements(result.output) : [];
    const { lines, added } = addMissingVaultFacts({ disagreements, lines: modelLines, lineInput: baseInput });
    // A vault section may link a note the build never read, when the vault has it (#772); the rule
    // check reads the lines with their links as the page will write them.
    const vaultTitles = await vaultLinkTitles(deps.engine, unknownLinkNames(lines, p.gathered.noteTitles, webSection), title);
    const lineInput = { ...baseInput, vaultTitles };
    // The rule check (#721): the model lines behind breaking lines are left out, and a breaking
    // "Last contact" withheld (`applyDossierRuleCheck`, shared with eval:dossier).
    const rules = p.gathered.memories.rules;
    call = { call: 'rule check', maxTokens: p.request.maxTokens, startedMs: Date.now() };
    const checked = await applyDossierRuleCheck(p.llm, { model: p.request.model, maxTokens: p.request.maxTokens, lines, lineInput, rules,
      lastContact: p.gathered.lastContact,
      call: check => deps.usage ? deps.usage.withContext({ project: title, runRef, purpose: 'entity-dossier-rules' }, check) : check() });
    call = undefined;
    if (checked.usage) usage = plusUsage(usage, checked.usage);
    const { lines: shown, ruleDropped, contactWithheld } = checked;
    const rulesUnchecked = checked.ruled === false;
    for (const entry of checked.breaks) {
      console.warn(`[curator] dossier "${title}": ${entry.what} left out, it breaks ${entry.breaks.map(b => `memory ${b.rule.id}${b.words ? ` ("${b.words.slice(0, 80)}")` : ''}`).join('; ')}`);
    }
    const sources = sourcesPhrase(p.gathered.memories, p.gathered.counts);
    const page = renderDossierPage({ ...lineInput, lines: shown, rules: p.gathered.memories.rules, lastContact: p.gathered.lastContact,
      contactSearched: p.gathered.contactSearched, contactWithheld,
      header: `_Built ${localDate(generatedAt, deps.config.curatorTz)} from ${sources}. Each line gives where it came from, and the time it states or the day it was noted._` });
    if (page.dropped > 0) {
      console.warn(`[curator] dossier "${title}": ${page.dropped} of the model's lines left out (${droppedPhrase(page.droppedWhy)}); first: `
        + JSON.stringify(page.droppedExamples.map(line => ({ why: line.reason, section: line.section, text: line.text.slice(0, 120),
          memory_ids: line.memory_ids, note_ids: line.note_ids }))));
    }
    // A page needs a line of the model's own: one held up only by a fact code added (#790) is not written.
    const modelSet = new Set(modelLines);
    const modelKept = added.length === 0 ? page.kept : renderDossierLines({ ...lineInput, lines: shown.filter(line => modelSet.has(line)) }).length;
    if (modelKept === 0) {
      // The model's answer, as it came back, for the server log: nothing else keeps it.
      console.warn(`[curator] dossier "${title}": no line kept; the model's answer (first 4,000 characters): ${JSON.stringify(result.output).slice(0, 4000)}`);
      const first = page.droppedExamples[0];
      const example = first ? ` First: "${first.text.slice(0, 80)}" in "${first.section}", citing ${[...first.memory_ids.map(id => `m${id}`), ...first.note_ids].join(', ') || 'nothing'}.` : '';
      throw new DossierError('NOTHING_CITED', ruleDropped > 0
        ? `Of the model's ${modelLines.length} lines, ${ruleDropped} broke a rule on what may be said and the rest were left out (${droppedPhrase(page.droppedWhy)}), so nothing was written.${example}`
        : `None of the model's ${modelLines.length} lines could be kept (${droppedPhrase(page.droppedWhy)}), so nothing was written.${example}`);
    }
    const written = writtenVaultFacts(added, shown, lineInput);
    const leftOut = vaultFactsLeftOut({ disagreements, lines, shown, lineInput });
    const ruleNote = `${ruleDropped > 0 ? `; ${ruleDropped} left out for breaking a rule on what to say` : ''}`
      + `${contactWithheld ? '; the last contact left out for breaking a rule on what to say' : ''}`
      + `${rulesUnchecked ? '; rules not checked (the check gave no ruling)' : ''}`
      + unlinkedPhrase(page.unlinked)
      + webPhrase(p.webPlan, p.gathered.web, page.webLines)
      + addedPhrase(written) + leftOutPhrase(leftOut);
    const log = stampLog(`Dossier built from ${sources}: ${page.kept} lines`
      + `${page.dropped > 0 ? `; ${page.dropped} left out (${droppedPhrase(page.droppedWhy)})` : ''}${ruleNote}.`, generatedAt, deps.config.curatorTz);
    const contribution: Contribution = [
      { name: 'At a glance', mode: 'replace', content: page.content },
      // Keeps equal same-day entries apart without visible noise, as a home refresh's log does.
      { name: 'Log', mode: 'append', content: `${log}\n<!-- dossier-run:${runRef} -->` },
    ];
    // The model's lines as it gave them; a line code added (#790) is on the page like its other lines.
    const binding = await capture.stageContribution(contribution, { lines: JSON.stringify(modelLines) });
    if (!binding) throw new Error('PROVENANCE_UNAVAILABLE');
    const publication: WikiReconcileInput = { project: p.subject.title, project_id: p.subject.id,
      reconcile_key: `wiki-reconcile:provenance-v1:${binding.derivation_id}`, pages: [],
      home: { ...(p.homeVersion === undefined ? {} : { expected_version: p.homeVersion }), sections: contribution,
        evidence_hash: evidenceHash, curated_at: generatedAt.toISOString(), refresh_live: true, provenance: binding, title_suffix: 'Dossier' } };
    await deps.engine.wikiReconcile({ ...publication, dry_run: true });
    // From here the page may be written even if this process is stopped (#722, Codex on #732).
    publishStartedAt = new Date().toISOString();
    if (deps.db) markDossierPublishing(deps.db, runRef, publishStartedAt);
    const { data } = await deps.engine.wikiReconcile({ ...publication, dry_run: false }, { record: false });
    title = data.home.title;
    // The publish's own action (#776): what was written, by name, as a wiki's home gets its line.
    deps.recorder?.record({ action: 'dossier-written', nodeId: data.home.node_id ?? undefined, target: title,
      detail: `wrote "${title}" (${page.kept} ${page.kept === 1 ? 'line' : 'lines'})` });
    const receipt: OutputReceipt | undefined = data.provenance_receipt;
    if (!receipt) throw new Error('The Engine wrote the page but returned no capture receipt.');
    // The record the behind check and the nightly rebuilds read (#714). Best effort: the page stands.
    if (deps.db) {
      try {
        recordDossierBuild(deps.db, { nodeId: p.subject.id, pageTitle: title, homeId: receipt.output_node_id,
          outputRevisionId: receipt.output_revision_id, builtAt: generatedAt.toISOString(), memoryTotal: p.gathered.memories.total });
      } catch (error) {
        console.warn(`[curator] dossier "${title}" not recorded: ${message(error)}`);
      }
    }
    const detail = `Wrote "${title}": ${page.kept} lines from ${sources}`
      + `${page.undated > 0 ? `, ${page.undated} without a day` : ''}`
      + `${page.dropped > 0 ? `; ${page.dropped} left out for citing nothing the build showed` : ''}${ruleNote}.`;
    recordDossierRun(deps, { project: title, outcome: 'written', dryRun: false, detail, ...(usage ? { usage } : {}), costUsd: costUsd(),
      evidenceHash, wikiCuratedAt: generatedAt.toISOString(), runRef }, ts, Date.now() - startedMs);
    const search = p.gathered.web;
    deps.recorder?.summary('entity-dossier', detail, { page: title, lines: page.kept, dropped: page.dropped, undated: page.undated,
      unlinked: page.unlinked, rule_dropped: ruleDropped, contact_withheld: contactWithheld, rules_checked: checked.ruled === true,
      memories: p.gathered.memories.rules.length + p.gathered.memories.facts.length, memories_left_out: p.gathered.memories.omitted,
      ...(p.webPlan.wanted ? { web: { searched: search !== null, found: search?.found ?? 0, kept: search?.results.length ?? 0,
        left_out: search?.leftOut ?? 0, trimmed: search?.trimmed ?? 0, lines: page.webLines,
        disagreements: disagreements.length, vault_facts_added: written.length, vault_facts_left_out: leftOut.length,
        ...(search?.failed ? { failed: search.failed } : {}),
        ...(search?.provider ? { provider: search.provider } : {}),
        ...(p.webPlan.reason ? { reason: p.webPlan.reason } : {}) } } : {}),
      output_revision_id: receipt.output_revision_id }, false);
    await status?.finish({ outcome: 'written' });
    return { outcome: 'written', page_title: title, detail, node_id: receipt.output_node_id, output_revision_id: receipt.output_revision_id,
      lines: page.kept, dropped: page.dropped, rule_dropped: ruleDropped, unlinked: page.unlinked,
      ...(p.webPlan.wanted ? { web_lines: page.webLines, vault_facts_added: written.length, vault_facts_left_out: leftOut.length } : {}),
      cost_usd: costUsd() };
  } catch (error) {
    // Release what the capture reserved; an Engine that can't answer leaves it to the lease.
    await capture?.fail();
    // A failed call's usage adds to what the build's earlier call spent (the rule check follows the page).
    if (error instanceof StructuredCallFailure && error.usage !== undefined) usage = plusUsage(usage, error.usage);
    const outcome = isBudgetRefusal(error) && !isShutdownRefusal(error) ? 'skipped_budget' as const : 'error' as const;
    const info: DossierCallInfo | undefined = call
      ? { call: call.call, maxTokens: call.maxTokens, ...(model ? { model } : {}), durationMs: Date.now() - call.startedMs } : undefined;
    // What the provider sent back, for the server log: nothing else keeps it.
    if (info && outcome === 'error' && !isShutdownRefusal(error) && !(error instanceof DossierError)) console.warn(modelFailureLog(title, error, info));
    const detail = failureDetail(error, capture, info);
    recordDossierRun(deps, { project: title, outcome, dryRun: false, detail, ...(usage ? { usage } : {}), costUsd: costUsd(),
      ...(evidenceHash ? { evidenceHash } : {}), wikiCuratedAt: null, runRef }, ts, Date.now() - startedMs);
    deps.recorder?.summary('entity-dossier', `Dossier "${title}" not written: ${detail}`, { page: title, outcome }, false);
    await status?.finish({ outcome });
    // A placeholder whose first build wrote nothing stays, saying so (owner, 2026-11-29, #762). Only once
    // the build passed its recheck: a note refused there may have a wiki that reuses the page (Codex, #777).
    let wroteNothing = status !== null;
    if (publishStartedAt !== null && deps.db && subjectId !== undefined) {
      // The page's write began: its answer may be what was lost (a timeout, no receipt), so the Engine
      // is asked, as a restart asks it (Codex, #777). A page that went out is recorded, and its text kept.
      const published = await publishedAfter(deps, { nodeId: subjectId, pageTitle: title, updatedAt: publishStartedAt });
      if (published) {
        recordDossierBuild(deps.db, { nodeId: subjectId, pageTitle: title, homeId: published.homeId,
          outputRevisionId: published.outputRevisionId, builtAt: generatedAt.toISOString(), memoryTotal: null });
      }
      wroteNothing &&= published === false;
    }
    if (wroteNothing && deps.db && target.node_id) await markPlaceholderFailed({ engine: deps.engine, db: deps.db }, target.node_id, title, detail);
    return { outcome, page_title: title, detail, cost_usd: costUsd() };
  } finally {
    deps.recorder?.setContext(null);
    // The build ended, written or not: nothing for a restart to pick up (#722).
    if (deps.db) {
      try { finishDossierBuild(deps.db, runRef); } catch (error) { console.warn(`[curator] dossier build ${runRef} not cleared: ${message(error)}`); }
    }
  }
}

export type DossierStart =
  | { readonly dry_run: false; readonly status: 'queued' | 'in_progress'; readonly subject: ReturnType<typeof subjectOf>;
    readonly page: { readonly title: string }; readonly queued_at: string; readonly detail: string;
    readonly follow: { readonly tool: 'curator-status'; readonly arguments: { readonly project: string } } }
  | ({ readonly dry_run: false; readonly status: DossierOutcome['outcome']; readonly subject: ReturnType<typeof subjectOf> } & DossierOutcome);

/**
 * A paid build. The free checks run first, so a refusal (the note, the capture limits, an older
 * Engine, the daily cap) comes back at once and nothing is queued. The server then queues the build
 * through `BackgroundBuilds` and replies; the build reads its evidence again when its turn comes.
 * Without background builds (the CLI, tests) it runs before the call returns.
 */
export async function startDossier(deps: CoreDeps, target: DossierTarget, opts: {
  readonly rebuild?: DossierRebuild;
  /** Search the web (#745): set on the note as `dossier_web: true` (false removes it) before the build is queued. */
  readonly web?: boolean;
  /** Await the build's outcome, still tracked in background builds (the nightly phase, #714). */
  readonly wait?: boolean;
  /** Asked when the build's turn in the queue comes; false skips it (a scheduled rebuild no longer behind). */
  readonly stillWanted?: () => Promise<boolean>;
} = {}): Promise<DossierStart> {
  const subject = await resolveDossierSubject(deps, target);
  const follow = (title: string) => ({ tool: 'curator-status' as const, arguments: { project: title } });
  const existing = deps.builds?.get(dossierBuildKey(subject.id));
  if (existing) {
    return { dry_run: false, status: 'in_progress', subject: subjectOf(subject), page: { title: existing.name ?? subject.title },
      queued_at: existing.since, detail: 'A build of this dossier is already queued or running, so nothing was started. Follow it with curator-status.',
      follow: follow(existing.name ?? subject.title) };
  }
  const prepared = await prepareDossier(deps, target, new Date(), randomUUID(), subject, { wanted: opts.web, search: false });
  const rules = prepared.gathered.memories.rules;
  // The pages a search would add count at their cap (#745): the search itself runs in the lane.
  const cost = costOf(deps, prepared.request, null, rules.length > 0 ? { rules, answer: null } : null,
    prepared.webPlan.on ? { estimate: webBytesEstimate(deps.config), bound: webBytesBound(deps.config) } : null);
  let cap: DailyCap;
  try {
    cap = await dailyCapFor(deps, prepared.request.model, prepared.preview.provider, cost);
  } catch (error) {
    throw new DossierError('DAILY_BUDGET', `${budgetRefusalDetail(error)}. Nothing was queued.`);
  }
  if (cap.refusal) throw new DossierError('DAILY_BUDGET', `${cap.refusal}. Nothing was queued; build it again once there is budget.`);
  // `rebuild` sets the note's own field (#714; owner, 2026-11-21), the one a person edits by hand.
  // Manual removes it. Set before the build is queued, so it holds whatever the build's outcome.
  // `web` does the same with `dossier_web` (#745; owner, 2026-11-29), in the same write.
  const fields: Record<string, unknown> = {};
  if (opts.rebuild !== undefined && rebuildOf(subject.node.fields?.[DOSSIER_FIELD]) !== opts.rebuild
    && !(opts.rebuild === 'manual' && fieldValue(subject.node.fields?.[DOSSIER_FIELD]) === undefined)) {
    fields[DOSSIER_FIELD] = opts.rebuild === 'on-change' ? 'on-change' : null;
  }
  if (opts.web !== undefined && asksForWeb(subject.node.fields?.[DOSSIER_WEB_FIELD]) !== opts.web) fields[DOSSIER_WEB_FIELD] = opts.web ? true : null;
  const title = prepared.page.title;
  const runRef = randomUUID();
  // The field changes are the build's (#776): recorded under its run, so its entry shows them, never
  // under whatever build happens to hold the shared context.
  if (Object.keys(fields).length > 0) {
    const write = () => deps.engine.updateNodeFields(subject.id, fields, subject.title);
    await (deps.recorder ? deps.recorder.withContext({ runRef, trigger: 'on-demand', fn: 'entity-dossier', project: title }, write) : write());
  }
  // A build asked for on demand writes its own journal entry when it ends, written or not, as an
  // on-demand wiki build does (#776). A scheduled rebuild is the sweep's, in its entry under "Dossiers".
  const ownEntry = opts.stillWanted === undefined;
  // Recorded before it is queued (#722): a restart before its call starts it again.
  if (deps.db) queueDossierBuild(deps.db, { runRef, nodeId: subject.id, pageTitle: title, scheduled: opts.stillWanted !== undefined });
  // A first build gets its page when its turn in the lane comes (#762): a nightly rebuild has one already.
  const firstBuild = deps.db !== undefined && opts.stillWanted === undefined
    && (prepared.page.created || isDossierPlaceholder(deps.db, subject.id));
  // Labelled by the page title, as wiki builds are by theirs: curator-status's queue.current then names
  // the build its caller follows, so a panel can tell its own build running from one queued behind (#715).
  const build = () => deps.queue.enqueue(title, async (): Promise<DossierOutcome> => {
    if (opts.stillWanted && !(await opts.stillWanted())) {
      if (deps.db) finishDossierBuild(deps.db, runRef);
      return { outcome: 'current', page_title: title, detail: `"${title}" was current by the time its turn came, so it was not rebuilt.` };
    }
    return runDossier(deps, { node_id: subject.id }, title, runRef, { placeholder: firstBuild });
  });
  // The entry is written once the build has left the lane, so it holds no other build up.
  const work = async (): Promise<DossierOutcome> => {
    try {
      return await build();
    } finally {
      if (ownEntry) await journalDossierRuns(deps, [runRef], `on-demand: ${title}`);
    }
  };
  if (!deps.builds) {
    const outcome = await work();
    return { dry_run: false, status: outcome.outcome, subject: subjectOf(subject), ...outcome };
  }
  let running: Promise<DossierOutcome> | undefined;
  const queued = deps.builds.start([projectBuildKey(title), dossierBuildKey(subject.id)], `dossier ${title}`, subject.id,
    () => (running = work()),
    detail => recordDossierRun(deps, { project: title, outcome: 'error', dryRun: false, detail }, new Date().toISOString(), 0), title);
  if (!queued.started && deps.db) finishDossierBuild(deps.db, runRef);
  if (opts.wait && queued.started && running) {
    const outcome = await running;
    return { dry_run: false, status: outcome.outcome, subject: subjectOf(subject), ...outcome };
  }
  return { dry_run: false, status: queued.started ? 'queued' : 'in_progress', subject: subjectOf(subject), page: { title },
    queued_at: queued.build.since,
    detail: queued.started
      ? `Queued "${title}": ${prepared.webPlan.on ? 'one web search, then ' : ''}${rules.length > 0 ? 'two paid calls (the page and its rule check)' : 'one paid call'} on ${prepared.policy.model}, paid from today's cap. `
        + `${firstBuild ? 'Its page appears in the vault, saying it is being built, as soon as the build starts. ' : ''}`
        + `${prepared.webPlan.wanted && !prepared.webPlan.on ? `No web search: ${prepared.webPlan.reason} ` : ''}It ${BUILD_TIME.dossier}. `
        + `Follow it with curator-status and project "${title}"; do not call again to check.`
      : 'A build of this dossier is already queued or running, so nothing was started. Follow it with curator-status.',
    follow: follow(title) };
}

/** What a restart did with the dossier builds a gone process left (#722). */
export interface DossierRecovery { readonly restarted: number; readonly reported: number }

/** Whether the page went out after `row` began publishing: its newest output then, false, or null when the Engine can't tell. */
async function publishedAfter(deps: CoreDeps, row: Pick<DossierBuildRow, 'nodeId' | 'pageTitle' | 'updatedAt'>): Promise<{ homeId: string; outputRevisionId: string } | false | null> {
  try {
    const homeId = (await deps.engine.wikiStatus(row.nodeId)).home_node_id;
    if (homeId === null) return false;
    const read = await deps.engine.inspectProvenance({ select: 'node', node_id: homeId, limit: 1 });
    if (read.select !== 'node') return null;
    const latest = read.outputs[0];
    if (!latest) return false;
    return latest.receipt.committed_at >= row.updatedAt ? { homeId, outputRevisionId: latest.receipt.output_revision_id } : false;
  } catch (error) {
    console.warn(`[curator] dossier "${row.pageTitle}": whether its page went out could not be read: ${message(error)}`);
    return null;
  }
}

/**
 * The dossier builds a gone process left (a crash, a kill, a restart that gave up waiting). One
 * that never sent its call is started again through the live path, its free checks and the daily
 * cap included, and a scheduled one only while its note still asks for it and it is behind
 * (`scheduledRebuildWanted`; Codex, #732). One whose call may have gone out is reported as an
 * error run and in the journal, never re-run, since the call may have been paid. One cut off while
 * publishing is checked with the Engine: written (recorded, with a run that says so), not written
 * (reported like a cut-off call), or unknown (reported so the owner looks at the page). A row is
 * deleted only once its replacement is queued or its outcome recorded, so a second crash during
 * recovery leaves it for the next start (Codex, #732).
 */
export async function recoverDossierBuilds(deps: CoreDeps, log: (line: string) => void): Promise<DossierRecovery> {
  if (!deps.db) return { restarted: 0, reported: 0 };
  const db = deps.db;
  let restarted = 0;
  let reported = 0;
  const reportedRuns: DossierBuildRow[] = [];
  const report = (row: DossierBuildRow, outcome: 'error' | 'written', detail: string, stats: Record<string, unknown>): void => {
    reportedRuns.push(row);
    recordDossierRun(deps, { project: row.pageTitle, outcome, dryRun: false, detail, runRef: row.runRef }, new Date().toISOString(), 0);
    deps.recorder?.summaryWithContext({ runRef: row.runRef, trigger: 'on-demand', fn: 'entity-dossier', project: row.pageTitle },
      `Dossier "${row.pageTitle}": ${detail}`, { page: row.pageTitle, ...stats }, false);
    log(`dossier "${row.pageTitle}": ${detail}`);
  };
  const cutOffCall = 'A restart cut this build off after its model call went out: the call may have been paid, and nothing was written. '
    + 'It was not run again; build it again for the page.';
  for (const row of leftDossierBuilds(db, processAlive)) {
    if (row.state === 'queued') {
      try {
        const started = await startDossier(deps, { node_id: row.nodeId },
          row.scheduled ? { stillWanted: scheduledRebuildWanted(deps, row.nodeId) } : {});
        restarted += 1;
        log(`dossier "${row.pageTitle}": a restart cut it off before its call; started again (${started.status})`);
      } catch (error) {
        report(row, 'error', `A restart cut this build off before its model call, and starting it again was refused: ${failureDetail(error, undefined)}`,
          { outcome: 'refused' });
      }
      finishDossierBuild(db, row.runRef);
      continue;
    }
    if (row.state === 'calling') {
      report(row, 'error', cutOffCall, { outcome: 'uncertain' });
      reported += 1;
      finishDossierBuild(db, row.runRef);
      continue;
    }
    const published = await publishedAfter(deps, row);
    if (published === null) {
      report(row, 'error', 'A restart cut this build off while its page was being written, and whether it was written could not be read. '
        + 'Look at the page before building it again.', { outcome: 'unknown' });
    } else if (published) {
      recordDossierBuild(db, { nodeId: row.nodeId, pageTitle: row.pageTitle, homeId: published.homeId,
        outputRevisionId: published.outputRevisionId, builtAt: row.updatedAt, memoryTotal: null });
      report(row, 'written', 'The page was written; a restart cut off only what came after.', { outcome: 'written',
        output_revision_id: published.outputRevisionId });
    } else {
      report(row, 'error', cutOffCall, { outcome: 'uncertain' });
    }
    reported += 1;
    finishDossierBuild(db, row.runRef);
  }
  // What a restart found is said in an entry of its own (#776), not left for the next nightly one.
  // A build started again writes its own when it ends.
  if (reportedRuns.length > 0) {
    await journalDossierRuns(deps, reportedRuns.map(row => row.runRef),
      reportedRuns.length === 1 ? `restart: ${reportedRuns[0]!.pageTitle}` : `restart: ${reportedRuns.length} dossier builds`);
  }
  return { restarted, reported };
}
