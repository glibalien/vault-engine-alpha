import { describe, expect, it, vi } from 'vitest';
import { engineNoteWriter, UNREAD_BY_ENGINE, type EngineNote } from '../../src/chips/engine-write.js';

const answer = (body: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] });
const NOTE: EngineNote = { id: 'n1', version: 7, contentHash: 'h-7', types: ['task'] };

/** An Engine that answers every call with `body`. */
function engine(body: unknown) {
  const call = vi.fn(async (_tool: { name: string; arguments: Record<string, unknown> }) => answer(body));
  return { call, writer: engineNoteWriter(call as never) };
}

describe('a chip\'s change through Engine, in two steps (#840)', () => {
  it('reads the note Engine holds at a path: its id, version, content hash and kinds', async () => {
    const { call, writer } = engine({ ok: true, data: { id: 'n1', version: 7, types: ['task', 7], fields: {}, metadata: { content_hash: 'h-7' } }, warnings: [] });
    expect(await writer.read('Tasks/Call the buyer.md')).toEqual(NOTE);
    // Embedded attachments are not read: extracting them can be slow and call paid providers.
    expect(call.mock.calls).toEqual([[{ name: 'get-node', arguments: { file_path: 'Tasks/Call the buyer.md', include_embeds: false } }]]);
    // A note Engine answers for without a version or a hash is read as having none.
    const bare = engine({ ok: true, data: { id: 'n2', metadata: { content_hash: null } }, warnings: [] });
    expect(await bare.writer.read('Tasks/T.md')).toEqual({ id: 'n2', version: null, contentHash: null, types: [] });
  });

  it('says to try again for a note Engine has not read yet, and gives Engine\'s words otherwise', async () => {
    const unread = engine({ ok: false, error: { code: 'NOT_FOUND', message: 'Node not found' }, warnings: [] });
    await expect(unread.writer.read('Tasks/New.md')).rejects.toThrow('Engine has not read this note yet. Try again in a moment.');
    const down = engine({ ok: false, error: { code: 'INTERNAL', message: 'Engine is restarting' }, warnings: [] });
    await expect(down.writer.read('Tasks/T.md')).rejects.toThrow('Engine is restarting');
    await expect(engine({ ok: true, data: {}, warnings: [] }).writer.read('Tasks/T.md')).rejects.toThrow('Engine did not answer for this note');
  });

  it('writes naming what was read, so Engine refuses a note that moved since; a null removes a field', async () => {
    const { call, writer } = engine({ ok: true, data: {}, warnings: [] });
    await writer.write(NOTE, { status: 'done', due: null });
    // The content hash is what makes Engine refuse when the file holds a save it has not read.
    expect(call.mock.calls).toEqual([[{ name: 'update-node', arguments: { node_id: 'n1', set_fields: { status: 'done', due: null }, expected_version: 7, expected_content_hash: 'h-7' } }]]);
    const bare = engine({ ok: true, data: {}, warnings: [] });
    await bare.writer.write({ ...NOTE, version: null, contentHash: null }, { status: 'done' });
    expect(bare.call.mock.calls[0]![0].arguments).toEqual({ node_id: 'n1', set_fields: { status: 'done' } });
  });

  it('says to try again when Engine finds the note moved, and gives Engine\'s words for any other refusal', async () => {
    for (const code of ['CONTENT_HASH_MISMATCH', 'STALE_NODE']) {
      const moved = engine({ ok: false, error: { code, message: 'Node changed on disk since you read it' }, warnings: [] });
      await expect(moved.writer.write(NOTE, { status: 'done' })).rejects.toThrow(UNREAD_BY_ENGINE);
    }
    const refused = engine({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'status must be one of open, done' }, warnings: [] });
    await expect(refused.writer.write(NOTE, { status: 'maybe' })).rejects.toThrow('status must be one of open, done');
    await expect(engine({ ok: false, warnings: [] }).writer.write(NOTE, { status: 'x' })).rejects.toThrow('Engine refused the change');
  });

  it("says which value Engine refused, and why, when it names them", async () => {
    const details = { issues: [
      { code: 'REQUIRED_MISSING', field: 'context', message: 'Required field "context" is missing', severity: 'error' },
      { code: 'UNKNOWN_FIELD', field: 'x', message: 'a note about x', severity: 'warning' },
      { code: 'ENUM_INVALID', field: 'size', message: 'size must be small or large', severity: 'error' },
    ] };
    const refused = engine({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Validation failed with 2 error(s)', details }, warnings: [] });
    await expect(refused.writer.write(NOTE, { size: 'huge' })).rejects.toThrow('Required field "context" is missing. size must be small or large');
    const bare = engine({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Validation failed', details: { issues: [] } }, warnings: [] });
    await expect(bare.writer.write(NOTE, { size: 'huge' })).rejects.toThrow('Validation failed');
  });

  it('writes a list and a yes/no as they are', async () => {
    const { call, writer } = engine({ ok: true, data: {}, warnings: [] });
    await writer.write(NOTE, { context: ['work'], billable: false });
    expect(call.mock.calls[0]![0].arguments['set_fields']).toEqual({ context: ['work'], billable: false });
  });
});
