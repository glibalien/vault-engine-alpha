import { beforeEach, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import type { LlmClient } from '../src/llm/types.js';
import type { ReconciliationPipelineInput } from '../src/reconciliation-pipeline.js';
import type { SourceObservation } from '../src/provenance-types.js';
import type { CurateResult, ExistingWiki, ProjectEvidence, ProjectRef } from '../src/types.js';

// A build the Engine refuses because a note it read was saved again while it ran is built once
// more, a minute later, from a fresh read (the pipeline marks it `notesChangedMidBuild`).
const script = vi.hoisted(() => ({ results: [] as CurateResult[], inputs: [] as ReconciliationPipelineInput[] }));

vi.mock('../src/reconciliation-pipeline.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/reconciliation-pipeline.js')>(),
  runReconciliationPipeline: vi.fn(async (input: ReconciliationPipelineInput) => {
    script.inputs.push(input);
    const result = script.results.shift();
    if (!result) throw new Error('unexpected build');
    return { result, memories: [] };
  }),
}));

const { changedNotes, curateProject } = await import('../src/curate.js');

const project: ProjectRef = { id: 'p1', title: 'Project Alpha', file_path: 'Projects/Project Alpha.md', status: 'in-progress' };
const existingWiki: ExistingWiki = { home_id: 'home', home: { id: 'home', version: 1, wiki_evidence_hash: 'old', wiki_topology_hash: 'stored' },
  topology_hash: 'current', catalog_valid: true, subpages: [] };
const config = { projectHomeProvenanceEnabled: true, meetingReads: 10 } as Config;
const usage = { input: 100, output: 10, cacheWrite: 0, cacheRead: 0 };

function observed(id: string, label: string, digest: string): SourceObservation {
  return { source: { namespace: 'test', kind: 'node', native_id: id }, authority: 'engine', observed_at: '2026-12-01T00:00:00.000Z',
    native_version: 1, content_hash: digest, hash_semantics: 'engine_content_hash', observation_projection: 'node-token-v2',
    observation_digest: digest, label, path: `${label}.md` };
}

function evidence(hash: string, nodes: Record<string, SourceObservation>): ProjectEvidence {
  return {
    project: { id: 'p1', title: 'Project Alpha', file_path: 'Projects/Project Alpha.md', status: 'in-progress' },
    tasks: { open: [], overdue: [], blocked: [], upcoming: [], backlog: [], done_recent: [] },
    notes: [], signals: { overdue_count: 0, blocked_count: 0, churn_rate: 0 },
    meetings: { recent: [], upcoming: [] }, contacts: { people: [], companies: [] },
    existing_wiki: existingWiki,
    synthesis_hints: { suggested_reads: [], overdue_task_ids: [], recently_done_ids: [] },
    evidence_hash: hash, generated_at: '2026-12-01T00:00:00.000Z',
    provenance_observations: { nodes, truncated: false, aggregate_coverage: 'opaque' },
  };
}

const before = { task: observed('task', 'Ask Dana about the contract', 'a'), meeting: observed('meeting', 'Kickoff call', 'b') };
const after = { task: observed('task', 'Ask Dana about the contract', 'a2'), meeting: observed('meeting', 'Kickoff call', 'b') };

const changedMidBuild = (detail: string): CurateResult => ({ project: 'Project Alpha', outcome: 'error', dryRun: false, detail,
  evidenceHash: 'first', notesChangedMidBuild: true, usage, costUsd: 0.02 });
const written: CurateResult = { project: 'Project Alpha', outcome: 'written', dryRun: false, detail: 'wiki reconciled',
  evidenceHash: 'second', usage, costUsd: 0.03,
  topologyAudit: { catalog: { valid: true, missing_scope_node_ids: [] }, proposedReviewedPageIds: [], finalReviewedPageIds: [],
    proposedActions: [], finalActions: [], planningAttempts: [], adjudicationVerdicts: [], validationIssueCodes: [], warnings: [] } };

function engineReading(...reads: ProjectEvidence[]) {
  return { projectEvidence: vi.fn(async () => reads.shift() ?? (() => { throw new Error('unexpected read'); })()) };
}

beforeEach(() => {
  script.results.length = 0;
  script.inputs.length = 0;
});

it('waits, reads the project again and builds once more, naming the note that changed', async () => {
  script.results.push(changedMidBuild('preview: engine STALE_NODE: PROVENANCE_OBSERVATION_CHANGED'), written);
  const engine = engineReading(evidence('first', before), evidence('second', after));
  let waits = 0;

  const result = await curateProject(engine as never, {} as LlmClient, config, project, false, false, new Set(), [], 'run', undefined,
    { waitBeforeRebuild: async () => { waits += 1; } });

  expect(waits).toBe(1);
  expect(engine.projectEvidence).toHaveBeenCalledTimes(2);
  expect(script.inputs.map(input => input.evidenceHash)).toEqual(['first', 'second']);
  // Both builds belong to one run.
  expect(script.inputs.map(input => input.provenanceRunRef)).toEqual(['run', 'run']);
  expect(result.outcome).toBe('written');
  expect(result.evidenceHash).toBe('second');
  expect(result.detail).toBe('wiki reconciled; "Ask Dana about the contract" changed while the build ran, '
    + 'so it waited a minute and built again from the notes as they are now');
  expect(result.topologyAudit?.warnings).toEqual(['"Ask Dana about the contract" changed while the build ran; built again']);
  // The run costs both builds.
  expect(result.usage).toEqual({ input: 200, output: 20, cacheWrite: 0, cacheRead: 0 });
  expect(result.costUsd).toBeCloseTo(0.05);
});

