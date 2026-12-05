import { prepareHomeEvidence } from './home-evidence.js';
export { gatherGapFillCandidates, gatherHomeReads } from './home-evidence.js';
import type { CorrectionInput } from './provenance-evidence.js';
import { randomUUID } from 'node:crypto';
import type { LlmClient } from './llm/types.js';
import type { Config } from './config.js';
import { Engine } from './engine.js';
import { SPEC_A_SYSTEM_PROMPT } from './synthesize.js';
import { HOME_RETRY_WAIT_MS, runReconciliationPipeline, type BuildStatusHooks } from './reconciliation-pipeline.js';
import type { PageNoteBaseline } from './page-synthesis.js';
import { persistMemories } from './persist-memories.js';
import type { CurateResult, ExistingWiki, ProjectRef } from './types.js';
import type { SourceObservation } from './provenance-types.js';
import { addUsage } from './pricing.js';
import type { DeferredCreates } from './db/deferred-creates.js';
import type { StageCheckpointStore } from './stage-checkpoints.js';
import { changedEvidenceComponents, type EvidenceManifest } from './db/evidence-manifests.js';
export { curateRequestedPage } from './requested-page.js';
export type { PageRequestSpec, RequestedPageOutcome } from './requested-page.js';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function promptOrDefault(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

/**
 * How long a build whose notes changed while it ran waits before it is built again. Edits come in
 * bursts (a task ticked off, then its note saved again), so waiting out the burst is what lets the
 * second build through. The same wait as the home's own retry.
 */
export const REBUILD_AFTER_EDITS_WAIT_MS = HOME_RETRY_WAIT_MS;

const waitForEditsToSettle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, REBUILD_AFTER_EDITS_WAIT_MS));

/** Notes named in a run's detail when its notes changed mid-build; the rest are counted. */
const CHANGED_NOTES_NAMED = 3;

type CurateProjectOptions = {
  readonly preview?: boolean;
  readonly failureHoldHash?: string | null;
  /** Evidence the current narrative was written from; enables task-only live refreshes. */
  readonly priorManifest?: EvidenceManifest | null;
  /** The daily budget is spent: only the no-model skip and live-refresh paths may run. */
  readonly budgetSpent?: string;
  /** Creates the last written run deferred under the per-run cap. */
  readonly deferred?: DeferredCreates | null;
  /** Paid stage results a failed run left for the same inputs. */
  readonly checkpoints?: StageCheckpointStore;
  /** What each sub-page was last built from (#352); absent without a Curator DB, and then every
   *  page is synthesized in full. */
  readonly readPageNoteStates?: (pageIds: readonly string[]) => ReadonlyMap<string, PageNoteBaseline>;
  /** Pairs of the build's memories the reconciler kept both of (#474 idea 4); absent without a Curator DB. */
  readonly readMemoryConflicts?: (memoryIds: readonly number[]) => ReadonlyArray<readonly [number, number]>;
  /** The home's status around a written build (#547). */
  readonly buildStatus?: BuildStatusHooks;
  /** Waits before a build whose notes changed while it ran is built again (default
   *  {@link REBUILD_AFTER_EDITS_WAIT_MS}). Tests pass one that returns at once. */
  readonly waitBeforeRebuild?: () => Promise<void>;
};

/** The notes a build's gate read, as the Engine observed them (a captured build only). */
type ObservedNotes = Readonly<Record<string, SourceObservation>>;

/**
 * Curate one project into a multi-page wiki spine. Gathers typed evidence in one
 * project-evidence call, gates on the engine's evidence_hash (stored on the wiki
 * home node), then synthesizes the home overview (strong model) and a short
 * "why it matters" brief per non-empty sub-page (cheap model). Sub-pages are
 * written first so the home's live sub-page index lists them; the home is written
 * last. Curation state is stamped only when every write succeeded. Never throws —
 * every outcome is captured in the returned CurateResult.
 *
 * A captured build that the Engine refuses because a note or memory it read was saved again while
 * it ran (`notesChangedMidBuild`) waits a minute and is built once more, from a fresh read; the
 * result says which notes changed and costs both builds.
 */
