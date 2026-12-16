import { useEffect, useRef } from 'react';
import type { WikiRebuildStatus } from '@vault/query-core';
import { pausedFirstBuild, useWikiCreate, type WikiCreateEnd, type WikiCreateProps } from './use-wiki-create.js';
import { BuildSent } from './BuildSent.js';
import { Icon } from './icon.js';
import { budgetLine, BUILD_TIME, laneBusyWith, notApplied, notStartedYet, plainWikiDetail, startsAfter, usd, waitingInLane, whileItRuns } from './wiki-build-text.js';

const budgetSpent = (status: WikiRebuildStatus): boolean =>
  status.daily_budget.remaining_usd !== null && status.daily_budget.remaining_usd <= 0;

/** Scheduled sweeps build wikis only while Curator's wikiReconciliationMode is live (its default is
 *  off), so the panel promises no sweep build: it points to building on request (#544). */
const FROM_HOME = 'open its home page and, in the wiki panel, choose Rebuild… on the Wiki row';

const CREATE = 'Create project wiki (paid)';
const MOVE = 'Move the wiki to this name';

function outcome(ended: WikiCreateEnd | null, project: string): string {
  if (!ended) return '';
  if (ended.kind === 'moved')
    return `The wiki now goes by "${project}" instead of "${ended.from}".`;
  if (ended.kind === 'registered')
    return 'The wiki is registered again. Its pages were built before, so it needed no first build.';
  if (ended.kind === 'not_started') {
    // Only from a Curator older than #874: the create asks for this build too.
    if (pausedFirstBuild(ended.outcome, ended.detail))
      return `The wiki is registered, but a pause set on it earlier still holds, so its first build didn't run. To build it, ${FROM_HOME}; the wiki stays paused.`;
    const reason = ended.detail ? plainWikiDetail(project, ended.detail) : ended.outcome;
    return `The wiki is registered, but its first build didn't run: ${reason.replace(/\.$/, '')}.`;
  }
  const { run } = ended;
  if (!run) return 'It finished with no build on record. Curator status may say more.';
  const spent = run.cost_usd ? ` It spent an estimated ${usd(run.cost_usd)} first.` : '';
  switch (run.outcome) {
    case 'written': return run.cost_usd === null ? 'The wiki was built.' : `The wiki was built, for an estimated ${usd(run.cost_usd)}.`;
    case 'skipped_budget':
      return `Today's Curator budget is spent, so the first build didn't run. The wiki is registered with an empty home. To build it once there's budget, ${FROM_HOME}.`;
    case 'error': {
      const reason = notApplied(run.error);
      if (reason) return `The wiki wasn't created: ${reason}`;
      return `${run.error ? `The first build failed: ${plainWikiDetail(project, run.error)}` : 'The first build failed.'}${spent} The wiki stays registered.`;
    }
    default: return `The wiki is registered, but its first build finished without writing it (${run.outcome}).${spent}`;
  }
}

function progress(status: WikiRebuildStatus | null, project: string): string {
  if (waitingInLane(status, project) || laneBusyWith(status, project)) return startsAfter(status, project);
  if (status?.in_progress) return `Building the wiki. ${BUILD_TIME.wiki}`;
  return BUILD_TIME.wiki;
}

/** The create panel: a free check, then one paid confirm. A wiki a pause from before the create holds
 *  gets its first build on the same confirm, and stays paused. */
export function WikiCreate(props: WikiCreateProps) {
  const state = useWikiCreate(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { phase, status, homeMissing, renamedFrom, ended, blocked, error } = state;
  const busy = phase === 'ready' || phase === 'starting' ? laneBusyWith(status, props.project) : null;
  const built = phase === 'finished' && ended?.kind === 'run' && ended.run?.outcome === 'written';
  return <section className="vp-home-refresh" aria-label="Create project wiki">
    <h3 ref={heading} tabIndex={-1}>Create a wiki for this project</h3>
    <p><strong>{props.project}</strong></p>
    <p>Curator builds a wiki from the notes linked to this project. Your notes aren't changed.</p>
    {phase === 'checking' && <p role="status">Checking…</p>}
    {error && <p role="alert">{error}</p>}
    {phase === 'blocked' && blocked && <p role="alert">{blocked}</p>}
    {phase === 'exists' && <div role="status">
      <p>This project already has a wiki. To rebuild it now, {FROM_HOME}.</p>
      {props.onOpenWiki && <div className="vp-actions"><button onClick={props.onOpenWiki}>Open the wiki</button></div>}
    </div>}
    {phase === 'ready' && status && renamedFrom !== null && <div>
      <p>This project was renamed, and its wiki is still registered under its old name, "{renamedFrom}".
        Moving it to this name is free and keeps its pause setting and corrections. If the wiki was never built, its first build
        then runs, which is paid and counts against today's Curator budget.</p>
      <p className="vp-free"><Icon name="b-circle-check" />{notStartedYet(MOVE)}</p>
      <button onClick={() => void state.confirm()}>{MOVE}</button>
    </div>}
    {phase === 'ready' && status && renamedFrom === null && <div>
      <p>Creating the wiki registers it with Curator{homeMissing ? ' and writes an empty home page' : ''}, at no cost.
        Then its first build runs, which is paid: one planning call ({status.models.planning}), one call per page it writes ({status.models.page}) and one home call ({status.models.home}).</p>
      <p>The first build counts against today's Curator budget.{budgetLine(status) ? ` ${budgetLine(status)}` : ''}</p>
      {budgetSpent(status) && <p>Today's budget is spent, so the first build wouldn't run now: the wiki is registered with an empty home, and you can build it on request once there's budget.</p>}
      {status.paused && <p>This wiki is paused. Creating it also runs its first build, once, and the wiki stays paused afterwards.</p>}
      {busy && <p>Curator is busy with {busy} now. The wiki is created, and its first build starts, after it.</p>}
      <p className="vp-free"><Icon name="b-circle-check" />{notStartedYet(CREATE)}</p>
      <button onClick={() => void state.confirm()}>{CREATE}</button>
    </div>}
    {phase === 'starting' && <p role="status">Creating…{busy ? ` Curator is busy with ${busy} now, so it may be queued.` : ''}</p>}
    {phase === 'running' && <BuildSent queued={!status?.in_progress || waitingInLane(status, props.project)}>{progress(status, props.project)}</BuildSent>}
    {(phase === 'unconfirmed' || (phase === 'running' && error)) && <button onClick={() => void state.retryStatus()}>Check status now</button>}
    {phase === 'finished' && <div role="status">
      <p>{outcome(ended, props.project)}</p>
      {built && props.onOpenWiki && <div className="vp-actions"><button onClick={props.onOpenWiki}>Open the wiki</button></div>}
    </div>}
    {phase === 'running' && <p className="vp-hint">{whileItRuns('first wiki')}</p>}
    <button onClick={props.onClose}>Close</button>
  </section>;
}
