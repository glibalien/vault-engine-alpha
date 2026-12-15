// The Engine's other writers do not replace a save the Engine has not read either (#855).
//
// #852 guarded update-node, batch-mutate and a rename's linking notes. These writers also render a
// note whole from what the Engine holds: wiki-write, embed repointing (materialize-transcript,
// archive-source), undo's restore, schema propagation, a global field's rename or type change, and
// the normalizer. Each test saves a note as a person would, does not let the watcher read it, and
// runs the writer through the real tool.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SyncLogger } from '../../src/sync/sync-logger.js';
import { processFileChange } from '../../src/sync/watcher.js';
import { runNormalizerSweep } from '../../src/sync/normalizer.js';
import { preflightRepointEmbedRefs, repointEmbedRefs } from '../../src/mcp/tools/repoint-embeds.js';
import { ContentHashMismatchError } from '../../src/pipeline/execute.js';

interface Answer {
  ok: boolean;
  data?: Record<string, any>;
  error?: { code: string; message: string; details?: Record<string, any> };
  warnings?: Array<Record<string, any>>;
}

describe('the Engine\'s other writers do not replace a save it has not read (#855)', () => {
  let vaultPath: string;
  let cleanup: () => void;
  let db: Database.Database;
  let writeLock: WriteLockManager;
  let server: McpServer;

  beforeEach(() => {
    ({ vaultPath, cleanup } = createTempVault());
    db = createTestDb();
    writeLock = new WriteLockManager();
    server = new McpServer({ name: 'test', version: '0' });
    registerAllTools(server, db, { writeLock, vaultPath, syncLogger: new SyncLogger(db) });
    createGlobalField(db, { name: 'status', field_type: 'enum', enum_values: ['open', 'done'] });
    createGlobalField(db, { name: 'owner', field_type: 'string' });
    createSchemaDefinition(db, { name: 'task', field_claims: [{ field: 'status' }] });
  });

  afterEach(() => {
    db.close();
    cleanup();
  });

  async function call(name: string, args: Record<string, unknown>): Promise<Answer> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tool = (server as any)._registeredTools[name];
    const result = await (tool.callback ? tool.callback(args) : tool.handler(args)) as { content: Array<{ text: string }> };
    return JSON.parse(result.content[0]!.text) as Answer;
  }
  const path = (relPath: string) => join(vaultPath, relPath);
  const read = (relPath: string) => readFileSync(path(relPath), 'utf-8');
  /** Save a note as a person would. */
  const save = (relPath: string, content: string) => {
    mkdirSync(dirname(path(relPath)), { recursive: true });
    writeFileSync(path(relPath), content, 'utf-8');
  };
  /** The watcher reads the file, as it does a few seconds after a save. */
  const watcherReads = (relPath: string) => processFileChange(path(relPath), relPath, db, writeLock, vaultPath);
  const nodeId = (relPath: string) => (db.prepare('SELECT id FROM nodes WHERE file_path = ?').get(relPath) as { id: string }).id;
  const expectUnread = (answer: Answer, relPath: string) => {
    expect(answer.ok).toBe(false);
    expect(answer.error?.code).toBe('CONTENT_HASH_MISMATCH');
    expect(answer.error?.details).toMatchObject({ unread_file_change: true, file_path: relPath });
  };

  const task = (status: string, body = 'Bring the contract.\n') => `---\ntypes:\n  - task\nstatus: ${status}\n---\n${body}`;
  const TYPED = 'Bring the contract.\nA line typed a moment ago.\n';

  it('wiki-write refuses a page saved since the Engine read it, writes nothing, and goes through once it is read', async () => {
    save('Projects/Alpha.md', '---\ntypes:\n  - project\nstatus: open\n---\nThe plan.\n');
    watcherReads('Projects/Alpha.md');
    const first = await call('wiki-write', { project: 'Alpha', sections: [{ name: 'Now', content: 'Kickoff done.' }] });
    expect(first.ok, JSON.stringify(first.error)).toBe(true);
    const page = first.data!.file_path as string;

    const saved = `${read(page)}\nA note typed under the page a moment ago.\n`;
    save(page, saved);
    // The preview says what the write would (Codex, #864).
    expectUnread(await call('wiki-write', { project: 'Alpha', sections: [{ name: 'Now', content: 'Pilot started.' }], dry_run: true }), page);
    const refused = await call('wiki-write', { project: 'Alpha', sections: [{ name: 'Now', content: 'Pilot started.' }] });
    expectUnread(refused, page);
    expect(read(page)).toBe(saved);
    // No undo record for a write that did not happen.
    expect(db.prepare("SELECT COUNT(*) AS n FROM undo_operations WHERE description LIKE 'wiki-write%'").get()).toEqual({ n: 1 });

    watcherReads(page);
    const after = await call('wiki-write', { project: 'Alpha', sections: [{ name: 'Now', content: 'Pilot started.' }] });
    expect(after.ok, JSON.stringify(after.error)).toBe(true);
    expect(read(page)).toContain('Pilot started.');
    expect(read(page)).toContain('A note typed under the page a moment ago.');
  });

  it('embed repointing refuses a note saved since the Engine read it, in its preview and its write', () => {
    save('Call notes.md', `---\ntypes:\n  - task\nstatus: open\n---\nListen back: ![[call.m4a]]\n`);
    watcherReads('Call notes.md');
    const saved = `---\ntypes:\n  - task\nstatus: open\n---\nListen back: ![[call.m4a]]\nA line typed a moment ago.\n`;
    save('Call notes.md', saved);

    expect(() => preflightRepointEmbedRefs(db, vaultPath, ['call.m4a'], 'Call transcript')).toThrow(ContentHashMismatchError);
    expect(() => db.transaction(() => repointEmbedRefs(db, writeLock, vaultPath, ['call.m4a'], 'Call transcript', 'none'))())
      .toThrow(ContentHashMismatchError);
    expect(read('Call notes.md')).toBe(saved);

    watcherReads('Call notes.md');
    expect(preflightRepointEmbedRefs(db, vaultPath, ['call.m4a'], 'Call transcript')).toBe(1);
    db.transaction(() => repointEmbedRefs(db, writeLock, vaultPath, ['call.m4a'], 'Call transcript', 'none'))();
    expect(read('Call notes.md')).toContain('![[Call transcript]]');
    expect(read('Call notes.md')).toContain('A line typed a moment ago.');
  });

  it('undo refuses to restore over a save the Engine has not read, preview included, and undoes nothing', async () => {
    save('Call the buyer.md', task('open'));
    watcherReads('Call the buyer.md');
    const write = await call('update-node', { node_id: nodeId('Call the buyer.md'), set_fields: { status: 'done' } });
    expect(write.ok, JSON.stringify(write.error)).toBe(true);
    const operation = write.data!.operation_id as string;

    const saved = task('done', TYPED);
    save('Call the buyer.md', saved);
    expectUnread(await call('undo-operations', { operation_ids: [operation], dry_run: true }), 'Call the buyer.md');
    expectUnread(await call('undo-operations', { operation_ids: [operation], dry_run: false }), 'Call the buyer.md');
    expect(read('Call the buyer.md')).toBe(saved);
    expect(db.prepare('SELECT status FROM undo_operations WHERE operation_id = ?').get(operation)).toEqual({ status: 'active' });

    watcherReads('Call the buyer.md');
    const undone = await call('undo-operations', { operation_ids: [operation], dry_run: false, resolve_conflicts: [{ node_id: nodeId('Call the buyer.md'), action: 'revert' }] });
    expect(undone.ok, JSON.stringify(undone.error)).toBe(true);
    expect(read('Call the buyer.md')).toContain('status: open');
  });

  it('a schema change leaves a note saved since the Engine read it as it is, says so, and writes the others', async () => {
    save('A.md', task('open'));
    save('B.md', task('open'));
    watcherReads('A.md');
    watcherReads('B.md');
    const saved = task('open', TYPED);
    save('B.md', saved);

    const preview = await call('update-schema', { name: 'task', add_field_claims: [{ field: 'owner' }], dry_run: true });
    expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
    expect(preview.data!.propagation.skipped_unread).toEqual([{ node_id: nodeId('B.md'), file_path: 'B.md' }]);

    const changed = await call('update-schema', { name: 'task', add_field_claims: [{ field: 'owner' }] });
    expect(changed.ok, JSON.stringify(changed.error)).toBe(true);
    expect(changed.data!.propagation.skipped_unread).toEqual([{ node_id: nodeId('B.md'), file_path: 'B.md' }]);
    expect(changed.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'UNREAD_FILES_SKIPPED' })]));
    expect(read('B.md')).toBe(saved);
  });

  it('a claim removal still counts the values it orphans in a note it leaves, so it still needs its confirmation (Codex, #864)', async () => {
    createSchemaDefinition(db, { name: 'meeting', field_claims: [{ field: 'status' }, { field: 'owner' }] });
    save('Kickoff.md', `---\ntypes:\n  - meeting\nstatus: open\nowner: Dana\n---\nNotes.\n`);
    watcherReads('Kickoff.md');
    const saved = `---\ntypes:\n  - meeting\nstatus: open\nowner: Dana\n---\nNotes.\nA line typed a moment ago.\n`;
    save('Kickoff.md', saved);

    const preview = await call('update-schema', { name: 'meeting', remove_field_claims: ['owner'], dry_run: true });
    expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
    expect(preview.data!.propagation).toMatchObject({ fields_orphaned: 1, skipped_unread: [{ node_id: nodeId('Kickoff.md'), file_path: 'Kickoff.md' }] });
    const unconfirmed = await call('update-schema', { name: 'meeting', remove_field_claims: ['owner'] });
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.error?.code).toBe('CONFIRMATION_REQUIRED');

    const confirmed = await call('update-schema', { name: 'meeting', remove_field_claims: ['owner'], confirm_large_change: true });
    expect(confirmed.ok, JSON.stringify(confirmed.error)).toBe(true);
    expect(confirmed.data!.propagation.fields_orphaned).toBe(1);
    expect(read('Kickoff.md')).toBe(saved);
    expect(db.prepare("SELECT COUNT(*) AS n FROM edits_log WHERE node_id = ? AND event_type = 'fields-orphaned'").get(nodeId('Kickoff.md'))).toEqual({ n: 1 });
  });

  it('undo leaves out a note it skips, so a save there does not hold up the rest (Codex, #864)', async () => {
    save('A.md', task('open'));
    save('B.md', task('open'));
    watcherReads('A.md');
    watcherReads('B.md');
    const batch = await call('batch-mutate', { operations: [
      { op: 'update', params: { node_id: nodeId('A.md'), set_fields: { status: 'done' } } },
      { op: 'update', params: { node_id: nodeId('B.md'), set_fields: { status: 'done' } } },
    ] });
    expect(batch.ok, JSON.stringify(batch.error)).toBe(true);
    const operation = (db.prepare('SELECT operation_id FROM undo_operations ORDER BY timestamp DESC, rowid DESC LIMIT 1').get() as { operation_id: string }).operation_id;
    // B changes again after the operation (a conflict), then is saved without the Engine reading it.
    expect((await call('update-node', { node_id: nodeId('B.md'), set_fields: { status: 'open' } })).ok).toBe(true);
    const saved = task('open', TYPED);
    save('B.md', saved);

    // Reverting B would write over the save: refused.
    expectUnread(await call('undo-operations', { operation_ids: [operation], dry_run: false, resolve_conflicts: [{ node_id: nodeId('B.md'), action: 'revert' }] }), 'B.md');
    // Skipping B leaves it alone, so A is undone.
    const undone = await call('undo-operations', { operation_ids: [operation], dry_run: false, resolve_conflicts: [{ node_id: nodeId('B.md'), action: 'skip' }] });
    expect(undone.ok, JSON.stringify(undone.error)).toBe(true);
    expect(read('A.md')).toContain('status: open');
    expect(read('B.md')).toBe(saved);
  });

  it('a global field rename refuses when a note it would write holds a save the Engine has not read, and renames nothing', async () => {
    save('A.md', `---\ntypes:\n  - task\nstatus: open\nowner: Dana\n---\nNotes.\n`);
    watcherReads('A.md');
    const saved = `---\ntypes:\n  - task\nstatus: open\nowner: Dana\n---\nNotes.\n${'A line typed a moment ago.\n'}`;
    save('A.md', saved);

    expectUnread(await call('rename-global-field', { old_name: 'owner', new_name: 'lead' }), 'A.md');
    expect(read('A.md')).toBe(saved);
    expect(db.prepare("SELECT name FROM global_fields WHERE name IN ('owner', 'lead')").all()).toEqual([{ name: 'owner' }]);

    watcherReads('A.md');
    const renamed = await call('rename-global-field', { old_name: 'owner', new_name: 'lead' });
    expect(renamed.ok, JSON.stringify(renamed.error)).toBe(true);
    expect(read('A.md')).toContain('lead: Dana');
    expect(read('A.md')).toContain('A line typed a moment ago.');
  });

  it('a preview of undoing a field rename and an earlier write reports the conflicts the undo will (Codex, #864)', async () => {
    save('A.md', `---\ntypes:\n  - task\nstatus: open\nowner: Dana\n---\nNotes.\n`);
    watcherReads('A.md');
    const write = await call('update-node', { node_id: nodeId('A.md'), set_fields: { status: 'done' } });
    expect(write.ok, JSON.stringify(write.error)).toBe(true);
    const rename = await call('rename-global-field', { old_name: 'owner', new_name: 'lead' });
    expect(rename.ok, JSON.stringify(rename.error)).toBe(true);
    const operations = (db.prepare('SELECT operation_id FROM undo_operations ORDER BY timestamp, rowid').all() as Array<{ operation_id: string }>)
      .map(r => r.operation_id);
    expect(operations).toHaveLength(2);

    const preview = await call('undo-operations', { operation_ids: operations, dry_run: true });
    expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
    const live = await call('undo-operations', { operation_ids: operations, dry_run: false });
    expect(live.ok, JSON.stringify(live.error)).toBe(true);
    expect(preview.data!.total_conflicts).toBe(live.data!.total_conflicts);
    expect(live.data!.total_conflicts).toBe(0);
    expect(read('A.md')).toContain('status: open');
    expect(read('A.md')).toContain('owner: Dana');
  });

  it('the normalizer leaves a note saved since the Engine read it for its next sweep', () => {
    // Key order the Engine would not write, so the normalizer wants to rewrite it.
    save('A.md', `---\nstatus: open\ntypes:\n  - task\n---\nNotes.\n`);
    watcherReads('A.md');
    const saved = `---\nstatus: open\ntypes:\n  - task\n---\nNotes.\nA line typed a moment ago.\n`;
    save('A.md', saved);

    // A dry run counts what a sweep would do (Codex, #864).
    const preview = runNormalizerSweep(vaultPath, db, writeLock, undefined, { skipQuiescence: true, dryRun: true });
    expect(preview.skipped_unread).toBe(1);
    expect(preview.would_rewrite).toEqual([]);
    const sweep = runNormalizerSweep(vaultPath, db, writeLock, undefined, { skipQuiescence: true });
    expect(sweep.skipped_unread).toBe(1);
    expect(read('A.md')).toBe(saved);

    watcherReads('A.md');
    const again = runNormalizerSweep(vaultPath, db, writeLock, undefined, { skipQuiescence: true });
    expect(again.skipped_unread).toBe(0);
    expect(read('A.md')).toContain('A line typed a moment ago.');
  });
});
