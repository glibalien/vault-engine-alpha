// src/wiki/build-changes.ts
//
// What has changed in a project wiki's evidence since its last build (#781). The status check
// (`status.ts`) writes behind when the project's live evidence hash no longer matches the hash the
// build stamped on the home, but a hash can't say what moved, so the panel said only "Notes have
// changed since its <day> build." The Engine keeps the parts behind each hash it hands out
// (`evidence-snapshots.ts`); this compares the build's parts with the live ones, item by item, and
// names each note, meeting and task that moved.
//
// The comparison is the check's own: the live parts are read with the Curator's `meetingReads`,
// and they hash to the stamp exactly when the check would leave the wiki as it is. A home whose
// build's parts aren't kept (stamped before this, or long ago and since let go) gets `kept: false`.

import type Database from 'better-sqlite3';
import { basename } from 'node:path';
import { resolveFieldValue, type FieldRow } from '../mcp/field-value.js';
import { getWikiConfig, type WikiConfig } from './config.js';
import { projectEvidenceParts, resolveAutoSinceMs, type EvidenceParts } from './evidence.js';
import { readEvidenceSnapshot } from './evidence-snapshots.js';
import { curatorMeetingReads, findWikiHome, isCheckedRoot } from './status.js';

/** What an item is in the project's evidence. */
export type WikiChangeKind = 'status' | 'meeting' | 'note' | 'task' | 'contact' | 'company';

/**
 * How it moved since the build:
 * - `new`: in the evidence now, and created after the build (the home's `wiki_curated_at`, which a
 *   build stamps with its evidence hash).
 * - `added`: in the evidence now, but older: newly filed under the project, or a task reopened.
 *   Also any such item when the home has no build time.
 * - `edited`: its text or fields changed (notes and meetings); for a contact, its meeting count.
 * - `done`: a task that has a done status now.
 * - `status`: the project's status, or a task's, changed (`from`, `to`).
 * - `due`: a task's due date changed (`from`, `to`).
 * - `removed`: no longer in the evidence, though the note still exists: no longer filed under the
 *   project, or a task past the ones a build reads.
 * - `deleted`: the note is gone.
 */
export type WikiChangeWhat = 'new' | 'added' | 'edited' | 'done' | 'status' | 'due' | 'removed' | 'deleted';

export interface WikiEvidenceChange {
  readonly kind: WikiChangeKind;
  readonly change: WikiChangeWhat;
  /** The note's id; for the project's status, the project's. */
  readonly id: string;
  /** Its title now; null when the note is gone. */
  readonly title: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
}

export interface WikiChangeCount {
  readonly kind: WikiChangeKind;
  readonly change: WikiChangeWhat;
  readonly count: number;
}

export type WikiBuildChanges =
  | {
      /** The build's evidence is kept, so the two are compared. */
      readonly kept: true;
      /** The live evidence hashes to the build's stamp: nothing a build reads differs from it now. */
      readonly matches_build: boolean;
      /** How many items moved each way, in the order `changes` lists them. */
      readonly counts: readonly WikiChangeCount[];
      /** Each item that moved, up to `WIKI_CHANGES_LISTED`. */
      readonly changes: readonly WikiEvidenceChange[];
      /** How many more moved than `changes` lists. */
      readonly omitted: number;
    }
  | {
      /** The build's evidence isn't kept: it was stamped before the Engine kept evidence, or its
       *  record was let go. The next build keeps it. */
      readonly kept: false;
    };

/** At most this many changes are listed; `counts` covers them all. */
export const WIKI_CHANGES_LISTED = 100;

const KIND_ORDER: readonly WikiChangeKind[] = ['status', 'meeting', 'note', 'task', 'contact', 'company'];
const CHANGE_ORDER: readonly WikiChangeWhat[] = ['new', 'added', 'edited', 'done', 'status', 'due', 'removed', 'deleted'];

/**
 * What has changed in the evidence of the project wiki whose home page is `homeId` since its last
 * build. Null when the node isn't the home of a project wiki the status check compares (a topic
 * wiki, a dossier, a sub-page, another note) or its home has no stamp yet.
 */
