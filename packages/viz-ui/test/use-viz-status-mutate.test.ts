// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { VizClientProvider } from '../src/viz-client-context.js';
import { ROW_CHANGED_ELSEWHERE, useVizStatusMutate } from '../src/use-viz-status-mutate.js';
import type { VizRow } from '../src/viz-spec.js';
import { DEFAULT_VIEW_VOCABULARY } from '../src/view-vocabulary.js';

const rows: VizRow[] = [{ id: 'n1', title: 'Task 1', file_path: 'notes/task-1.md', types: [], fields: { status: 'open' }, version: 3 }];
const wrap = (call: any) => ({ children }: { children: React.ReactNode }) =>
  createElement(VizClientProvider, { call }, children);

describe('useVizStatusMutate', () => {
  it('optimistically sets status and commits update-node with expected_version', async () => {
    // CallFn signature: (toolCall: { name, arguments }) => Promise<CallToolResult>
    const call = vi.fn(async (toolCall: { name: string; arguments: Record<string, unknown> }) =>
      toolCall.name === 'update-node'
        ? { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { node_id: 'n1', version: 4 } }) }] }
        : { content: [{ type: 'text', text: '{"ok":true,"data":{}}' }] });
    const onRefresh = vi.fn();
    const { result } = renderHook(() => useVizStatusMutate(rows, onRefresh), { wrapper: wrap(call) });
    act(() => result.current.setStatus('n1', 'status', 'done'));
    expect(result.current.rows[0].fields.status).toBe('done'); // optimistic, synchronous
    await waitFor(() => expect(call).toHaveBeenCalledWith(expect.objectContaining({
      name: 'update-node',
      arguments: expect.objectContaining({ node_id: 'n1', set_fields: { status: 'done' }, expected_version: 3 }),
    })));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('reverts + sets error when the commit fails', async () => {
    const call = vi.fn(async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'STALE_NODE', message: 'stale' } }) }] }));
    const onRefresh = vi.fn();
    const { result } = renderHook(() => useVizStatusMutate(rows, onRefresh), { wrapper: wrap(call) });
    act(() => result.current.setStatus('n1', 'status', 'done'));
    await waitFor(() => expect(result.current.rows[0].fields.status).toBe('open')); // reverted
    expect(result.current.error).toBeTruthy();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('no-ops when rendered without a client provider', () => {
    const { result } = renderHook(() => useVizStatusMutate(rows)); // no wrapper
    act(() => result.current.setStatus('n1', 'status', 'done'));
    expect(result.current.rows[0].fields.status).toBe('open'); // unchanged, no throw
  });
});

