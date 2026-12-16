import { unwrapEnvelope } from '../engine/client.js';
import type { CallFn } from '../engine/types.js';

/**
 * A note as Engine holds it at one moment: what a write through Engine names, so Engine refuses
 * the write if the note has moved since.
 */
export interface EngineNote {
  id: string;
  version: number | null;
  /** SHA-256 of the file's text as Engine last read or wrote it; null when Engine has none. */
  contentHash: string | null;
  types: string[];
}

/**
 * A chip's change, written through Engine (#840), in two steps the chips drive
 * (`ObsidianTaskChips.throughEngine`):
 *
 * - `read` asks Engine for the note at a path (`get-node`, with no embedded attachments read).
 * - `write` sets the fields the user chose (a null removes one) with `update-node`, naming the
 *   version and content hash that were read. Engine checks both, the hash against the file on
 *   disk too, so a note that moved between the two steps is refused, not written over.
 *
 * Between them the chips check the note against what the chip showed. A board pane and a chat
 * pane show Engine's data, so what is changed there goes through Engine, as the pane's own
 * controls do; Engine adds what follows from the change (a task's completed day, #841) and writes
 * the note. It is the user's own action, so the calls carry no chat-model mark.
 */
export interface EngineNoteWriter {
  read(path: string): Promise<EngineNote>;
  write(note: EngineNote, fields: Readonly<Record<string, unknown>>): Promise<void>;
}

/** What the user is told when the note is not as Engine last read it. */
export const UNREAD_BY_ENGINE = 'the note has a change Engine has not read yet. Try again in a moment.';

/** Engine's reasons for refusing the values of a write, in its words: one sentence a field. Empty
 *  when the refusal names none. */
function refusedValues(details: unknown): string {
  const issues = (details as { issues?: unknown } | null | undefined)?.issues;
  if (!Array.isArray(issues)) return '';
  return issues.flatMap((issue: { message?: unknown; severity?: unknown } | null) =>
    issue?.severity !== 'warning' && typeof issue?.message === 'string' ? [issue.message] : []).join('. ');
}

export function engineNoteWriter(call: CallFn): EngineNoteWriter {
  return {
    async read(path) {
      const env = unwrapEnvelope<{ id?: unknown; version?: unknown; types?: unknown; metadata?: { content_hash?: unknown } }>(
        // Only what the write names is wanted: without `include_embeds: false` Engine would also
        // extract the note's embedded attachments, which can take long and call paid providers.
        await call({ name: 'get-node', arguments: { file_path: path, include_embeds: false } }));
      if (!env.ok || typeof env.data?.id !== 'string') {
        throw new Error(env.error?.code === 'NOT_FOUND'
          ? 'Engine has not read this note yet. Try again in a moment.'
          : env.error?.message ?? 'Engine did not answer for this note');
      }
      const hash = env.data.metadata?.content_hash;
      return {
        id: env.data.id,
        version: typeof env.data.version === 'number' ? env.data.version : null,
        contentHash: typeof hash === 'string' ? hash : null,
        types: Array.isArray(env.data.types) ? env.data.types.filter((type): type is string => typeof type === 'string') : [],
      };
    },
    async write(note, fields) {
      const env = unwrapEnvelope<unknown>(await call({ name: 'update-node', arguments: {
        node_id: note.id,
        set_fields: { ...fields },
        ...(note.version === null ? {} : { expected_version: note.version }),
        ...(note.contentHash === null ? {} : { expected_content_hash: note.contentHash }),
      } }));
      if (env.ok) return;
      if (env.error?.code === 'CONTENT_HASH_MISMATCH' || env.error?.code === 'STALE_NODE') throw new Error(UNREAD_BY_ENGINE);
      throw new Error(refusedValues(env.error?.details) || (env.error?.message ?? 'Engine refused the change'));
    },
  };
}