it('builds only twice, and says so plainly, when the notes change again during the second build', async () => {
  script.results.push(changedMidBuild('provenance preflight: PROVENANCE_OBSERVATION_CHANGED'),
    changedMidBuild('preview: engine STALE_NODE: PROVENANCE_OBSERVATION_CHANGED'));
  const engine = engineReading(evidence('first', before), evidence('second', after));

  const result = await curateProject(engine as never, {} as LlmClient, config, project, false, false, new Set(), [], 'run', undefined,
    { waitBeforeRebuild: async () => {} });

  expect(script.inputs).toHaveLength(2);
  expect(result.outcome).toBe('error');
  expect(result.detail).toBe('"Ask Dana about the contract" changed while the build ran, and notes changed again while it built a '
    + 'second time a minute later, so nothing was written; build it again once they are not being edited '
    + '(preview: engine STALE_NODE: PROVENANCE_OBSERVATION_CHANGED)');
  expect(result.costUsd).toBeCloseTo(0.04);
});

it('says what the second build did when it failed for another reason', async () => {
  script.results.push(changedMidBuild('page synthesis: Page synthesis failed for First: PROVENANCE_OBSERVATION_CHANGED'),
    { project: 'Project Alpha', outcome: 'error', dryRun: false, detail: 'home synthesis: structured call failed (reason=timeout)' });
  const engine = engineReading(evidence('first', before), evidence('second', after));

  const result = await curateProject(engine as never, {} as LlmClient, config, project, false, false, new Set(), [], 'run', undefined,
    { waitBeforeRebuild: async () => {} });

  expect(result.outcome).toBe('error');
  expect(result.detail).toBe('"Ask Dana about the contract" changed while the build ran, so it waited a minute and built again, '
    + 'and that build did not write: home synthesis: structured call failed (reason=timeout)');
});

it('does not build again after any other failure', async () => {
  script.results.push({ project: 'Project Alpha', outcome: 'error', dryRun: false, detail: 'home synthesis: PROVENANCE_CAPACITY' });
  const engine = engineReading(evidence('first', before));
  let waits = 0;

  const result = await curateProject(engine as never, {} as LlmClient, config, project, false, false, new Set(), [], 'run', undefined,
    { waitBeforeRebuild: async () => { waits += 1; } });

  expect(waits).toBe(0);
  expect(script.inputs).toHaveLength(1);
  expect(result.detail).toBe('home synthesis: PROVENANCE_CAPACITY');
});

it('does not build a paid preview again', async () => {
  script.results.push({ ...changedMidBuild('preview: engine STALE_NODE: PROVENANCE_OBSERVATION_CHANGED'), dryRun: true });
  const engine = engineReading(evidence('first', before));

  const result = await curateProject(engine as never, {} as LlmClient, config, project, true, false, new Set(), [], 'run', undefined,
    { preview: true, waitBeforeRebuild: async () => { throw new Error('no wait expected'); } });

  expect(script.inputs).toHaveLength(1);
  expect(result.detail).toBe('preview: engine STALE_NODE: PROVENANCE_OBSERVATION_CHANGED');
});

it('says a note or memory changed when no note the gate read differs', async () => {
  // A memory, or a note only the home read, changed: the gate's two reads look the same.
  script.results.push(changedMidBuild('home synthesis: PROVENANCE_OBSERVATION_CHANGED'), written);
  const engine = engineReading(evidence('first', before), evidence('second', before));

  const result = await curateProject(engine as never, {} as LlmClient, config, project, false, false, new Set(), [], 'run', undefined,
    { waitBeforeRebuild: async () => {} });

  expect(result.detail).toBe('wiki reconciled; a note or memory it read changed while the build ran, '
    + 'so it waited a minute and built again from the notes as they are now');
});

it('names notes that changed, not ones that only left the evidence', () => {
  const many = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(id => [id, observed(id, `Note ${id}`, id)]));
  const moved = Object.fromEntries(['a', 'b', 'c', 'd'].map(id => [id, observed(id, `Note ${id}`, `${id}2`)]));
  expect(changedNotes(many, moved)).toEqual(['Note a', 'Note b', 'Note c', 'Note d']);
  expect(changedNotes(many, undefined)).toEqual([]);
  expect(changedNotes(undefined, moved)).toEqual([]);
});

it('names three notes and counts the rest', async () => {
  const many = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(id => [id, observed(id, `Note ${id}`, id)]));
  const moved = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(id => [id, observed(id, `Note ${id}`, `${id}2`)]));
  script.results.push(changedMidBuild('preview: engine STALE_NODE: PROVENANCE_OBSERVATION_CHANGED'), written);
  const engine = engineReading(evidence('first', many), evidence('second', moved));

  const result = await curateProject(engine as never, {} as LlmClient, config, project, false, false, new Set(), [], 'run', undefined,
    { waitBeforeRebuild: async () => {} });

  expect(result.detail).toContain('"Note a", "Note b", "Note c" and 2 more changed while the build ran');
});
