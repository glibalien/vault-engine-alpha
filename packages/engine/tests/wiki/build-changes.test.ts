import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { executeDeletion } from '../../src/pipeline/delete.js';
import { loadNodeState } from '../../src/pipeline/node-state.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { ensureWikiSchema } from '../../src/wiki/bootstrap.js';
import { DEFAULT_WIKI_CONFIG } from '../../src/wiki/config.js';
import { projectEvidenceHash, projectEvidenceParts } from '../../src/wiki/evidence.js';
import {
  EVIDENCE_SNAPSHOT_KEEP_MS,
  keepEvidenceSnapshot,
  readEvidenceSnapshot,
} from '../../src/wiki/evidence-snapshots.js';
import { wikiBuildChanges } from '../../src/wiki/build-changes.js';
import { checkWikiStatuses } from '../../src/wiki/status.js';
import { registerGetNode } from '../../src/mcp/tools/get-node.js';
import { registerProjectEvidence } from '../../src/mcp/tools/project-evidence.js';

// The Curator's default `meetingReads`, which its builds read evidence with.
const CURATOR_MEETING_READS = 10;

describe('what changed since a project wiki was built (#781)', () => {
  let db: Database.Database;
  let vaultPath: string;
  let cleanup: () => void;
  let writeLock: WriteLockManager;

  beforeEach(() => {
    db = createTestDb();
    ({ vaultPath, cleanup } = createTempVault());
    writeLock = new WriteLockManager({ recentWriteTtlMs: 1 });
    for (const type of ['project', 'note', 'meeting', 'task', 'topic']) {
      db.prepare('INSERT INTO schemas (name, display_name, field_claims) VALUES (?, ?, \'[]\')').run(type, type);
    }
    ensureWikiSchema(db, DEFAULT_WIKI_CONFIG);
    for (const dir of ['Wikis', 'Notes', 'Meetings', 'Tasks']) mkdirSync(join(vaultPath, dir), { recursive: true });
  });

  afterEach(() => {
    db.close();
    cleanup();
  });

  function create(filePath: string, types: string[], fields: Record<string, unknown>, body: string): string {
    return executeMutation(db, writeLock, vaultPath, {
      source: 'tool', node_id: null, file_path: filePath,
      title: filePath.replace(/^.*\//u, '').replace(/\.md$/u, ''),
      types, fields, body,
    }).node_id;
  }

  function edit(nodeId: string, patch: { fields?: Record<string, unknown>; body?: string }): void {
    const state = loadNodeState(db, nodeId)!;
    executeMutation(db, writeLock, vaultPath, {
      source: 'tool', node_id: nodeId, file_path: state.file_path, title: state.title, types: state.types,
      fields: { ...state.currentFields, ...patch.fields }, body: patch.body ?? state.body,
      raw_field_texts: state.rawFieldTexts,
    });
  }

  /** The evidence hash a build gets from the project-evidence tool, which keeps its parts. */
  async function readAsABuild(projectId: string): Promise<string> {
    let handler!: (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    registerProjectEvidence({ tool: (...args: unknown[]) => { handler = args.at(-1) as typeof handler; } } as unknown as McpServer, db);
    const response = JSON.parse((await handler({
      project: projectId, meeting_recent_limit: CURATOR_MEETING_READS, meeting_upcoming_limit: 8, contact_limit: 25,
    })).content[0]!.text);
    expect(response.ok).toBe(true);
    return response.data.evidence_hash;
  }

  function remove(nodeId: string): void {
    const state = loadNodeState(db, nodeId)!;
    executeDeletion(db, writeLock, vaultPath, { source: 'tool', node_id: nodeId, file_path: state.file_path, unlink_file: true });
  }

  /**
   * Project Alpha with a note, a meeting and two open tasks, and a home stamped with the evidence a
   * build read through project-evidence, which keeps its parts. Its build time is a minute back, so
   * notes created by the test come after it.
   */
  async function builtWiki() {
    const projectId = create('Alpha.md', ['project'], { status: 'active' }, 'Project note.\n');
    const noteId = create('Notes/Alpha kickoff.md', ['note'], {}, 'Kickoff for [[Alpha]].\n');
    const meetingId = create('Meetings/Alpha planning.md', ['meeting'], { date: '2026-11-20' }, 'Planning for [[Alpha]].\n');
    const taskId = create('Tasks/Send the draft.md', ['task'], { status: 'open', due: '2026-12-10' }, 'For [[Alpha]].\n');
    const otherTaskId = create('Tasks/Book the room.md', ['task'], { status: 'open', due: '2026-12-11' }, 'For [[Alpha]].\n');
    const hash = await readAsABuild(projectId);
    const homeId = create('Wikis/Alpha Wiki.md', ['wiki'], {
      wiki_for: 'Alpha', wiki_evidence_hash: hash, wiki_curated_at: new Date(Date.now() - 60_000).toISOString(), wiki_status: 'current',
    }, 'Home prose.\n');
    return { projectId, noteId, meetingId, taskId, otherTaskId, homeId, hash };
  }

  it('keeps the parts behind the evidence hash project-evidence hands out', async () => {
    const { projectId, hash } = await builtWiki();
    const kept = readEvidenceSnapshot(db, hash);
    expect(kept?.projectId).toBe(projectId);
    expect(kept?.parts).toEqual(projectEvidenceParts(db, { project: projectId, meeting_recent_limit: CURATOR_MEETING_READS }).parts);
  });

  it('finds nothing changed right after a build', async () => {
    const { homeId } = await builtWiki();
    expect(wikiBuildChanges(db, homeId)).toEqual({ kept: true, matches_build: true, counts: [], changes: [], omitted: 0 });
  });

  it('names a meeting created after the build, the change that put the wiki behind', async () => {
    const { homeId } = await builtWiki();
    const syncId = create('Meetings/Alpha weekly sync.md', ['meeting'], { date: '2026-12-08' }, 'Weekly sync for [[Alpha]].\n');

    expect(checkWikiStatuses({ db, writeLock, vaultPath })).toHaveLength(1);
    expect(loadNodeState(db, homeId)!.currentFields.wiki_status).toBe('behind');
    expect(wikiBuildChanges(db, homeId)).toEqual({
      kept: true,
      matches_build: false,
      counts: [{ kind: 'meeting', change: 'new', count: 1 }],
      changes: [{ kind: 'meeting', change: 'new', id: syncId, title: 'Alpha weekly sync' }],
      omitted: 0,
    });
  });

  it('tells edits, done and re-dated tasks, a status change and a deletion apart', async () => {
    const { homeId, projectId, noteId, meetingId, taskId, otherTaskId } = await builtWiki();
    edit(projectId, { fields: { status: 'on hold' } });
    edit(noteId, { body: 'Kickoff for [[Alpha]]. The scope grew.\n' });
    edit(taskId, { fields: { status: 'done' } });
    edit(otherTaskId, { fields: { due: '2026-12-18' } });
    remove(meetingId);

    const changes = wikiBuildChanges(db, homeId);
    expect(changes).toMatchObject({ kept: true, matches_build: false, omitted: 0 });
    if (!changes?.kept) throw new Error('expected a comparison');
    expect(changes.changes).toEqual([
      { kind: 'status', change: 'status', id: projectId, title: 'Alpha', from: 'active', to: 'on hold' },
      { kind: 'meeting', change: 'deleted', id: meetingId, title: null },
      { kind: 'note', change: 'edited', id: noteId, title: 'Alpha kickoff' },
      { kind: 'task', change: 'done', id: taskId, title: 'Send the draft', to: 'done' },
      { kind: 'task', change: 'due', id: otherTaskId, title: 'Book the room', from: '2026-12-11', to: '2026-12-18' },
    ]);
    expect(changes.counts).toEqual([
      { kind: 'status', change: 'status', count: 1 },
      { kind: 'meeting', change: 'deleted', count: 1 },
      { kind: 'note', change: 'edited', count: 1 },
      { kind: 'task', change: 'done', count: 1 },
      { kind: 'task', change: 'due', count: 1 },
    ]);
  });

  it('calls an older note newly filed under the project added, and an unfiled one removed', async () => {
    const looseId = create('Notes/Loose thoughts.md', ['note'], {}, 'Thoughts on the budget.\n');
    db.prepare('UPDATE nodes SET created_at = created_at - 120000 WHERE id = ?').run(looseId);
    const { homeId, noteId } = await builtWiki();
    edit(looseId, { body: 'Thoughts on the budget for [[Alpha]].\n' });
    edit(noteId, { body: 'Kickoff notes.\n' });

    const changes = wikiBuildChanges(db, homeId);
    if (!changes?.kept) throw new Error('expected a comparison');
    expect(changes.changes).toEqual([
      { kind: 'note', change: 'added', id: looseId, title: 'Loose thoughts' },
      { kind: 'note', change: 'removed', id: noteId, title: 'Alpha kickoff' },
    ]);
  });

  it('calls a note created after the build new, though an unchanged read came in between (Codex, #794)', async () => {
    const { homeId, projectId, hash } = await builtWiki();
    const laterId = create('Notes/Later idea.md', ['note'], {}, 'An idea.\n');
    // The Curator reads evidence before deciding not to rebuild: the same evidence, read again.
    expect(await readAsABuild(projectId)).toBe(hash);
    edit(laterId, { body: 'An idea for [[Alpha]].\n' });

    expect(wikiBuildChanges(db, homeId)).toMatchObject({ changes: [{ kind: 'note', change: 'new', id: laterId, title: 'Later idea' }] });
  });

  it('says when the project matches its build again', async () => {
    const { homeId, noteId } = await builtWiki();
    edit(noteId, { body: 'Kickoff for [[Alpha]]. Draft.\n' });
    checkWikiStatuses({ db, writeLock, vaultPath });
    edit(noteId, { body: 'Kickoff for [[Alpha]].\n' });

    expect(loadNodeState(db, homeId)!.currentFields.wiki_status).toBe('behind');
    expect(wikiBuildChanges(db, homeId)).toMatchObject({ kept: true, matches_build: true, changes: [] });
  });

  it('keeps the evidence of a home stamped before the Engine kept it, once it still matches', async () => {
    const projectId = create('Beta.md', ['project'], {}, 'Project note.\n');
    const noteId = create('Notes/Beta kickoff.md', ['note'], {}, 'Kickoff for [[Beta]].\n');
    const hash = projectEvidenceHash(db, { project: projectId, meeting_recent_limit: CURATOR_MEETING_READS });
    const homeId = create('Wikis/Beta Wiki.md', ['wiki'], { wiki_for: 'Beta', wiki_evidence_hash: hash, wiki_status: 'paused' }, 'Home.\n');
    expect(wikiBuildChanges(db, homeId)).toEqual({ kept: false });

    expect(checkWikiStatuses({ db, writeLock, vaultPath })).toEqual([]);
    edit(noteId, { body: 'Kickoff for [[Beta]]. Moved to March.\n' });

    expect(wikiBuildChanges(db, homeId)).toMatchObject({
      kept: true, matches_build: false, changes: [{ kind: 'note', change: 'edited', id: noteId, title: 'Beta kickoff' }],
    });
  });

  it('reads no changes for a note that is not the home of a project wiki', async () => {
    const { noteId, projectId } = await builtWiki();
    const topicId = create('Gamma.md', ['topic'], {}, 'A topic.\n');
    const topicHomeId = create('Wikis/Gamma Wiki.md', ['wiki'], { wiki_for: 'Gamma', wiki_evidence_hash: 'abc' }, 'Topic home.\n');
    const subPageId = create('Wikis/Alpha Wiki - Timeline.md', ['wiki'], { wiki_for: 'Alpha', wiki_parent: 'Alpha Wiki' }, 'Timeline.\n');

    for (const id of [noteId, projectId, topicId, topicHomeId, subPageId]) expect(wikiBuildChanges(db, id)).toBeNull();
  });

  it('lets go of evidence no home is stamped with after a week, and keeps what a home is stamped with', async () => {
    const { projectId, hash } = await builtWiki();
    const parts = projectEvidenceParts(db, { project: projectId, meeting_recent_limit: CURATOR_MEETING_READS }).parts;
    const old = { ...parts, status: 'old' };
    const now = Date.now();
    keepEvidenceSnapshot(db, projectId, 'unstamped', old, now - EVIDENCE_SNAPSHOT_KEEP_MS - 1);
    db.prepare('UPDATE wiki_evidence_snapshots SET kept_at = ? WHERE evidence_hash = ?').run(now - EVIDENCE_SNAPSHOT_KEEP_MS - 1, hash);

    keepEvidenceSnapshot(db, projectId, 'fresh', old, now);

    const kept = (db.prepare('SELECT evidence_hash FROM wiki_evidence_snapshots ORDER BY evidence_hash').all() as Array<{ evidence_hash: string }>)
      .map(row => row.evidence_hash);
    expect(kept).toEqual(['fresh', hash].sort());
  });

  it('never compares against stored parts that are not the stamp\'s evidence', async () => {
    const { projectId, hash } = await builtWiki();
    const parts = projectEvidenceParts(db, { project: projectId, meeting_recent_limit: CURATOR_MEETING_READS }).parts;
    keepEvidenceSnapshot(db, projectId, 'not-its-hash', parts);
    expect(readEvidenceSnapshot(db, 'not-its-hash')).toBeNull();
    expect(readEvidenceSnapshot(db, hash)).not.toBeNull();
  });

  it('lists at most 100 changes and counts them all', async () => {
    const { homeId } = await builtWiki();
    for (let i = 0; i < 105; i++) create(`Notes/Alpha item ${String(i).padStart(3, '0')}.md`, ['note'], {}, `Item for [[Alpha]] ${i}.\n`);

    const changes = wikiBuildChanges(db, homeId);
    if (!changes?.kept) throw new Error('expected a comparison');
    expect(changes.counts).toEqual([{ kind: 'note', change: 'new', count: 105 }]);
    expect(changes.changes).toHaveLength(100);
    expect(changes.omitted).toBe(5);
  });

  it('names an edit to a meeting that is also a task, which is not among the notes (Codex, #797)', async () => {
    const { homeId } = await builtWiki();
    const standupId = create('Meetings/Alpha standup.md', ['meeting', 'task'], { date: '2026-11-25', status: 'open' }, 'Standup for [[Alpha]].\n');
    const hash = await readAsABuild((db.prepare("SELECT id FROM nodes WHERE title = 'Alpha'").get() as { id: string }).id);
    edit(homeId, { fields: { wiki_evidence_hash: hash, wiki_curated_at: new Date(Date.now() - 60_000).toISOString() } });

    edit(standupId, { body: 'Standup for [[Alpha]]. The launch moved.\n' });

    const changes = wikiBuildChanges(db, homeId);
    expect(changes).toMatchObject({ kept: true, matches_build: false });
    if (!changes?.kept) throw new Error('expected a comparison');
    expect(changes.changes).toEqual([{ kind: 'meeting', change: 'edited', id: standupId, title: 'Alpha standup' }]);
  });

  describe('when only the calendar moves', () => {
    afterEach(() => { vi.useRealTimers(); });

    /** Alpha with `past` meetings in early November and one on Dec 7, built on Dec 6. */
    async function builtWithMeetings(past: number) {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-06T17:00:00Z'));
      const projectId = create('Alpha.md', ['project'], {}, 'Project note.\n');
      const meetings: string[] = [];
      for (let day = 1; day <= past; day++) {
        const date = `2026-11-${String(day).padStart(2, '0')}`;
        meetings.push(create(`Meetings/Alpha sync ${date}.md`, ['meeting'], { date }, 'Sync for [[Alpha]].\n'));
      }
      create('Meetings/Alpha review.md', ['meeting'], { date: '2026-12-07' }, 'Review for [[Alpha]].\n');
      const hash = await readAsABuild(projectId);
      const homeId = create('Wikis/Alpha Wiki.md', ['wiki'], { wiki_for: 'Alpha', wiki_evidence_hash: hash, wiki_status: 'current' }, 'Home.\n');
      vi.setSystemTime(new Date('2026-12-08T17:00:00Z'));
      return { homeId, meetings };
    }

    it.each([CURATOR_MEETING_READS, 3])('leaves the wiki current when only a meeting\'s date passes, with %i past meetings (#795)', async (past) => {
      const { homeId } = await builtWithMeetings(past);

      expect(checkWikiStatuses({ db, writeLock, vaultPath })).toEqual([]);
      expect(loadNodeState(db, homeId)!.currentFields.wiki_status).toBe('current');
      expect(wikiBuildChanges(db, homeId)).toMatchObject({ kept: true, matches_build: true, changes: [] });
    });

    it('still puts the wiki behind when a meeting is moved to another day, and names it', async () => {
      const { homeId, meetings } = await builtWithMeetings(CURATOR_MEETING_READS);
      edit(meetings[0]!, { fields: { date: '2026-11-15' } });

      checkWikiStatuses({ db, writeLock, vaultPath });

      expect(loadNodeState(db, homeId)!.currentFields.wiki_status).toBe('behind');
      expect(wikiBuildChanges(db, homeId)).toMatchObject({
        changes: [{ kind: 'meeting', change: 'edited', id: meetings[0], title: 'Alpha sync 2026-11-01' }],
      });
    });
  });

  it('gives an AI caller the same answer through get-node include_wiki_changes', async () => {
    const { homeId, noteId } = await builtWiki();
    const syncId = create('Meetings/Alpha weekly sync.md', ['meeting'], { date: '2026-12-08' }, 'Weekly sync for [[Alpha]].\n');
    let handler!: (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    registerGetNode({ tool: (...args: unknown[]) => { handler = args[3] as typeof handler; } } as unknown as McpServer, db);

    const read = async (params: Record<string, unknown>) => JSON.parse((await handler(params)).content[0]!.text);
    const home = await read({ node_id: homeId, include_wiki_changes: true, include_embeds: false });
    expect(home.ok).toBe(true);
    expect(home.data.wiki_changes).toMatchObject({
      kept: true, changes: [{ kind: 'meeting', change: 'new', id: syncId, title: 'Alpha weekly sync' }],
    });

    const note = await read({ node_id: noteId, include_wiki_changes: true, include_embeds: false });
    expect(note.data.wiki_changes).toBeNull();
    const plain = await read({ node_id: homeId, include_embeds: false });
    expect(plain.data).not.toHaveProperty('wiki_changes');
  });
});
