import { describe, expect, it } from 'vitest';
import { engineCallOver, EngineToolError, type SendCall } from '../src/engine-client.js';

const unread = JSON.stringify({
  ok: false,
  error: { code: 'CONTENT_HASH_MISMATCH', message: 'not read yet', details: { unread_file_change: true, file_path: 'Notes/Inbox.md' } },
});
const answer = (data: unknown) => JSON.stringify({ ok: true, data, warnings: [] });

describe('engineCallOver (#856)', () => {
  it('sends an adoption batch again after a wait when a note in it holds a save Engine has not read', async () => {
    const sent: string[] = [];
    const send: SendCall = async (tool) => { sent.push(tool); return sent.length === 1 ? unread : answer({ updated: 2 }); };
    const waits: number[] = [];
    const call = engineCallOver(send, async (ms) => { waits.push(ms); });
    await expect(call('update-node', { query: { node_ids: ['a', 'b'] }, add_types: ['note'], dry_run: false })).resolves.toEqual({ updated: 2 });
    expect(sent).toEqual(['update-node', 'update-node']);
    expect(waits).toEqual([1500]);
  });

  it('throws Engine\'s refusal, with its details, when the save is still unread after the last wait', async () => {
    let sends = 0;
    const call = engineCallOver(async () => { sends += 1; return unread; }, async () => {});
    const failure = await call('update-node', {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EngineToolError);
    expect(failure).toMatchObject({ code: 'CONTENT_HASH_MISMATCH', details: { unread_file_change: true } });
    expect(sends).toBe(4);
  });

  it('throws any other failure at once', async () => {
    let sends = 0;
    const call = engineCallOver(async () => {
      sends += 1;
      return JSON.stringify({ ok: false, error: { code: 'INVALID_PARAMS', message: 'no such kind' } });
    }, async () => { throw new Error('must not wait'); });
    await expect(call('update-node', {})).rejects.toMatchObject({ code: 'INVALID_PARAMS', message: 'update-node failed: no such kind' });
    expect(sends).toBe(1);
  });
});
