// @vitest-environment jsdom
/**
 * A list ordered by a field (#846): the Sort menu offers the view's properties, a pick is saved as
 * the view's column sort, and a priority sorts by what it means (urgent above low). Drives the real
 * VizCard (useVizQuery, toolbar, list) with useVizData stubbed to fixed rows, as the table sort test does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { VizRow, VizSpec } from '../src/viz-spec.js';

const data = vi.hoisted(() => ({ rows: [] as VizRow[], total: 0 }));
vi.mock('../src/use-viz-data.js', () => ({
  useVizData: vi.fn(() => ({ rows: data.rows, total: data.total, ranked: false, loading: false, error: null, refresh: vi.fn() })),
}));
vi.mock('../src/use-viz-refs.js', () => ({ useVizRefFields: vi.fn(() => new Set<string>()) }));

import { VizCard } from '../src/VizCard.js';
import { VizClientProvider } from '../src/viz-client-context.js';
import { _resetCachesForTest } from '../src/use-viz-schema.js';

const SCHEMA = { name: 'task', display_name: 'Task', fields: [] };
const client = {
  queryNodes: vi.fn(), describeSchema: vi.fn(async () => ({ ok: true, data: SCHEMA, warnings: [] })),
  describeGlobalField: vi.fn(), listFieldValues: vi.fn(), updateNode: vi.fn(), renameNode: vi.fn(),
  getNode: vi.fn(), createNode: vi.fn(), deleteNode: vi.fn(), batchMutate: vi.fn(),
  listTypes: vi.fn(async () => ({ ok: true, data: [], warnings: [] })),
};

const row = (id: string, title: string, priority: string, due: string): VizRow =>
  ({ id, title, file_path: `${id}.md`, types: ['task'], fields: { status: 'open', priority, due }, version: 1 });
// The order query-nodes returned: newest first.
const ROWS = [
  row('n1', 'File the claim', 'low', '2026-12-10'),
  row('n2', 'Call the buyer', 'urgent', '2026-12-12'),
  row('n3', 'Book the room', '', '2026-12-01'),
  row('n4', 'Send the deck', 'high', '2026-12-05'),
  row('n5', 'Draft the memo', 'normal', '2026-12-09'),
];

const TODAY: VizSpec = {
  kind: 'list', title: 'Today',
  query: { types: ['task'], sort_by: 'file_mtime', sort_order: 'desc', limit: 50 },
  display_fields: ['priority', 'due'],
};

function Host({ initial, onSave }: { initial: VizSpec; onSave: (s: VizSpec) => void }) {
  const [spec, setSpec] = useState(initial);
  return <VizCard spec={spec} onSpecChange={(next) => { onSave(next); setSpec(next); }} />;
}
function renderHost(initial: VizSpec) {
  const saves: VizSpec[] = [];
  render(<VizClientProvider client={client as never}><Host initial={initial} onSave={(s) => saves.push(s)} /></VizClientProvider>);
  return { last: () => saves[saves.length - 1]! };
}
const titles = () => [...document.querySelectorAll('.vtask .ttext')].map((el) => el.textContent);
const openSort = () => fireEvent.click(screen.getByRole('button', { name: /^Sort: / }));
const pick = (name: string | RegExp) => { openSort(); fireEvent.click(screen.getByRole('menuitemradio', { name })); };

beforeEach(() => { data.rows = ROWS; data.total = ROWS.length; _resetCachesForTest(); });
afterEach(() => cleanup());

describe('a list ordered by a field (#846)', () => {
  it('keeps the query order until a property is picked from the Sort menu', () => {
    renderHost(TODAY);
    expect(titles()).toEqual(['File the claim', 'Call the buyer', 'Book the room', 'Send the deck', 'Draft the memo']);
    openSort();
    expect(screen.getByText('By a property')).toBeTruthy();
    expect(screen.getByRole('menuitemradio', { name: 'priority' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('menuitemradio', { name: 'due' })).toBeTruthy();
  });

  it('a pick sorts by what a priority means, the second pick reverses it, and both are saved', () => {
    const { last } = renderHost(TODAY);
    pick('priority');
    expect(last().column_sort).toEqual({ field: 'priority', order: 'asc' });
    // Low first, a task with no priority last either way.
    expect(titles()).toEqual(['File the claim', 'Draft the memo', 'Send the deck', 'Call the buyer', 'Book the room']);
    pick(/^priority ↑$/);
    expect(last().column_sort).toEqual({ field: 'priority', order: 'desc' });
    expect(titles()).toEqual(['Call the buyer', 'Send the deck', 'Draft the memo', 'File the claim', 'Book the room']);
    expect(screen.getByRole('button', { name: /^Sort: / }).textContent?.trim()).toBe('priority ↓');
  });

  it('a saved order shows when the view opens, and an Engine order clears it', () => {
    const { last } = renderHost({ ...TODAY, column_sort: { field: 'due', order: 'asc' } });
    expect(titles()).toEqual(['Book the room', 'Send the deck', 'Draft the memo', 'File the claim', 'Call the buyer']);
    pick('Title A–Z');
    expect(last().column_sort).toBeUndefined();
    expect(last().query).toMatchObject({ sort_by: 'title', sort_order: 'asc' });
  });

  it('keeps the order within each section', () => {
    data.rows = [...ROWS.slice(0, 2).map((r) => ({ ...r, fields: { ...r.fields, project: 'Pilot' } })), ...ROWS.slice(2).map((r) => ({ ...r, fields: { ...r.fields, project: 'Launch' } }))];
    renderHost({ ...TODAY, group_by: 'project', column_sort: { field: 'priority', order: 'desc' } });
    expect(titles()).toEqual(['Send the deck', 'Draft the memo', 'Book the room', 'Call the buyer', 'File the claim']);
  });
});
