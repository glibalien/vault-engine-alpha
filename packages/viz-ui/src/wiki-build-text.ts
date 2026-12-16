import type { WikiRebuildRun, WikiRebuildStatus } from '@vault/query-core';

/** Wording shared by the whole-wiki panels: rebuild (#372), create (#384) and the wiki panel (#545). */

export const usd = (value: number): string => `$${value.toFixed(value < 1 ? 3 : 2)}`;

/** What a build makes: a wiki (project or topic) or a dossier. */
export type BuildKind = 'wiki' | 'dossier';

/**
 * How long a build takes, in one place for every build dialog and panel row (#764), so the numbers
 * change once. Each dialog used to say it its own way, and too short: a first dossier build on
 * production ran past 8 minutes against "a minute or two", and a build that answers in 10,000 to
 * 17,000 tokens on the home model, or waits its turn behind other work in Curator, takes 5–10 minutes
 * or more. Curator's tool replies say the same (`BUILD_TIME` in the Curator's `src/build-time.ts`).
 */
export const BUILD_TIME: Record<BuildKind, string> = {
  wiki: 'This usually takes a few minutes, but can take 5–10 minutes or more.',
  dossier: 'This usually takes a minute or two, but can take 5–10 minutes or more.',
};

/** What is being built, for what a failure leaves behind. */
export type BuildTarget = 'wiki' | 'first wiki' | 'first topic wiki' | 'dossier' | 'first dossier';

/** "Normally": a page write that times out after the Engine took it is reported as a failure though
 *  the page was written (the dossier build checks for that and keeps such a page; Codex, #810). */
const FAILURE_LEAVES: Record<BuildTarget, string> = {
  wiki: 'If it fails, the wiki normally keeps its last build.',
  'first wiki': 'If it fails, the wiki stays registered, normally with its empty home.',
  'first topic wiki': 'If it fails, the wiki stays registered, normally with nothing built yet.',
  dossier: 'If it fails, the dossier normally keeps its last build.',
  'first dossier': 'If it fails, its page normally stays, saying what happened.',
};

/**
 * Said beside a dialog's paid button while it waits for it: a free check that passed was easy to take
 * for the build itself, and a dialog closed then started nothing.
 */
export function notStartedYet(button: string): string {
  return `Nothing has started yet. This check was free; press “${button}” to start.`;
}

/**
 * Said first once Curator has a build (`BuildSent`): that it started, or waits its turn behind other
 * work, and that closing the dialog is safe. The same rule as `whileItRuns`: only once the start is in.
 */
export function buildSent(queued: boolean): string {
  return queued
    ? 'Queued in Curator. You can close this: it still runs when its turn comes.'
    : 'Started. You can close this: it keeps running in Curator.';
}

/**
 * What to expect once a build is sent (#764), said once while it runs, the same way in every build
 * dialog: where to see how it stands, what a failure leaves and costs, and how to try again, after
 * checking the page (that closing is safe is `buildSent`'s, said first). It promises no retry by
 * itself: a failed wiki is held back from scheduled builds, and those run only while Curator's
 * wikiReconciliationMode is live (#544).
 * Show it only once the build has been sent and is running: before that, closing a dialog can stop
 * the request (the topic dialog reads the status first; Codex, #810), and after an unconfirmed start
 * nobody knows that it runs.
 */
export function whileItRuns(target: BuildTarget): string {
  const again = target === 'dossier' || target === 'first dossier' ? 'build it again' : 'rebuild it';
  return 'The wiki panel on the note shows how it stands. '
    + `${FAILURE_LEAVES[target]} Calls already made are still paid for, from today's Curator budget. `
    + `To try again, check the page first (rarely, a build reported as failed still wrote it), then ${again} from the wiki panel.`;
}

/** A run's day, in the reader's locale. */
export const runDay = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString();
};

/** A day in short form, "Nov 14", with the year when it isn't this one: for the wiki panel (#545). */
export const shortDay = (iso: string, now = new Date()): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, date.getFullYear() === now.getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
};

/** The last full build: its day and estimated cost. */
export function lastBuildLine(run: WikiRebuildRun | null, none: string): string {
  if (!run) return none;
  return run.cost_usd === null
    ? `Last full build: ${runDay(run.ts)}, with no cost recorded.`
    : `Last full build: ${runDay(run.ts)}, an estimated ${usd(run.cost_usd)}.`;
}

