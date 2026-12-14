import type Database from 'better-sqlite3';
import { ContentHashMismatchError } from '../../pipeline/execute.js';
import { fail } from './errors.js';
import { buildCurrentNodeForStale } from './stale-helpers.js';

export function buildContentHashMismatchDetails(db: Database.Database, err: ContentHashMismatchError): Record<string, unknown> {
  const details: Record<string, unknown> = {
    expected_content_hash: err.expectedHash,
    current_content_hash: err.currentHash,
  };
  const currentNode = buildCurrentNodeForStale(db, err.nodeId);
  if (currentNode !== undefined) details.current_node = currentNode;
  return details;
}

/**
 * The file holds a save the Engine has not read (#852): the hash that was expected is the one the
 * Engine holds for the note, and the file on disk hashes to something else. That is not "the
 * note moved on since you read it": the database has not moved, and reading the note again gives
 * the same answer until the watcher has read the file.
 */
function unreadFileChange(db: Database.Database, err: ContentHashMismatchError): { file_path: string } | null {
  if (err.currentHash === null) return null;
  const row = db.prepare('SELECT content_hash, file_path FROM nodes WHERE id = ?').get(err.nodeId) as
    | { content_hash: string | null; file_path: string }
    | undefined;
  return row !== undefined && row.content_hash === err.expectedHash ? { file_path: row.file_path } : null;
}

export function buildContentHashMismatchEnvelope(db: Database.Database, err: ContentHashMismatchError) {
  const unread = unreadFileChange(db, err);
  if (unread !== null) {
    return fail(
      'CONTENT_HASH_MISMATCH',
      `"${unread.file_path}" holds a change the Engine has not read yet, so nothing was written to it. `
        + 'The Engine reads a saved file within a few seconds: try again then. '
        + 'If this keeps happening, the file as saved is one the Engine cannot read (broken frontmatter, for one).',
      { details: { ...buildContentHashMismatchDetails(db, err), unread_file_change: true, file_path: unread.file_path } },
    );
  }
  return fail(
    'CONTENT_HASH_MISMATCH',
    `Node ${err.nodeId} changed on disk since you read it — reload or overwrite.`,
    { details: buildContentHashMismatchDetails(db, err) },
  );
}
