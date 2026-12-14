import { describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { makeClient } from '../src/client.js';
import { UNREAD_SAVE_WAITS_MS, afterUnreadSave, isUnreadSave } from '../src/unread-save.js';
import type { Envelope } from '../src/types.js';

const tr = (body: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(body) }] });
const unread = { ok: false, error: { code: 'CONTENT_HASH_MISMATCH', message: 'holds a change the Engine has not read yet', details: { unread_file_change: true, file_path: 'Tasks/Call the buyer.md' } }, warnings: [] };
const movedOn = { ok: false, error: { code: 'CONTENT_HASH_MISMATCH', message: 'changed on disk since you read it', details: { expected_content_hash: 'a', current_content_hash: 'b' } }, warnings: [] };
const stale = { ok: false, error: { code: 'STALE_NODE', message: 'Node n1 was modified (v1 -> v2)' }, warnings: [] };
const written = { ok: true, data: { node_id: 'n1', version: 3 }, warnings: [] };

/** A server that gives `answers` in turn, and a sleep that only records what it was asked. */
function server(...answers: unknown[]) {
  const waits: number[] = [];
  const call = vi.fn(async (_toolCall: { name: string; arguments: Record<string, unknown> }) => tr(answers.shift() ?? written));
  const client = makeClient(call, { sleep: async (ms) => { waits.push(ms); } });
  return { call, client, waits };
}

describe('a write waits for the Engine to read a save (#852)', () => {
  it('tells the unread-save refusal from every other one', () => {
    expect(isUnreadSave(unread as Envelope<unknown>)).toBe(true);
    expect(isUnreadSave(movedOn as Envelope<unknown>)).toBe(false);
    expect(isUnreadSave(stale as Envelope<unknown>)).toBe(false);
    expect(isUnreadSave(written as Envelope<unknown>)).toBe(false);
  });

  it('sends the same call again after a wait, and returns the answer it then gets', async () => {
    const { call, client, waits } = server(unread, unread, written);
    const args = { node_id: 'n1', set_fields: { status: 'done' }, expected_version: 2 };
    expect(await client.updateNode(args)).toEqual(written);
    expect(waits).toEqual(UNREAD_SAVE_WAITS_MS.slice(0, 2));
    expect(call.mock.calls.map(([sent]) => sent)).toEqual(Array(3).fill({ name: 'update-node', arguments: args }));
  });

  it('hands on what the Engine says once it has read the save, a stale version included', async () => {
    const { call, client, waits } = server(unread, stale);
    expect(await client.updateNode({ node_id: 'n1', set_fields: { status: 'done' }, expected_version: 2 })).toEqual(stale);
    expect(waits).toHaveLength(1);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('gives up after its waits and returns the refusal, for a file the Engine cannot read', async () => {
    const { call, client, waits } = server(unread, unread, unread, unread, written);
    expect(await client.updateNode({ node_id: 'n1', set_fields: { status: 'done' } })).toEqual(unread);
    expect(waits).toEqual(UNREAD_SAVE_WAITS_MS);
    expect(call).toHaveBeenCalledTimes(UNREAD_SAVE_WAITS_MS.length + 1);
  });

  it('does not wait on any other answer', async () => {
    for (const answer of [written, stale, movedOn]) {
      const { call, client, waits } = server(answer);
      expect(await client.updateNode({ node_id: 'n1', set_fields: { status: 'done' } })).toEqual(answer);
      expect(waits).toEqual([]);
      expect(call).toHaveBeenCalledTimes(1);
    }
  });

  it('covers every write the client makes to an existing note, previews included', async () => {
    const writes: Array<[string, (client: ReturnType<typeof makeClient>) => Promise<Envelope<unknown>>]> = [
      ['update-node', (c) => c.updateNode({ node_id: 'n1', set_body: 'Text', dry_run: true })],
      ['update-node', (c) => c.renameNode({ node_id: 'n1', new_title: 'Ring the buyer' })],
      ['update-node', (c) => c.editReferenceMember({ node_id: 'n1', reference_edit: { field: 'people', action: 'add', target: { title: 'Dana W' } } } as Parameters<ReturnType<typeof makeClient>['editReferenceMember']>[0])],
      ['update-node', (c) => c.previewReferenceMember({ node_id: 'n1', reference_edit: { field: 'people', action: 'add', target: { title: 'Dana W' } } } as Parameters<ReturnType<typeof makeClient>['previewReferenceMember']>[0])],
      ['batch-mutate', (c) => c.batchMutate({ operations: [{ op: 'update', params: { node_id: 'n1', set_fields: { status: 'done' } } }] } as Parameters<ReturnType<typeof makeClient>['batchMutate']>[0])],
    ];
    for (const [tool, send] of writes) {
      const { call, client, waits } = server(unread, written);
      expect(await send(client)).toEqual(written);
      expect(waits).toHaveLength(1);
      expect(call.mock.calls.map(([sent]) => sent.name)).toEqual([tool, tool]);
    }
  });

  it('leaves reads alone', async () => {
    const { call, client, waits } = server(unread);
    expect(await client.getNode({ node_id: 'n1' })).toEqual(unread);
    expect(waits).toEqual([]);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('waits on a real timer when given no sleep', async () => {
    vi.useFakeTimers();
    try {
      const answers: Array<Envelope<unknown>> = [unread as Envelope<unknown>, written as Envelope<unknown>];
      const done = afterUnreadSave(async () => answers.shift()!);
      await vi.advanceTimersByTimeAsync(UNREAD_SAVE_WAITS_MS[0]! - 1);
      expect(answers).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await done).toEqual(written);
    } finally {
      vi.useRealTimers();
    }
  });
});