export function wikiBuildChanges(db: Database.Database, homeId: string): WikiBuildChanges | null {
  const config = getWikiConfig(db);
  if (config.wikiType === null) return null;
  const root = db.prepare(`
    SELECT resolved_target_id AS id FROM relationships
    WHERE source_id = ? AND rel_type = 'wiki_for' AND resolved_target_id IS NOT NULL
  `).get(homeId) as { id: string } | undefined;
  if (!root || !isCheckedRoot(db, config, root.id)) return null;
  const home = findWikiHome(db, root.id, config.wikiType);
  if (!home || home.id !== homeId || !home.evidenceHash) return null;

  const built = readEvidenceSnapshot(db, home.evidenceHash);
  if (!built) return { kept: false };
  const live = projectEvidenceParts(db, { project: root.id, meeting_recent_limit: curatorMeetingReads(db) });
  // When the build was, not when its evidence was last read: a later read keeps the same row.
  const builtAt = resolveAutoSinceMs(db, homeId);
  const changes = compareEvidence(db, config, root.id, built.parts, live.parts, builtAt);
  const counts: WikiChangeCount[] = [];
  for (const change of changes) {
    const last = counts.at(-1);
    if (last && last.kind === change.kind && last.change === change.change) counts[counts.length - 1] = { ...last, count: last.count + 1 };
    else counts.push({ kind: change.kind, change: change.change, count: 1 });
  }
  return {
    kept: true,
    matches_build: live.hash === home.evidenceHash,
    counts,
    changes: changes.slice(0, WIKI_CHANGES_LISTED),
    omitted: Math.max(0, changes.length - WIKI_CHANGES_LISTED),
  };
}

type Entry = { id: string; rest: string };

/** `id|rest` keys by id. A task's rest is `status|due`; a company has none. */
function byId(keys: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const key of keys) {
    const bar = key.indexOf('|');
    const entry: Entry = bar < 0 ? { id: key, rest: '' } : { id: key.slice(0, bar), rest: key.slice(bar + 1) };
    out.set(entry.id, entry.rest);
  }
  return out;
}

interface NodeFacts {
  readonly title: string;
  readonly createdAt: number | null;
  /** The note is of the vault map's meeting kind. */
  readonly meeting: boolean;
}

/** The title, first-seen time and meeting kind of each node that still exists. */
function nodeFacts(db: Database.Database, config: WikiConfig, ids: readonly string[]): Map<string, NodeFacts> {
  const out = new Map<string, NodeFacts>();
  if (ids.length === 0) return out;
  const rows = db.prepare(`
    SELECT n.id, n.title, n.file_path, n.created_at,
      EXISTS (SELECT 1 FROM node_types t WHERE t.node_id = n.id AND t.schema_type = ?) AS meeting
    FROM nodes n WHERE n.id IN (SELECT value FROM json_each(?))
  `).all(config.meetingType ?? '', JSON.stringify(ids)) as Array<{
    id: string; title: string | null; file_path: string; created_at: number | null; meeting: number;
  }>;
  for (const row of rows)
    out.set(row.id, { title: row.title ?? basename(row.file_path, '.md'), createdAt: row.created_at, meeting: row.meeting === 1 });
  return out;
}

/** Each task's status now, as the digest reads it, for tasks that left the actionable lists. */
function taskStatuses(db: Database.Database, config: WikiConfig, ids: readonly string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  if (ids.length === 0 || config.taskStatusField === null) return out;
  const rows = db.prepare(`
    SELECT node_id, field_name, value_text, value_number, value_date, value_json, source
    FROM node_fields WHERE field_name = ? AND node_id IN (SELECT value FROM json_each(?))
  `).all(config.taskStatusField, JSON.stringify(ids)) as Array<FieldRow & { node_id: string }>;
  for (const row of rows) {
    const value = resolveFieldValue(row);
    out.set(row.node_id, value === null || value === undefined ? null : String(value));
  }
  return out;
}

