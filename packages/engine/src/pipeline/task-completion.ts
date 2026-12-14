import type Database from 'better-sqlite3';
import { completedDayChange, type TaskCompletionNames } from '@vault/contract';
import { getVaultSettings } from '../settings/vault.js';
import { mergeFieldClaims } from '../validation/merge.js';
import type { EffectiveField } from '../validation/types.js';
import { validateEffectiveFieldValue } from '../validation/validate.js';
import { calendarDate, wikiTimeZone } from '../wiki/today.js';
import { loadSchemaContext } from './schema-context.js';

/**
 * A task's completed day on a tool write (#841).
 *
 * The vault map may name a field for the day a task was done. When a tool write changes a task's
 * status into or out of the done statuses, the write carries that field too: today on becoming
 * done, removed on becoming anything else (`completedDayChange` in `@vault/contract`, which the
 * Obsidian plugin applies with the same function to a status it writes into a note itself).
 *
 * It is applied here, to the fields a tool is about to set, before the tool previews or writes:
 * so a dry run shows it, the field counts as one the caller set (an explicit-null marker on it
 * does not win), and undo takes it back with the status. `create-node`, `update-node` in both
 * modes and `batch-mutate` call it. A file the watcher reads is left as it is: the watcher writes
 * no file, so a day it added would be in the database alone.
 */

/** What the rule needs for one request: the vault map's names and today, read once. */
export interface CompletedDayRule {
  names: TaskCompletionNames;
  today: string;
  /**
   * A status as the write will store it, for a note of these kinds. The pipeline coerces what a
   * caller gives (an enum takes `DONE` for `done`), and the rule must judge the stored value:
   * judged as given, `DONE` on a done task read as leaving done and took its day away.
   */
  storedStatus(types: readonly string[], given: unknown): unknown;
}

/** The rule for this request; null when the vault map names no completed-day field, or no task
 *  kind or status field, so there is nothing to apply. */
export function completedDayRule(db: Database.Database, now: () => number = Date.now): CompletedDayRule | null {
  const vault = getVaultSettings(db);
  const names: TaskCompletionNames = {
    taskType: vault.taskType,
    taskStatusField: vault.taskStatusField,
    taskDoneStatuses: vault.taskDoneStatuses,
    taskCompletedField: vault.taskCompletedField,
  };
  if (names.taskType === null || names.taskStatusField === null || names.taskCompletedField === null) return null;
  const statusField = names.taskStatusField;
  // The status field as each set of kinds defines it, looked up once per set in a request.
  const definitions = new Map<string, EffectiveField | null>();
  const definitionFor = (types: readonly string[]): EffectiveField | null => {
    const key = types.join('\u0000');
    let field = definitions.get(key);
    if (field === undefined) {
      const { claimsByType, globalFields } = loadSchemaContext(db, [...types]);
      const merged = mergeFieldClaims([...types], claimsByType, globalFields);
      field = merged.ok ? merged.effective_fields.get(statusField) ?? null : null;
      definitions.set(key, field);
    }
    return field;
  };
  const storedStatus = (types: readonly string[], given: unknown): unknown => {
    if (typeof given !== 'string') return given;
    const field = definitionFor(types);
    if (field === null) return given;
    // A value the field refuses is refused by the write too: nothing is stored, so judge it as given.
    const checked = validateEffectiveFieldValue(statusField, given, field, null);
    return checked.ok ? checked.coerced.value : given;
  };
  return { names, today: calendarDate(now(), wikiTimeZone(db)), storedStatus };
}

export interface StatusWrite {
  /** The note's kinds as the write leaves them. */
  types: readonly string[];
  /** The note's fields before the write; null for a new note. */
  current: Readonly<Record<string, unknown>> | null;
  /** The fields the caller sets: `set_fields`, or a new note's `fields`. A null removes a field. */
  set: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The fields to set, with the completed day the status change brings. The same object comes back
 * when nothing follows: the caller did not set the status, set the completed-day field itself
 * (its value stands, a null included), or the change does not cross into or out of done.
 */
export function withCompletedDay<T extends Readonly<Record<string, unknown>> | undefined>(rule: CompletedDayRule | null, write: StatusWrite & { set: T }): T | Record<string, unknown> {
  const { set } = write;
  if (rule === null || set === undefined) return set;
  const { taskStatusField, taskCompletedField } = rule.names;
  if (taskStatusField === null || taskCompletedField === null) return set;
  if (!Object.hasOwn(set, taskStatusField) || Object.hasOwn(set, taskCompletedField)) return set;
  const change = completedDayChange(rule.names, {
    types: write.types,
    statusBefore: write.current?.[taskStatusField],
    statusAfter: rule.storedStatus(write.types, set[taskStatusField]),
    completedBefore: write.current?.[taskCompletedField],
    today: rule.today,
  });
  return change === null ? set : { ...set, [change.field]: change.value };
}