describe('useVizStatusMutate: a note that moved on since the rows were read (#852)', () => {
  const text = (body: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] });
  const stale = { ok: false, error: { code: 'STALE_NODE', message: 'Node n1 was modified (v3 -> v4)' }, warnings: [] };
  /** An Engine holding the note at `version` with `status`: a write against another version is stale. */
  function engine(note: { version: number; status: string }) {
    const call = vi.fn(async (toolCall: { name: string; arguments: Record<string, unknown> }) => {
      if (toolCall.name === 'get-node') {
        return text({ ok: true, data: { id: 'n1', version: note.version, fields: { status: { value: note.status, type: 'text', source: 'frontmatter' } } }, warnings: [] });
      }
      if (toolCall.arguments['expected_version'] !== note.version) return text(stale);
      note.status = (toolCall.arguments['set_fields'] as { status: string }).status;
      note.version += 1;
      return text({ ok: true, data: { node_id: 'n1', version: note.version }, warnings: [] });
    });
    return call;
  }
  const names = (call: ReturnType<typeof engine>) => call.mock.calls.map(([sent]) => sent.name);

  it('a tick lands on a note edited elsewhere when its status is still what the row shows', async () => {
    // The row was read at version 3; a line typed in the editor since made it 4.
    const note = { version: 4, status: 'open' };
    const call = engine(note);
    const onRefresh = vi.fn();
    const { result } = renderHook(() => useVizStatusMutate(rows, onRefresh), { wrapper: wrap(call) });
    act(() => result.current.setStatus('n1', 'status', 'done'));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(note).toEqual({ version: 5, status: 'done' });
    expect(names(call)).toEqual(['update-node', 'get-node', 'update-node']);
    expect(call.mock.calls[1]![0].arguments).toEqual({ node_id: 'n1', include_embeds: false });
    expect(call.mock.calls[2]![0].arguments).toEqual({ node_id: 'n1', set_fields: { status: 'done' }, expected_version: 4 });
    expect(result.current.rows[0]!.fields.status).toBe('done');
    expect(result.current.error).toBeNull();
  });

  it('a tick is not written when the status itself was changed elsewhere; the list is refreshed and says so', async () => {
    const note = { version: 4, status: 'waiting' };
    const call = engine(note);
    const onRefresh = vi.fn();
    const { result } = renderHook(() => useVizStatusMutate(rows, onRefresh), { wrapper: wrap(call) });
    act(() => result.current.setStatus('n1', 'status', 'done'));
    await waitFor(() => expect(result.current.error).toBe(ROW_CHANGED_ELSEWHERE));
    expect(note).toEqual({ version: 4, status: 'waiting' });
    expect(names(call)).toEqual(['update-node', 'get-node']);
    expect(result.current.rows[0]!.fields.status).toBe('open');   // put back; the refresh brings the real one
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('gives up on a note that keeps moving, with the Engine\'s message', async () => {
    const note = { version: 4, status: 'open' };
    const inner = engine(note);
    // Something else writes the note between each read and the write that follows it.
    const call = vi.fn(async (toolCall: { name: string; arguments: Record<string, unknown> }) => {
      const answer = await inner(toolCall);
      if (toolCall.name === 'get-node') note.version += 1;
      return answer;
    });
    const onRefresh = vi.fn();
    const { result } = renderHook(() => useVizStatusMutate(rows, onRefresh), { wrapper: wrap(call) });
    act(() => result.current.setStatus('n1', 'status', 'done'));
    await waitFor(() => expect(result.current.error).toBe('Node n1 was modified (v3 -> v4)'));
    expect(call.mock.calls.map(([sent]) => sent.name)).toEqual(['update-node', 'get-node', 'update-node', 'get-node', 'update-node']);
    expect(note.status).toBe('open');
    expect(result.current.rows[0]!.fields.status).toBe('open');
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('a note the Engine can no longer read ends the tick with the stale message', async () => {
    const call = vi.fn(async (toolCall: { name: string; arguments: Record<string, unknown> }) =>
      toolCall.name === 'get-node' ? text({ ok: false, error: { code: 'NOT_FOUND', message: 'gone' }, warnings: [] }) : text(stale));
    const { result } = renderHook(() => useVizStatusMutate(rows), { wrapper: wrap(call) });
    act(() => result.current.setStatus('n1', 'status', 'done'));
    await waitFor(() => expect(result.current.error).toBe('Node n1 was modified (v3 -> v4)'));
    expect(call).toHaveBeenCalledTimes(2);
  });
});

describe('useVizStatusMutate: a task\'s completed day is Engine\'s to keep (#841)', () => {
  const vocabulary = { ...DEFAULT_VIEW_VOCABULARY, taskCompletedField: 'completedDate' };
  const wrapNamed = (call: any) => ({ children }: { children: React.ReactNode }) =>
    createElement(VizClientProvider, { call, vocabulary, timeZone: 'UTC' }, children);
  const okCall = () => vi.fn(async (_toolCall: { name: string; arguments: Record<string, unknown> }) =>
    ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { node_id: 'n1', version: 4 } }) }] }));
  const sent = (call: ReturnType<typeof okCall>) => call.mock.calls.find(([c]) => c.name === 'update-node')?.[0].arguments['set_fields'];
  const task = (fields: Record<string, unknown>): VizRow[] =>
    [{ id: 'n1', title: 'Call the buyer', file_path: 'Tasks/Call the buyer.md', types: ['task'], fields, version: 3 }];

  it('ticking a task sends the status and nothing else, in a vault that names a completed-day field', async () => {
    const call = okCall();
    const rows = task({ status: 'open' });      // one array: the hook follows its rows by identity
    const { result } = renderHook(() => useVizStatusMutate(rows), { wrapper: wrapNamed(call) });
    act(() => result.current.setStatus('n1', 'status', 'done'));
    expect(result.current.rows[0]!.fields).toEqual({ status: 'done' });
    await waitFor(() => expect(sent(call)).toEqual({ status: 'done' }));
  });

  it('unticking sends the status alone too: the day the row shows is left for the refetch to settle', async () => {
    const call = okCall();
    const onRefresh = vi.fn();
    const rows = task({ status: 'done', completedDate: '2026-12-01' });
    const { result } = renderHook(() => useVizStatusMutate(rows, onRefresh), { wrapper: wrapNamed(call) });
    act(() => result.current.setStatus('n1', 'status', 'open'));
    await waitFor(() => expect(sent(call)).toEqual({ status: 'open' }));
    // What Engine did to the day comes back with the rows it is asked for again.
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  });

  it('a failed write puts the status back', async () => {
    const call = vi.fn(async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'STALE_NODE', message: 'stale' } }) }] }));
    const rows = task({ status: 'done', completedDate: '2026-12-01' });
    const { result } = renderHook(() => useVizStatusMutate(rows), { wrapper: wrapNamed(call) });
    act(() => result.current.setStatus('n1', 'status', 'open'));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.rows[0]!.fields).toEqual({ status: 'done', completedDate: '2026-12-01' });
  });
});