export function budgetLine(status: WikiRebuildStatus): string | null {
  const { cap_usd: cap, remaining_usd: left } = status.daily_budget;
  return cap === null || left === null ? null : `Today's Curator budget: ${usd(left)} left of ${usd(cap)}.`;
}

/** Why the Curator turned down a create or change on its turn, after it had replied that it was queued
 *  (#874): that run's error leads with NOT_APPLIED. Null for any other error, a failed build's too. */
export function notApplied(error: string | null): string | null {
  const lead = 'NOT_APPLIED: ';
  return error?.startsWith(lead) ? `${error.slice(lead.length).replace(/\.$/, '')}.` : null;
}

/** A Curator detail in plain words where it leads with a code a person can't act on. */
export function plainWikiDetail(project: string, detail: string): string {
  const reason = notApplied(detail);
  if (reason) return `Nothing was changed: ${reason}`;
  if (/^NO_WIKI\b/.test(detail))
    return `"${project}" has no project wiki yet. Run Create project wiki on its project note to start one.`;
  return detail;
}

/** A create-project-wiki refusal in plain words. Curator messages are mostly plain already; the
 *  codes below are the ones whose message doesn't say what to do. */
export function createRefusal(project: string, code: string, message: string): string {
  switch (code) {
    case 'NOT_A_PROJECT': return `"${project}" isn't a project note, so it can't have a project wiki.`;
    case 'UNKNOWN_PROJECT':
      return `Curator can't find a project note called "${project}". If you just created or renamed it, wait a moment for Engine to index it, then try again.`;
    case 'TITLE_IN_USE':
      // The `<topic> Wiki` trap's sibling: one title, one wiki.
      return /renamed/.test(message)
        ? `The name "${project}" still belongs to the wiki of a project note that was renamed. Run Create project wiki on that note under its new name first, then try again.`
        : `A topic wiki already uses the name "${project}". Rename this project note, or remove that topic wiki first.`;
    case 'FORBIDDEN': return 'This Curator token can\'t create wikis. It needs the curate:read and curate:trigger scopes.';
    case 'NO_DB': return 'This Curator runs without its database, so it can\'t create wikis.';
    default: return message ? plainWikiDetail(project, message) : `Curator refused to create it (${code}).`;
  }
}

/** Whether a build in flight still waits in the Curator's one lane: it runs under its wiki's title,
 *  so a build whose title isn't the lane's current one is queued behind other work. */
export const waitingInLane = (status: WikiRebuildStatus | null, title: string): boolean =>
  !!status?.in_progress && !!status.queue && status.queue.current !== title;

/** The Curator's own names for lane work that isn't a wiki or dossier build (`queue.enqueue` labels
 *  in `packages/curator/src`), in plain words. */
const LANE_WORK: Record<string, string> = {
  'memory-sweep': 'the memory sweep',
  'conversation-sweep': 'the conversation sweep',
  'conversation-capture': 'the conversation capture',
  'org-sweep': 'the organizing sweep',
  'field-guess-sweep': 'the field-filling sweep',
  'link-sweep': 'the link sweep',
  reconcile: 'the memory reconciliation',
  'wiki status check': 'a status check',
  'dossier check': 'a status check',
  'Rebuild wiki page': 'a page rebuild',
  'remove dossier': 'the removal of a dossier',
  'follow project renames': 'a change to another wiki',
};

/** What runs in the lane, to say in a sentence: a build by its wiki's or dossier's title, in quotes,
 *  and anything else in plain words (#874: a create waited behind “memory-sweep”). */
function laneWork(label: string): string {
  if (Object.hasOwn(LANE_WORK, label)) return LANE_WORK[label]!;
  if (/^(create wiki|follow rename): /.test(label)) return 'a change to another wiki';
  if (/^(field fill|typing|subject|memory extraction) (run|preview|journal|undo)$/.test(label)) return 'an on-demand run';
  return `“${label}”`;
}

/** The work ahead of this build in the Curator's lane, to say in a sentence, when its status names it. */
export function aheadInLane(status: WikiRebuildStatus | null, title: string): string | null {
  const current = status?.queue?.current;
  return waitingInLane(status, title) && current ? laneWork(current) : null;
}

