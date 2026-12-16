import { vaultSettingsFrom } from '@vault/settings-registry';
import { settingsDirFrom, type VaultMap } from './vault-map.js';
import { storedTaskSchema, type TaskSchema } from './task-schema.js';
import { storedNoteTypes, type DefinedType } from './note-types.js';

/**
 * What the plugin last read from Engine about the vault, kept in its `data.json` (#814): the vault
 * map, the type key, the task kind's schema and the types the vault defines with their fields
 * (#869). With it, the names the plugin uses after a restart are the vault's own before Engine has
 * answered, and when it can't be reached at all: a task can be ticked, made and edited, and any
 * other note's fields changed, offline once the plugin has connected one time.
 *
 * It is a copy. It is replaced whenever a newer read lands, never edited here, and never used for
 * another Engine than the one it was read from.
 */
export interface LastKnown {
  /** The Engine endpoint the copy was read from. */
  engineUrl: string;
  vaultMap: VaultMap;
  typeKey: string;
  taskSchema: TaskSchema | null;
  /** The types the vault defines; null when they were never read. */
  noteTypes: readonly DefinedType[] | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The stored copy, when it was read from this Engine and has the right shape; else null. The vault
 * map is read as a get-settings payload is (`vaultSettingsFrom`), so a key added since the copy was
 * stored gets its default and a malformed value is dropped.
 */
export function lastKnownFrom(raw: unknown, engineUrl: string): LastKnown | null {
  if (!isRecord(raw) || raw['engineUrl'] !== engineUrl) return null;
  const map = raw['vaultMap'];
  if (!isRecord(map) || !isRecord(map['vault'])) return null;
  const typeKey = raw['typeKey'];
  if (typeof typeKey !== 'string' || typeKey.trim() === '') return null;
  const timeZone = map['timeZone'];
  return {
    engineUrl,
    vaultMap: {
      vault: vaultSettingsFrom({ vault: { effective: map['vault'] } }),
      settingsDir: settingsDirFrom(map),
      timeZone: typeof timeZone === 'string' && timeZone.trim() !== '' ? timeZone : null,
    },
    typeKey,
    taskSchema: storedTaskSchema(raw['taskSchema']),
    noteTypes: storedNoteTypes(raw['noteTypes']),
  };
}
