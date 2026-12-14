// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { VizClientProvider } from '../src/viz-client-context.js';
import { useVizData } from '../src/use-viz-data.js';
import type { VizSpec } from '../src/viz-spec.js';

/** A saved "today" view: its filter holds days that follow today (#814). */
const TODAY_VIEW: VizSpec = {
  kind: 'list', title: 'Today', display_fields: ['due'],
  query: { types: ['task'], fields: { scheduled: { lt: '$today+1d' }, due: { gte: '$today-1d' } } },
};

const okResult = { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { nodes: [], total: 0 } }) }] };

describe('useVizData: a view about today (#814, #843)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const setup = (timeZone: string | null) => {
    const call = vi.fn(async (_tool: { name: string; arguments: Record<string, unknown> }) => okResult);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(VizClientProvider, { call: call as never, timeZone }, children);
    const hook = renderHook(() => useVizData(TODAY_VIEW), { wrapper });
    const sent = () => call.mock.calls.map(([tool]) => tool.arguments['fields']);
    return { call, hook, sent };
  };
  const SAVED = { scheduled: { lt: '$today+1d' }, due: { gte: '$today-1d' } };

  it('sends Engine the days as the view holds them: Engine works out the dates, not the viewer', async () => {
    // 23:30 UTC on the 13th is already the 14th in Paris and still the 13th in New York. Whatever
    // zone the viewer is in, what is sent is the same, and holds no date of the viewer's.
    vi.setSystemTime(new Date('2026-12-13T23:30:00Z'));
    const paris = setup('Europe/Paris');
    await act(async () => { await Promise.resolve(); });
    const newYork = setup('America/New_York');
    await act(async () => { await Promise.resolve(); });
    expect(paris.sent()).toEqual([SAVED]);
    expect(newYork.sent()).toEqual([SAVED]);
    expect(JSON.stringify([...paris.call.mock.calls, ...newYork.call.mock.calls])).not.toMatch(/2026-12-1\d/);
  });

  it('left open past midnight, asks Engine again at its next poll, which answers for the new day', async () => {
    vi.setSystemTime(new Date('2026-12-13T23:59:40Z'));
    const { call, sent } = setup('UTC');
    await act(async () => { await Promise.resolve(); });
    expect(call).toHaveBeenCalledTimes(1);
    // The 30-second poll lands after midnight.
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(call).toHaveBeenCalledTimes(2);
    expect(sent().at(-1)).toEqual(SAVED);
  });
});