/** What a build of `title` started now would wait behind in the Curator's lane (#774), to say in a
 *  sentence: "other work" when the status doesn't name it. Null when the lane is free or running this
 *  wiki's own build. */
export function laneBusyWith(status: WikiRebuildStatus | null, title: string): string | null {
  const queue = status?.queue;
  if (!queue?.running || queue.current === title) return null;
  return queue.current ? laneWork(queue.current) : 'other work';
}

/** How a build or a create that waits its turn in the lane stands. Right after the start, the status is
 *  still the one read before it, which already names the work ahead. */
export function startsAfter(status: WikiRebuildStatus | null, title: string): string {
  const current = status?.queue?.current;
  return `It starts when ${current && current !== title ? laneWork(current) : 'the work ahead of it'} finishes.`;
}

/** A propose-topic-wiki or create-or-update-wiki refusal in plain words (#387). The Curator's own
 *  messages are written for AI callers and name tools, so every known code gets its own sentence.
 *  `note` is the note's title; `topic` the wiki name sent, when there was one. */
export function topicRefusal(code: string, message: string, note: string, topic?: string): string {
  if (/^DAILY_BUDGET/.test(code))
    return 'Curator\'s daily budget won\'t allow this call now (it may be spent), so nothing was called or created. Try again tomorrow.';
  switch (code) {
    case 'NODE_IS_A_WIKI_PAGE':
      return `"${note}" is a page of a wiki, not a note to start one from. Run this on a note the new wiki should be about.`;
    case 'NODE_HAS_A_WIKI': return `"${note}" is the topic note of a wiki that already exists, so it can't start another.`;
    case 'TOO_LITTLE_TEXT': return `"${note}" has too little text for Curator to suggest a topic from. Add to it and try again.`;
    case 'NODE_NOT_FOUND':
      return `Curator can't find "${note}" in Engine. If you just created or renamed it, wait a moment for Engine to index it, then try again.`;
    case 'ENGINE_UNAVAILABLE': case 'REGISTRY_UNAVAILABLE':
      return 'Curator couldn\'t read the note or its wikis just now, so nothing was called or created. Try again shortly.';
    case 'MODEL_UNAVAILABLE':
      return 'Curator\'s wiki planning model can\'t be used right now, so nothing was called. Check Curator\'s model settings.';
    case 'INFERENCE_FAILED': return 'Curator couldn\'t suggest a topic this time. Nothing was created; run the command again to retry.';
    case 'PROVIDER_SPEND_LIMIT':
      return 'The model provider\'s spend limit for Curator is reached, so nothing was called or created. Try again after it resets.';
    case 'CURATOR_SHUTTING_DOWN': case 'SHUTTING_DOWN': return 'Curator is restarting. Nothing was changed; try again in a minute.';
    case 'WIKI_EXISTS': return `A wiki called "${topic ?? ''}" already exists. Choose another name. Nothing was created.`;
    case 'WIKI_IS_A_PROJECT': return `"${topic ?? ''}" is the name of a project's wiki. Choose another name. Nothing was created.`;
    case 'TOPIC_IS_A_WIKI_PAGE':
      return `"${topic ?? ''}" is the name of an existing wiki's home page, so a new wiki can't take it. Choose another name. Nothing was created.`;
    case 'SELF_SOURCE_NODE': return `"${note}" is one of that wiki's own pages, so it can't be one of its sources. Nothing was changed.`;
    case 'INVALID_SOURCE_NODE': return `Engine no longer has "${note}", so it can't be a source. Nothing was changed.`;
    case 'TOO_MANY_SOURCE_NODES':
      return `"${topic ?? ''}" already has the most sources a wiki can take (20), so "${note}" can't be added. Nothing was changed.`;
    case 'FORBIDDEN': return 'This Curator token can\'t make wikis. It needs the curate:read and curate:trigger scopes.';
    case 'NO_DB': return 'This Curator runs without its database, so it can\'t make wikis.';
    case 'CREATE_FAILED': return `Curator couldn't make the change${message ? `: ${message.replace(/\.$/, '')}` : ''}.`;
    default: return message || 'Curator refused this. Nothing was changed.';
  }
}