export async function curateProject(
  engine: Engine,
  llm: LlmClient,
  config: Config,
  project: ProjectRef,
  dryRun: boolean,
  force = false,
  pinnedNodeIds: ReadonlySet<string> = new Set(),
  corrections: readonly string[] = [],
  runRef: string = randomUUID(),
  trackedCorrections?: readonly CorrectionInput[],
  options: CurateProjectOptions = {},
): Promise<CurateResult> {
  const build = (onRead: (observed: ObservedNotes | undefined) => void) => buildProject(engine, llm, config, project, dryRun, force,
    pinnedNodeIds, corrections, runRef, trackedCorrections, options, onRead);
  let firstRead: ObservedNotes | undefined;
  const first = await build(observed => { firstRead = observed; });
  if (dryRun || first.notesChangedMidBuild !== true) return first;
  await (options.waitBeforeRebuild ?? waitForEditsToSettle)();
  let secondRead: ObservedNotes | undefined;
  const second = await build(observed => { secondRead = observed; });
  return rebuiltAfterEdits(first, second, changedNotes(firstRead, secondRead));
}

/** The titles of the notes the first read saw that the second saw changed. A note the second
 *  read no longer holds is not named: it may only have left the evidence's windows. */
export function changedNotes(before: ObservedNotes | undefined, after: ObservedNotes | undefined): string[] {
  if (!before || !after) return [];
  return Object.entries(before).flatMap(([id, observation]) => {
    const now = after[id];
    return now && now.observation_digest !== observation.observation_digest ? [observation.label ?? now.label ?? id] : [];
  });
}

function whatChanged(titles: readonly string[]): string {
  if (titles.length === 0) return 'a note or memory it read changed';
  const named = titles.slice(0, CHANGED_NOTES_NAMED).map(title => `"${title}"`);
  const more = titles.length - named.length;
  const list = more > 0 ? `${named.join(', ')} and ${more} more` : named.length === 1 ? named[0]!
    : `${named.slice(0, -1).join(', ')} and ${named.at(-1)!}`;
  return `${list} changed`;
}

/** The second build's result, saying why there were two, and costing both. */
function rebuiltAfterEdits(first: CurateResult, second: CurateResult, titles: readonly string[]): CurateResult {
  const changed = `${whatChanged(titles)} while the build ran`;
  const detail = second.outcome === 'written'
    ? `${second.detail ?? 'wiki reconciled'}; ${changed}, so it waited a minute and built again from the notes as they are now`
    : second.notesChangedMidBuild
      ? `${changed}, and notes changed again while it built a second time a minute later, so nothing was written; `
        + `build it again once they are not being edited (${second.detail ?? 'error'})`
      : `${changed}, so it waited a minute and built again, and that build did not write: ${second.detail ?? second.outcome}`;
  const usage = first.usage && second.usage ? addUsage(first.usage, second.usage) : second.usage ?? first.usage;
  const costUsd = first.costUsd === null || second.costUsd === null ? null
    : first.costUsd === undefined && second.costUsd === undefined ? undefined : (first.costUsd ?? 0) + (second.costUsd ?? 0);
  const audit = second.topologyAudit;
  return {
    ...second,
    detail,
    ...(usage === undefined ? {} : { usage }),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(second.outcome === 'written' && audit ? { topologyAudit: { ...audit, warnings: [...(audit.warnings ?? []), `${changed}; built again`] } } : {}),
  };
}

/** One build, as `curateProject` describes. `onRead` gets the gate's read of the notes, as the
 *  Engine observed them, so a second build can say which changed. */