function compareEvidence(
  db: Database.Database,
  config: WikiConfig,
  projectId: string,
  built: EvidenceParts,
  live: EvidenceParts,
  builtAt: number | null,
): WikiEvidenceChange[] {
  // Meetings are compared as the project's notes they are (named as meetings by kind), not through
  // the meetings part: that held only the meetings a build reads until #795, so evidence kept then
  // would list every other meeting as newly read.
  const lists: Array<{ kind: Exclude<WikiChangeKind, 'status'>; built: Map<string, string>; live: Map<string, string> }> = [
    { kind: 'note', built: byId(built.notes), live: byId(live.notes) },
    { kind: 'task', built: byId(built.tasks), live: byId(live.tasks) },
    { kind: 'contact', built: byId(built.contacts), live: byId(live.contacts) },
    { kind: 'company', built: byId(built.companies), live: byId(live.companies) },
  ];
  // A meeting that is also a task, project or wiki page is not among the notes, so it is compared
  // through the meetings part. There an older meeting that is now read is not listed: evidence kept
  // before #795 held only the meetings a build read, so it can't be told from one newly filed.
  const inNotes = new Set([...lists[0]!.built.keys(), ...lists[0]!.live.keys()]);
  const meetingsOnly = (parts: EvidenceParts) => new Map([...byId(parts.meetings)].filter(([id]) => !inNotes.has(id)));
  const builtMeetingsOnly = meetingsOnly(built);
  const liveMeetingsOnly = meetingsOnly(live);
  const ids = new Set<string>([projectId]);
  for (const list of [...lists, { built: builtMeetingsOnly, live: liveMeetingsOnly }]) {
    for (const [id, rest] of list.built) if (list.live.get(id) !== rest) ids.add(id);
    for (const id of list.live.keys()) if (!list.built.has(id)) ids.add(id);
  }
  const facts = nodeFacts(db, config, [...ids]);
  const taskList = lists.find(list => list.kind === 'task')!;
  const leftTasks = [...taskList.built.keys()].filter(id => !taskList.live.has(id));
  const statuses = taskStatuses(db, config, leftTasks);
  const done = new Set(config.taskDoneStatuses);

  const changes: WikiEvidenceChange[] = [];
  const titleOf = (id: string): string | null => facts.get(id)?.title ?? null;
  if ((built.status ?? null) !== (live.status ?? null))
    changes.push({ kind: 'status', change: 'status', id: projectId, title: titleOf(projectId), from: built.status ?? null, to: live.status ?? null });

  // A deleted note's kind can't be read; one the build kept among its meetings was a meeting.
  const builtMeetings = new Set(byId(built.meetings).keys());
  for (const { kind: listKind, built: before, live: now } of lists) {
    const kindOf = (id: string): Exclude<WikiChangeKind, 'status'> => {
      if (listKind !== 'note') return listKind;
      const known = facts.get(id);
      return (known ? known.meeting : builtMeetings.has(id)) ? 'meeting' : 'note';
    };
    const push = (change: WikiEvidenceChange): void => { changes.push(change); };
    for (const [id, rest] of now) {
      const was = before.get(id);
      const kind = kindOf(id);
      if (was === undefined) {
        const createdAt = facts.get(id)?.createdAt ?? null;
        push({ kind, change: createdAt !== null && builtAt !== null && createdAt > builtAt ? 'new' : 'added', id, title: titleOf(id) });
      } else if (was !== rest) {
        if (kind === 'task') {
          const [fromStatus, fromDue] = splitTask(was);
          const [toStatus, toDue] = splitTask(rest);
          if (fromStatus !== toStatus) push({ kind, change: 'status', id, title: titleOf(id), from: fromStatus, to: toStatus });
          if (fromDue !== toDue) push({ kind, change: 'due', id, title: titleOf(id), from: fromDue, to: toDue });
        } else if (kind === 'contact') {
          push({ kind, change: 'edited', id, title: titleOf(id), from: was, to: rest });
        } else {
          push({ kind, change: 'edited', id, title: titleOf(id) });
        }
      }
    }
    for (const id of before.keys()) {
      if (now.has(id)) continue;
      const kind = kindOf(id);
      if (!facts.has(id)) push({ kind, change: 'deleted', id, title: null });
      else if (kind === 'task' && done.has(statuses.get(id) ?? '')) push({ kind, change: 'done', id, title: titleOf(id), to: statuses.get(id) ?? null });
      else push({ kind, change: 'removed', id, title: titleOf(id) });
    }
  }
  for (const [id, rest] of liveMeetingsOnly) {
    const was = builtMeetingsOnly.get(id);
    if (was === undefined) {
      const createdAt = facts.get(id)?.createdAt ?? null;
      if (createdAt !== null && builtAt !== null && createdAt > builtAt) changes.push({ kind: 'meeting', change: 'new', id, title: titleOf(id) });
    } else if (was !== rest) {
      changes.push({ kind: 'meeting', change: 'edited', id, title: titleOf(id) });
    }
  }
  for (const id of builtMeetingsOnly.keys()) {
    if (liveMeetingsOnly.has(id)) continue;
    changes.push({ kind: 'meeting', change: facts.has(id) ? 'removed' : 'deleted', id, title: titleOf(id) });
  }
  return changes.sort((a, b) =>
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || CHANGE_ORDER.indexOf(a.change) - CHANGE_ORDER.indexOf(b.change)
    || (a.title ?? '￿').localeCompare(b.title ?? '￿')
    || a.id.localeCompare(b.id));
}

/** A task key's `status|due`, each null when empty. The due date has no bar; a status might. */
function splitTask(rest: string): [string | null, string | null] {
  const bar = rest.lastIndexOf('|');
  const status = bar < 0 ? rest : rest.slice(0, bar);
  const due = bar < 0 ? '' : rest.slice(bar + 1);
  return [status === '' ? null : status, due === '' ? null : due];
}
