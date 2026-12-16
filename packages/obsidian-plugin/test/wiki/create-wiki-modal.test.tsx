import { act, fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { EngineConnection } from '../../src/engine/transport.js';
import { CreateWikiModal } from '../../src/wiki/create-wiki-modal.js';

const reply = (body: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(body) }] });
const status = { project: 'Project', in_progress: null, paused: false, queue: { running: false, depth: 0 },
  models: { planning: 'p', page: 'g', home: 'h' }, latest_run: null, last_written: null,
  daily_budget: { cap_usd: 3, spent_usd: 1, remaining_usd: 2 } };

it('runs the free check over the Curator, and closes its connection when closed', async () => {
  const conn = { listTools: vi.fn(async () => []), close: vi.fn(async () => {}), call: vi.fn(async (req: { name: string }) =>
    reply(req.name === 'curator-status' ? status
      : { ok: true, project: 'Project', project_id: 'n1', dry_run: true, created: true, home_created: true, first_build: null, detail: 'dry run' })) };
  const modal = new CreateWikiModal({} as never, { project: 'Project', projectRef: 'Clients/Project.md', endpoint: 'https://curator/mcp', token: 'token',
    onRegistered: vi.fn(), onOpenWiki: vi.fn(), connect: vi.fn(async () => conn as unknown as EngineConnection) });
  document.body.append(modal.contentEl);
  await act(async () => { modal.open(); });
  await screen.findByRole('button', { name: 'Create project wiki (paid)' });
  expect(conn.call.mock.calls.map(([req]) => req)).toEqual([
    { name: 'curator-status', arguments: { project: 'Project' } },
    { name: 'create-project-wiki', arguments: { project: 'Clients/Project.md', dry_run: true } },
  ]);
  await act(async () => { screen.getByRole('button', { name: 'Close' }).click(); });
  expect(conn.close).toHaveBeenCalled();
  expect(modal.contentEl.textContent).toBe('');
  modal.contentEl.remove();
});

it('asks for everything in the one start, so closing it right after confirming loses nothing (#874)', async () => {
  const busy = { ...status, paused: true, kind: null, queue: { running: true, depth: 2, current: 'memory-sweep' } };
  const conn = { listTools: vi.fn(async () => []), close: vi.fn(async () => {}), call: vi.fn(async (req: { name: string; arguments: Record<string, unknown> }) => {
    if (req.name === 'curator-status') return reply(busy);
    return reply(req.arguments.dry_run
      ? { ok: true, project: 'Project', project_id: 'n1', dry_run: true, created: true, home_created: true, first_build: null, detail: 'dry run' }
      : { ok: true, project: 'Project', project_id: 'n1', dry_run: false, created: false, home_created: false, first_build: 'queued',
        waiting_for: 'memory-sweep', detail: 'queued' });
  }) };
  const connect = vi.fn(async () => conn as unknown as EngineConnection), onRegistered = vi.fn();
  const modal = new CreateWikiModal({} as never, { project: 'Project', projectRef: 'Clients/Project.md', endpoint: 'https://curator/mcp', token: 'token',
    onRegistered, onOpenWiki: vi.fn(), connect });
  document.body.append(modal.contentEl);
  await act(async () => { modal.open(); });
  const create = await screen.findByRole('button', { name: 'Create project wiki (paid)' });
  expect(modal.contentEl.textContent).toContain('This wiki is paused. Creating it also runs its first build, once');
  fireEvent.click(create);
  await screen.findByText(/^Queued in Curator\. You can close this/);
  await screen.findByText('It starts when the memory sweep finishes.');
  expect(conn.call.mock.calls.map(([req]) => req).filter(req => req.name !== 'curator-status')).toEqual([
    { name: 'create-project-wiki', arguments: { project: 'Clients/Project.md', dry_run: true } },
    { name: 'create-project-wiki', arguments: { project: 'Clients/Project.md', build_if_paused: true } },
  ]);
  expect(onRegistered).not.toHaveBeenCalled(); // not a wiki yet, so the command still opens this dialog on it
  expect(connect).toHaveBeenCalledTimes(1);
  await act(async () => { modal.close(); });
  expect(conn.close).toHaveBeenCalled();
  modal.contentEl.remove();
});
