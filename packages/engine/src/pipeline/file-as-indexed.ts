import type Database from 'better-sqlite3';
import { sha256 } from '../indexer/hash.js';
import { ContentHashMismatchError } from './execute.js';
import { readFileIfExists } from './file-writer.js';
import { safeVaultPath } from './safe-path.js';

/**
 * A tool write must not replace a save the Engine has not read (#852).
 *
 * A tool write renders the whole note from the database. The watcher reads a saved file a few
 * seconds after its last change, so for those seconds the file holds something the database does
 * not: an edit typed in the editor and saved. A write made then used to go through and the edit
 * was gone, with nothing said. Owner's choice (2026-12-13): `update-node` and a `batch-mutate`
 * update refuse such a note, whoever calls, and the caller tries again once the file is read.
 *
 * "As indexed" is the test: the file on disk hashes to `nodes.content_hash`, which is the hash of
 * the file as the Engine last read it or last wrote it. A caller that gives its own
 * `expected_content_hash` is already held to that hash; these helpers give every other call the
 * same guard, with the hash the Engine itself holds.
 */

/** The hash of a note's file as the Engine last read or wrote it; undefined when it holds none. */
export function indexedContentHash(db: Database.Database, nodeId: string): string | undefined {
  const row = db.prepare('SELECT content_hash FROM nodes WHERE id = ?').get(nodeId) as { content_hash: string | null } | undefined;
  return row?.content_hash ?? undefined;
}

/**
 * Refuse (ContentHashMismatchError) when a note's file does not hash to `expected`, the hash the
 * Engine held for it. A missing file is not this check's: the presence check refuses that.
 */
export function assertFileHashIs(vaultPath: string, nodeId: string, filePath: string, expected: string | undefined): void {
  if (expected === undefined) return;
  const content = readFileIfExists(safeVaultPath(vaultPath, filePath));
  if (content === null) return;
  const onDisk = sha256(content);
  if (onDisk !== expected) throw new ContentHashMismatchError(nodeId, expected, onDisk);
}

/** Refuse when a note's file is not the one the Engine last read or wrote. */
export function assertFileAsIndexed(db: Database.Database, vaultPath: string, nodeId: string, filePath: string): void {
  assertFileHashIs(vaultPath, nodeId, filePath, indexedContentHash(db, nodeId));
}

/** Whether a note's file is the one the Engine last read or wrote (a missing file counts as yes). */
export function fileIsAsIndexed(db: Database.Database, vaultPath: string, nodeId: string, filePath: string): boolean {
  try {
    assertFileAsIndexed(db, vaultPath, nodeId, filePath);
    return true;
  } catch (err) {
    if (err instanceof ContentHashMismatchError) return false;
    throw err;
  }
}
