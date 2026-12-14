// A tool write does not replace a save the Engine has not read (#852).
//
// A tool write renders the whole note from the database, and the watcher reads a saved file a few
// seconds after its last change. Before this, a write made in those seconds went through and the
// save was gone. Each test below saves a note as a person would, lets or does not let the watcher
// read it, and runs a real Engine write through the real tools.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SyncLogger } from '../../src/sync/sync-logger.js';
import { processFileChange } from '../../src/sync/watcher.js';
import { fullIndex } from '../../src/indexer/indexer.js';
import { sha256 } from '../../src/indexer/hash.js';

interface Answer {
  ok: boolean;
  data?: Record<string, any>;
  error?: { code: string; message: string; details?: Record<string, any> };
  warnings?: Array<Record<string, any>>;
}

const note = (lines: string, body = 'Bring the contract.\n') => `---\ntypes:\n  - task\n${lines}---\n${body}`;
const READ = note('status: open\n');
/** The same note with a line typed into it and saved, which the watcher has not read yet. */
const SAVED = note('status: open\n', 'Bring the contract.\nA line typed a moment ago.\n');

describe('a tool write does not replace a save the Engine has not read (#852)', () => {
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
    createGlobalField(db, { name: 'size', field_type: 'number' });
    createSchemaDefinition(db, { name: 'task', field_claims: [{ field: 'status' }, { field: 'size' }] });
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
  const save = (relPath: string, content: string) => writeFileSync(path(relPath), content, 'utf-8');
  /** The watcher reads the file, as it does a few seconds after a save. */
  const watcherReads = (relPath: string) => processFileChange(path(relPath), relPath, db, writeLock, vaultPath);
  /**
   * What the database holds, table by table. (Not `db.serialize()`: a refused write makes and
   * drops its undo record, which leaves the same rows in different bytes.)
   */
  function held(): Record<string, string> {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>)
      .map(row => row.name)
      .filter(name => !/_(data|idx|content|docsize|config|chunks|rowids|info)$|^embedding_vec/.test(name));
    return Object.fromEntries(tables.map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())]));
  }
  const node = (relPath: string) => db.prepare('SELECT id, version, content_hash, body FROM nodes WHERE file_path = ?').get(relPath) as
    { id: string; version: number; content_hash: string; body: string };

  /** A note the Engine has read, then a save it has not. */
  function unreadSave(relPath = 'Call the buyer.md'): string {
    save(relPath, READ);
    watcherReads(relPath);
    save(relPath, SAVED);
    return relPath;
  }
  const expectRefused = (answer: Answer, relPath: string) => {
    expect(answer.ok, JSON.stringify(answer)).toBe(false);
    expect(answer.error!.code).toBe('CONTENT_HASH_MISMATCH');
    expect(answer.error!.message).toContain(`"${relPath}" holds a change the Engine has not read yet, so nothing was written to it.`);
    expect(answer.error!.details).toMatchObject({ unread_file_change: true, file_path: relPath, current_content_hash: sha256(read(relPath)) });
  };

  describe('update-node, one note', () => {
    it.each([
      ['a field', { set_fields: { status: 'done' } }],
      ['the text', { set_body: 'Rewritten.\n' }],
      ['text added', { append_body: 'One more thing.' }],
      ['a field, as a board sends it with the version it read', { set_fields: { status: 'done' }, expected_version: 1 }],
    ])('refuses to set %s, and leaves the save as it is', async (_what, change) => {
      const file = unreadSave();
      const before = held();
      expectRefused(await call('update-node', { file_path: file, ...change }), file);
      expect(read(file)).toBe(SAVED);
      // Nothing stored, and no undo record for a write that did not happen.
      expect(held()).toEqual(before);
    });

    it('refuses the preview too, so a dry run says what the write would say', async () => {
      const file = unreadSave();
      expectRefused(await call('update-node', { file_path: file, set_fields: { status: 'done' }, dry_run: true }), file);
      expect(read(file)).toBe(SAVED);
    });

    it('goes through once the watcher has read the save, and the saved line is still there', async () => {
      const file = unreadSave();
      expectRefused(await call('update-node', { file_path: file, set_fields: { status: 'done' } }), file);
      watcherReads(file);
      const done = await call('update-node', { file_path: file, set_fields: { status: 'done' } });
      expect(done.ok, JSON.stringify(done)).toBe(true);
      expect(read(file)).toContain('status: done');
      expect(read(file)).toContain('A line typed a moment ago.');
    });

    it('writes as before to a note whose file is the one the Engine last read or wrote', async () => {
      save('Read.md', READ);
      watcherReads('Read.md');
      expect((await call('update-node', { file_path: 'Read.md', set_fields: { status: 'done' } })).ok).toBe(true);
      // And again straight after: the file is now the one the Engine wrote.
      const again = await call('update-node', { file_path: 'Read.md', set_fields: { size: 3 }, append_body: 'More.' });
      expect(again.ok, JSON.stringify(again)).toBe(true);
      expect(read('Read.md')).toContain('size: 3');
      // A note made through a tool, then changed through one.
      const made = await call('create-node', { title: 'Made here', types: ['task'], fields: { status: 'open' } });
      expect((await call('update-node', { node_id: made.data!.node_id, set_fields: { status: 'done' } })).ok).toBe(true);
    });

    // The guard rests on one thing: the hash the Engine holds for a note it has read is the
    // hash of the file as it is, not of the file as the Engine would have written it. If that
    // ever stopped holding, every note written by hand would refuse every tool write.
    it.each([
      ['keys in another order, quoted text, a flow list', '---\nstatus: "open"\nsize: 2\ntypes: [task]\n---\n\n\nBring the contract.   \n'],
      ['Windows line endings', '---\r\ntypes:\r\n  - task\r\nstatus: open\r\n---\r\nBring the contract.\r\n'],
      ['a byte-order mark', '\uFEFF---\ntypes:\n  - task\nstatus: open\n---\nBring the contract.\n'],
      ['a value the Engine refuses', '---\ntypes:\n  - task\nstatus: someday\nsize: big\n---\nBring the contract.\n'],
      ['no frontmatter at all', 'Bring the contract.\n'],
    ])('writes to a note saved by hand in a form the Engine would not write (%s), read by the watcher or at startup', async (_what, text) => {
      save('Watched.md', text);
      watcherReads('Watched.md');
      const watched = await call('update-node', { file_path: 'Watched.md', append_body: 'Added by a tool.' });
      expect(watched.ok, JSON.stringify(watched)).toBe(true);
      expect(read('Watched.md')).toContain('Added by a tool.');

      save('Indexed.md', text);
      fullIndex(vaultPath, db);
      const indexed = await call('update-node', { file_path: 'Indexed.md', append_body: 'Added by a tool.' });
      expect(indexed.ok, JSON.stringify(indexed)).toBe(true);
      expect(read('Indexed.md')).toContain('Added by a tool.');
    });

    it('a caller that names the content hash it read is held to it, as before', async () => {
      const file = unreadSave();
      const read1 = node(file);
      // The hash the Engine holds: the file no longer hashes to it.
      expectRefused(await call('update-node', { file_path: file, set_fields: { status: 'done' }, expected_version: read1.version, expected_content_hash: read1.content_hash }), file);
      // A hash that is not the Engine's either: the note moved on since the caller read it.
      const stale = await call('update-node', { file_path: file, set_fields: { status: 'done' }, expected_content_hash: 'not-the-hash' });
      expect(stale.error!.code).toBe('CONTENT_HASH_MISMATCH');
      expect(stale.error!.message).toContain('changed on disk since you read it');
      expect(stale.error!.details).not.toHaveProperty('unread_file_change');
      expect(read(file)).toBe(SAVED);
    });

    it('refuses a rename or a move as well: both write the note', async () => {
      const file = unreadSave();
      expectRefused(await call('update-node', { file_path: file, set_title: 'Ring the buyer' }), file);
      expectRefused(await call('update-node', { file_path: file, set_directory: 'Tasks' }), file);
      expect(read(file)).toBe(SAVED);
    });
  });

  describe('update-node, by a query', () => {
    it('refuses the whole request, preview and write, when one matched note holds an unread save', async () => {
      const file = unreadSave('One.md');
      save('Two.md', READ);
      watcherReads('Two.md');
      const query = { query: { types: ['task'] }, set_fields: { status: 'done' } };
      const before = held();
      expectRefused(await call('update-node', query), file);
      expectRefused(await call('update-node', { ...query, dry_run: false }), file);
      expect(read(file)).toBe(SAVED);
      expect(read('Two.md')).toBe(READ);
      expect(held()).toEqual(before);
      // Once it is read, both are written and the saved line stays.
      watcherReads(file);
      const applied = await call('update-node', { ...query, dry_run: false });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      expect(applied.data!.updated).toBe(2);
      expect(read(file)).toContain('A line typed a moment ago.');
    });

    it('leaves alone a note the query matches but would not change', async () => {
      // An unread save on a note that already holds the value: nothing is written to it, so
      // nothing is refused.
      save('Done.md', note('status: done\n'));
      watcherReads('Done.md');
      save('Done.md', note('status: done\n', 'Typed since.\n'));
      save('Open.md', READ);
      watcherReads('Open.md');
      const applied = await call('update-node', { query: { types: ['task'] }, set_fields: { status: 'done' }, dry_run: false });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      expect(read('Done.md')).toContain('Typed since.');
      expect(read('Open.md')).toContain('status: done');
    });
  });

  describe('a rename or a move, which rewrites the notes that link to the note', () => {
    const PROJECT = '---\ntypes:\n  - task\nstatus: open\n---\nThe launch.\n';
    const linking = (extra = '') => `---\ntypes:\n  - task\nstatus: open\n---\nSee [[Launch]] and [[Projects/Launch.md]].\n${extra}`;
    const TYPED = 'A line typed a moment ago.\n';

    /** A note, a note that links to it by name and by path, and a save in the linking note the Engine has not read. */
    function unreadSaveInLinkingNote(): void {
      mkdirSync(join(vaultPath, 'Projects'), { recursive: true });
      save('Projects/Launch.md', PROJECT);
      save('Plan.md', linking());
      fullIndex(vaultPath, db);
      save('Plan.md', linking(TYPED));
    }
    const untouched = () => {
      expect(read('Plan.md')).toBe(linking(TYPED));
      expect(read('Projects/Launch.md')).toBe(PROJECT);
      expect(existsSync(path('Projects/Party.md'))).toBe(false);
      expect(existsSync(path('Archive/Launch.md'))).toBe(false);
    };

    it.each([
      ['a rename', { set_title: 'Party' }, 'Projects/Party.md', '[[Party]]'],
      ['a move', { set_directory: 'Archive' }, 'Archive/Launch.md', '[[Archive/Launch.md]]'],
    ])('%s is refused, preview and write, while a linking note holds an unread save, and goes through once it is read', async (_what, change, newPath, link) => {
      unreadSaveInLinkingNote();
      const before = held();
      expectRefused(await call('update-node', { file_path: 'Projects/Launch.md', ...change, dry_run: true }), 'Plan.md');
      expectRefused(await call('update-node', { file_path: 'Projects/Launch.md', ...change }), 'Plan.md');
      untouched();
      expect(held()).toEqual(before);

      watcherReads('Plan.md');
      const done = await call('update-node', { file_path: 'Projects/Launch.md', ...change });
      expect(done.ok, JSON.stringify(done)).toBe(true);
      expect(existsSync(path(newPath))).toBe(true);
      expect(read('Plan.md')).toContain(link);
      expect(read('Plan.md')).toContain(TYPED);
    });

    it('a move by a query is refused the same way', async () => {
      unreadSaveInLinkingNote();
      const before = held();
      const move = { query: { title_eq: 'Launch' }, set_directory: 'Archive' };
      expectRefused(await call('update-node', move), 'Plan.md');
      expectRefused(await call('update-node', { ...move, dry_run: false }), 'Plan.md');
      untouched();
      expect(held()).toEqual(before);

      watcherReads('Plan.md');
      const done = await call('update-node', { ...move, dry_run: false });
      expect(done.ok, JSON.stringify(done)).toBe(true);
      expect(read('Plan.md')).toContain('[[Archive/Launch.md]]');
      expect(read('Plan.md')).toContain(TYPED);
    });

    it('a rename inside a batch is refused the same way, and a batch may still rewrite a note it has just written', async () => {
      unreadSaveInLinkingNote();
      const before = held();
      const rename = [{ op: 'update', params: { file_path: 'Projects/Launch.md', set_title: 'Party' } }];
      expectRefused(await call('batch-mutate', { operations: rename, dry_run: true }), 'Plan.md');
      expectRefused(await call('batch-mutate', { operations: rename }), 'Plan.md');
      untouched();
      expect(held()).toEqual(before);

      // Once read: the batch first changes the linking note, then renames the note it links to,
      // which rewrites the linking note again. Its file is then the batch's own, in a preview too.
      watcherReads('Plan.md');
      const operations = [{ op: 'update', params: { file_path: 'Plan.md', set_fields: { status: 'done' } } }, ...rename];
      const preview = await call('batch-mutate', { operations, dry_run: true });
      expect(preview.ok, JSON.stringify(preview)).toBe(true);
      const done = await call('batch-mutate', { operations });
      expect(done.ok, JSON.stringify(done)).toBe(true);
      expect(read('Plan.md')).toContain('status: done');
      expect(read('Plan.md')).toContain('[[Party]]');
      expect(read('Plan.md')).toContain(TYPED);
    });
  });

  describe('batch-mutate', () => {
    it('refuses the batch, preview and write, and rolls back what it had done', async () => {
      const file = unreadSave('One.md');
      save('Two.md', READ);
      watcherReads('Two.md');
      const operations = [
        { op: 'update', params: { file_path: 'Two.md', set_fields: { status: 'done' } } },
        { op: 'update', params: { file_path: file, set_fields: { status: 'done' } } },
      ];
      const before = held();
      expectRefused(await call('batch-mutate', { operations, dry_run: true }), file);
      expectRefused(await call('batch-mutate', { operations }), file);
      expect(read(file)).toBe(SAVED);
      expect(read('Two.md')).toBe(READ);
      expect(held()).toEqual(before);
    });

    it('lets one batch change a note twice, and change a note it made: the file is then the batch\'s own', async () => {
      save('Read.md', READ);
      watcherReads('Read.md');
      const operations = [
        { op: 'update', params: { file_path: 'Read.md', set_fields: { status: 'done' } } },
        { op: 'update', params: { file_path: 'Read.md', set_fields: { size: 2 } } },
        { op: 'create', params: { title: 'Made in the batch', types: ['task'], fields: { status: 'open' } } },
        { op: 'update', params: { title: 'Made in the batch', set_fields: { size: 5 } } },
      ];
      const preview = await call('batch-mutate', { operations, dry_run: true });
      expect(preview.ok, JSON.stringify(preview)).toBe(true);
      expect(preview.data!.would_apply).toHaveLength(4);
      const done = await call('batch-mutate', { operations });
      expect(done.ok, JSON.stringify(done)).toBe(true);
      expect(read('Read.md')).toContain('status: done');
      expect(read('Read.md')).toContain('size: 2');
      expect(read('Made in the batch.md')).toContain('size: 5');
    });
  });
});