async function buildProject(
  engine: Engine,
  llm: LlmClient,
  config: Config,
  project: ProjectRef,
  dryRun: boolean,
  force: boolean,
  pinnedNodeIds: ReadonlySet<string>,
  corrections: readonly string[],
  runRef: string,
  trackedCorrections: readonly CorrectionInput[] | undefined,
  options: CurateProjectOptions,
  onRead: (observed: ObservedNotes | undefined) => void,
): Promise<CurateResult> {
  try {
    const tracked = config.projectHomeProvenanceEnabled === true;
    const readEvidence = (ref: string) => tracked
      ? engine.projectEvidence(ref, config.meetingReads, undefined, { includeProvenance: true })
      : engine.projectEvidence(ref, config.meetingReads);
    const evidence = await readEvidence(project.id ?? project.title);
    onRead(evidence.provenance_observations?.nodes);
    const wikiRootId = evidence.project.id;
    const existingWiki = withRequestedPins(evidence.existing_wiki, pinnedNodeIds);
    const pinnedTitles = new Set(existingWiki.subpages.filter(page => pinnedNodeIds.has(page.id)).map(page => page.title));
    const currentHash = evidence.evidence_hash;
    const homeId = evidence.existing_wiki.home_id;
    const components = evidence.evidence_components;
    const manifest = options.priorManifest ?? null;
    // A manifest only describes the narrative when it matches the hash stamped on the home.
    const changed = components && manifest && manifest.evidenceHash === existingWiki.home?.wiki_evidence_hash
      ? changedEvidenceComponents(manifest.components, components) : undefined;
    const taskOnlyDays = config.wikiTaskOnlyRefreshDays ?? 7;
    const narrativeAgeMs = manifest ? Date.now() - Date.parse(manifest.curatedAt) : Number.POSITIVE_INFINITY;
    const taskOnlyChange = changed !== undefined && changed.length > 0 && changed.every(component => component === 'tasks')
      && narrativeAgeMs < taskOnlyDays * 86_400_000;
    const pipeline = await runReconciliationPipeline({
      engine,
      llm,
      config,
      project: project.title,
      rootTitle: evidence.project.title,
      wikiRootId,
      evidenceHash: currentHash,
      existingWiki,
      dryRun,
      preview: options.preview ?? false,
      failureHoldHash: options.failureHoldHash ?? null,
      ...(options.budgetSpent === undefined ? {} : { budgetSpent: options.budgetSpent }),
      taskOnlyChange,
      deferred: options.deferred ?? null,
      ...(options.checkpoints ? { checkpoints: options.checkpoints } : {}),
      ...(options.readPageNoteStates ? { pageNoteStates: options.readPageNoteStates(existingWiki.subpages.map(page => page.id)) } : {}),
      ...(changed === undefined ? {} : { changedComponents: changed }),
      refreshLive: dry => engine.wikiRefreshLive(wikiRootId, dry),
      ...(options.buildStatus ? { buildStatus: options.buildStatus } : {}),
      force,
      topologySystem: config.curatorTopologyPrompt,
      adjudicationSystem: config.curatorCreateAdjudicationPrompt,
      pageSystem: config.curatorPagePrompt,
      homeSystem: promptOrDefault(config.curatorProjectHomePrompt, SPEC_A_SYSTEM_PROMPT),
      ...(tracked ? { provenanceRunRef: runRef } : {}),
      // `fresh`: the home's retry after an edit changed its evidence mid-build reads the project again.
      prepareEvidence: async (policy, read) => prepareHomeEvidence({ homePolicy: policy.home, engine, llm, config, project,
        evidence: read?.fresh ? await readEvidence(wikiRootId) : evidence, pinnedTitles, corrections, runRef, trackedCorrections,
        ...(options.readMemoryConflicts ? { readConflicts: options.readMemoryConflicts } : {}) }),
    });
    if (pipeline.result.outcome !== 'written') {
      return changed === undefined ? pipeline.result : { ...pipeline.result, changedComponents: changed };
    }

    const memoryResults = await persistMemories(engine, homeId, pipeline.memories, {
      enabled: config.memoryWriteEnabled, cap: config.memoryWriteCap, dryRun,
      evidence: { runRef, hash: currentHash }, sourceRef: project.title,
    });
    return {
      ...pipeline.result,
      ...(changed?.length ? { detail: `${pipeline.result.detail ?? 'wiki reconciled'}; changed: ${changed.join(', ')}`, changedComponents: changed } : {}),
      ...(components ? { evidenceComponents: components } : {}),
      memories: memoryResults.length > 0 ? memoryResults : undefined,
    };
  } catch (err) {
    return { project: project.title, outcome: 'error', detail: `catalog: ${errMessage(err)}`, dryRun };
  }
}

function withRequestedPins(
  existingWiki: ExistingWiki,
  pinnedNodeIds: ReadonlySet<string>,
): ExistingWiki {
  if (pinnedNodeIds.size === 0) return existingWiki;
  return {
    ...existingWiki,
    subpages: existingWiki.subpages.map(page => pinnedNodeIds.has(page.id)
      ? { ...page, wiki_pinned: true, wiki_origin: 'requested' }
      : page),
  };
}
