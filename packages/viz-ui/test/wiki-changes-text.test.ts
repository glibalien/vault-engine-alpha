import { describe, expect, it } from 'vitest';
import type { WikiBuildChanges, WikiEvidenceChange } from '@vault/query-core';
import { wikiChangesText, wikiState, type WikiChanges, type WikiLive } from '../src/WikiSection.js';
import type { PageWiki } from '../src/use-provenance-inspector.js';

/** A comparison from these changes, counted as the Engine counts them. */
function compared(changes: WikiEvidenceChange[], omitted = 0): WikiBuildChanges {
  const counts: Array<{ kind: WikiEvidenceChange['kind']; change: WikiEvidenceChange['change']; count: number }> = [];
  for (const c of changes) {
    const last = counts.at(-1);
    if (last && last.kind === c.kind && last.change === c.change) last.count++;
    else counts.push({ kind: c.kind, change: c.change, count: 1 });
  }
  return { kept: true, matches_build: false, counts, changes, omitted };
}
const item = (kind: WikiEvidenceChange['kind'], change: WikiEvidenceChange['change'], title: string | null, extra: Partial<WikiEvidenceChange> = {}): WikiEvidenceChange =>
  ({ kind, change, id: `${kind}-${title ?? 'gone'}`, title, ...extra });

describe('what changed since a wiki\'s build, in words (#781)', () => {
  it('names a few items of one kind', () => {
    expect(wikiChangesText(compared([item('meeting', 'new', 'Weekly sync')]))).toEqual({ what: '1 new meeting', titles: ['Weekly sync'] });
    expect(wikiChangesText(compared([item('note', 'edited', 'Budget'), item('note', 'edited', 'Scope')])))
      .toEqual({ what: '2 notes edited', titles: ['Budget', 'Scope'] });
  });

  it('counts by kind only past three items or across kinds', () => {
    const four = ['A', 'B', 'C', 'D'].map(t => item('note', 'edited', t));
    expect(wikiChangesText(compared(four))).toEqual({ what: '4 notes edited', titles: [] });
    expect(wikiChangesText(compared([item('note', 'edited', 'A'), item('note', 'edited', 'B'), item('task', 'done', 'C')])))
      .toEqual({ what: '2 notes edited and 1 task done', titles: [] });
  });

  it('names a deleted note by count only', () => {
    expect(wikiChangesText(compared([item('meeting', 'deleted', null)]))).toEqual({ what: '1 meeting deleted', titles: [] });
  });

  it('says how the project\'s status moved, and gathers the rest past three kinds', () => {
    const text = wikiChangesText(compared([
      item('status', 'status', 'Alpha', { from: 'active', to: 'on hold' }),
      item('meeting', 'new', 'Weekly sync'), item('meeting', 'new', 'Review'),
      item('note', 'edited', 'Budget'), item('note', 'edited', 'Scope'), item('note', 'edited', 'Plan'),
      item('task', 'done', 'Send the draft'),
    ]));
    expect(text).toEqual({ what: 'The project\'s status changed from “active” to “on hold”, 2 new meetings and 4 other changes', titles: [] });
  });

  it('leaves out contacts whose meeting count moved when anything else changed', () => {
    expect(wikiChangesText(compared([item('meeting', 'new', 'Weekly sync'), item('contact', 'edited', 'Dana Whitfield', { from: '2', to: '3' })])))
      .toEqual({ what: '1 new meeting', titles: ['Weekly sync'] });
    expect(wikiChangesText(compared([item('contact', 'edited', 'Dana Whitfield', { from: '2', to: '3' })])))
      .toEqual({ what: '1 contact in more or fewer meetings', titles: ['Dana Whitfield'] });
  });

  it('says a meeting is no longer filed under the project', () => {
    expect(wikiChangesText(compared([item('meeting', 'removed', 'Kickoff')])))
      .toEqual({ what: '1 meeting no longer filed under the project', titles: ['Kickoff'] });
  });

  it('has nothing to name when the build\'s evidence wasn\'t kept', () => {
    expect(wikiChangesText({ kept: false })).toBeNull();
  });
});

describe('the wiki row when it is behind (#781)', () => {
  const wiki = (homeStatus: PageWiki['homeStatus']): PageWiki =>
    ({ name: 'Project Alpha', kind: 'project', rootId: 'alpha', homeId: 'home', homeStatus, role: 'home' });
  const live: WikiLive = { status: null, loading: false, error: null, busy: false, notice: null, setPaused: async () => {} };
  const read = (changes: WikiBuildChanges | null): WikiChanges => ({ changes, loading: false, error: null });

  it('doesn\'t take a request turned down on its turn (#874) for a failed build of this wiki', () => {
    const run = (error: string) => ({ ...live, status: { project: 'Project Alpha', in_progress: null, paused: false, last_written: null,
      latest_run: { id: 9, ts: '2026-12-16T10:00:00.000Z', outcome: 'error', error, cost_usd: null } } } as unknown as WikiLive);
    expect(wikiState(wiki('current'), run('NOT_APPLIED: "Project Alpha" already has a wiki')).label).toBe('Up to date');
    expect(wikiState(wiki('current'), run('on-demand build failed')).label).toBe('Last build failed');
  });

  it('names the change, and still says scheduled builds are off for a paused wiki', () => {
    const changes = read(compared([item('meeting', 'new', 'Weekly sync')]));
    expect(wikiState(wiki('behind'), live, changes).detail).toBe('1 new meeting since its last build: Weekly sync.');
    expect(wikiState(wiki('paused-behind'), live, changes).detail)
      .toBe('1 new meeting since its last build: Weekly sync. Scheduled builds are off.');
  });

  it('says when the notes match the build again', () => {
    expect(wikiState(wiki('behind'), live, read({ kept: true, matches_build: true, counts: [], changes: [], omitted: 0 })).detail)
      .toBe('Its notes changed since its last build, and now match it again.');
  });

  it('says only that notes changed when the Engine can\'t say what', () => {
    for (const changes of [read({ kept: false }), read(null), { changes: null, loading: false, error: 'failed' }, null]) {
      expect(wikiState(wiki('behind'), live, changes).detail).toBe('Notes have changed since its last build.');
    }
  });
});
