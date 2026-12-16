import { describe, expect, it } from 'vitest';
import { lastKnownFrom, type LastKnown } from '../../src/engine/last-known.js';
import { DEFAULT_VAULT_MAP, type VaultMap } from '../../src/engine/vault-map.js';
import { PROJECT, TASK_SCHEMA, VAULT, WIKI } from '../tasks/fixtures.js';

const MAP: VaultMap = { vault: { ...VAULT, taskType: 'todo', taskDoneStatuses: ['finished'], dueField: null }, settingsDir: 'Config', timeZone: 'Europe/Paris' };
const KNOWN: LastKnown = { engineUrl: 'https://engine/mcp', vaultMap: MAP, typeKey: 'kind', taskSchema: TASK_SCHEMA, noteTypes: [PROJECT, { ...WIKI, icon: null }] };
const stored = (value: unknown): unknown => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

describe("lastKnownFrom: the plugin's stored copy of Engine's names (#814)", () => {
  it('comes back as it was stored, none (null) included', () => {
    expect(lastKnownFrom(stored(KNOWN), 'https://engine/mcp')).toEqual(KNOWN);
    expect(lastKnownFrom(stored({ ...KNOWN, taskSchema: null }), 'https://engine/mcp')?.taskSchema).toBeNull();
  });

  it('is not used for another Engine', () => {
    expect(lastKnownFrom(stored(KNOWN), 'https://other/mcp')).toBeNull();
  });

  it('is null when there is none or it is malformed', () => {
    for (const bad of [undefined, null, 'x', {}, { ...KNOWN, vaultMap: null }, { ...KNOWN, vaultMap: { vault: 'x' } }, { ...KNOWN, typeKey: '' }, { ...KNOWN, typeKey: 7 }])
      expect(lastKnownFrom(stored(bad), 'https://engine/mcp'), JSON.stringify(bad)).toBeNull();
  });

  it('fills a key added since it was stored with its default, and drops a malformed value', () => {
    const { taskCompletedField: _gone, ...older } = MAP.vault;
    const known = lastKnownFrom(stored({ ...KNOWN, vaultMap: { vault: { ...older, wikiDir: 7 }, timeZone: ' ' } }), 'https://engine/mcp')!;
    expect(known.vaultMap.vault.taskCompletedField).toBeNull();
    expect(known.vaultMap.vault.wikiDir).toBe(DEFAULT_VAULT_MAP.vault.wikiDir);
    expect(known.vaultMap.vault.taskType).toBe('todo');
    expect(known.vaultMap.settingsDir).toBe('Settings');
    expect(known.vaultMap.timeZone).toBeNull();
  });

  it("has no types when the copy is from before they were kept, or holds something else (#869)", () => {
    const { noteTypes: _none, ...older } = KNOWN;
    expect(lastKnownFrom(stored(older), 'https://engine/mcp')).toEqual({ ...KNOWN, noteTypes: null });
    for (const bad of ['x', [7], [{ label: 'Person' }], [{ name: 'person', label: 'Person', icon: null }]]) expect(lastKnownFrom(stored({ ...KNOWN, noteTypes: bad }), 'https://engine/mcp')?.noteTypes).toBeNull();
  });

  it('keeps the names when only the stored schema is unusable', () => {
    const known = lastKnownFrom(stored({ ...KNOWN, taskSchema: { type: 'task' } }), 'https://engine/mcp')!;
    expect(known.taskSchema).toBeNull();
    expect(known.typeKey).toBe('kind');
  });
});
