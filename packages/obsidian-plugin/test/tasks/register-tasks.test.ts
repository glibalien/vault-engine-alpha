import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import VaultEnginePlugin from '../../src/main.js';
import { VaultMapIndex, vaultMapFrom, type VaultMap } from '../../src/engine/vault-map.js';
import { EngineTypeKey } from '../../src/engine/type-key.js';
import { TaskSchemaIndex, type TaskSchema } from '../../src/engine/task-schema.js';
import type { LastKnown } from '../../src/engine/last-known.js';
import { NoteTypesIndex, type DefinedType } from '../../src/engine/note-types.js';
import { PROJECT, TASK_SCHEMA, TYPES } from './fixtures.js';

vi.mock('../../src/view/engine-view.js', () => ({ EngineView: class {}, VIEW_TYPE_ENGINE: 'engine' }));
vi.mock('../../src/chat/chat-view.js', () => ({ ChatView: class {}, VIEW_TYPE_CHAT: 'chat' }));
vi.mock('../../src/boards/board-view.js', () => ({ BoardView: class {}, VIEW_TYPE_BOARD: 'board' }));
vi.mock('../../src/settings-tab.js', () => ({ VaultSettingTab: class {} }));
vi.mock('../../src/models/discover-modal.js', () => ({ DiscoverModelsModal: class {} }));
vi.mock('obsidian', async importOriginal => ({ ...(await importOriginal<object>()), Plugin: class {} }));

const URL = 'https://engine/mcp';
const MAP: VaultMap = vaultMapFrom({ settingsDir: 'Config', domains: { vault: { effective: { taskType: 'task', taskDoneStatuses: ['finished'] } } } });
const KNOWN: LastKnown = { engineUrl: URL, vaultMap: MAP, typeKey: 'kind', taskSchema: TASK_SCHEMA, noteTypes: null };

interface Command {
  id: string; name: string;
  callback?: () => void;
  checkCallback?: (checking: boolean) => boolean;
  editorCheckCallback?: (checking: boolean, editor: unknown, ctx: unknown) => boolean;
}
const note = (path: string): TFile => Object.assign(new TFile(), { path, basename: path.replace(/^.*\//, '').replace(/\.md$/, ''), extension: 'md' });
const TASK = note('Tasks/Call the buyer.md');
const PERSON = note('People/Avery.md');

/** The plugin's task tools wired up over an Engine the test answers for. */
function wired(settings: Record<string, unknown>, engine: { map?: () => Promise<VaultMap>; key?: () => Promise<string>; schema?: (type: string) => Promise<TaskSchema | null>; types?: () => Promise<DefinedType[]> } = {}) {
  const offline = async (): Promise<never> => { throw new Error('offline'); };
  const vaultMap = new VaultMapIndex(engine.map ?? offline);
  const typeKey = new EngineTypeKey(engine.key ?? offline, Date.now, () => plugin.rememberEngineNames());
  const taskSchema = new TaskSchemaIndex(engine.schema ?? offline, () => vaultMap.current().vault.taskType);
  const noteTypes = new NoteTypesIndex(engine.types ?? offline);
  const commands: Command[] = [];
  const saveData = vi.fn(async (_data: unknown) => {});
  const events = new Map<string, (...args: unknown[]) => void>();
  const workspace = {
    on: (name: string, handler: (...args: unknown[]) => void) => { events.set(name, handler); return {}; },
    activeEditor: null as { editor: unknown } | null,
    active: null as TFile | null,
    getActiveFile: () => workspace.active,
    getLeavesOfType: (_type: string): unknown[] => [],
  };
  const openTask = vi.fn();
  const views = new Map<string, unknown>();
  const activateView = vi.fn(async (_type: string) => {});
  const plugin = Object.assign(Object.create(VaultEnginePlugin.prototype), {
    registerView: (type: string, make: unknown) => { views.set(type, make); }, activateView,
    vaultMap, typeKey, taskSchema, noteTypes, rememberTimer: null,
    settings: { engineUrl: URL, taskTools: false, ...settings },
    taskWriter: { unavailable: () => 'not in this test' },
    taskChips: {
      vocabulary: () => DEFAULT_VIEW_VOCABULARY,
      factsOf: (file: TFile) => ({ types: file === TASK ? ['task'] : ['person'], fields: {} }),
      resolve: () => null, facts: () => null,
    },
    openTask,
    app: { workspace, vault: { getAbstractFileByPath: (path: string) => [TASK, PERSON].find(f => f.path === path) ?? null } },
    register: vi.fn(), registerEvent: vi.fn(), addCommand: (command: Command) => { commands.push(command); }, saveData,
  });
  (plugin as unknown as { registerTasks(): void }).registerTasks();
  return { plugin, vaultMap, typeKey, taskSchema, noteTypes, commands, saveData, events, workspace, openTask, views, activateView };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const settle = () => vi.advanceTimersByTimeAsync(1_500);

it('shows "Convert line to task" only while the Task tools setting is on (#814)', () => {
  const { plugin, commands } = wired({});
  const convert = commands.find(c => c.id === 'convert-line-to-task')!;
  expect(convert.name).toBe('Convert line to task');
  expect(convert.editorCheckCallback!(true, {}, { file: null })).toBe(false);
  plugin.settings.taskTools = true;
  expect(convert.editorCheckCallback!(true, {}, { file: { path: 'Notes/Today.md' } })).toBe(true);
});

it('shows "Create task" only while Task tools is on, and opens the dialog for a new task', () => {
  const { plugin, commands, openTask } = wired({});
  const create = commands.find(c => c.id === 'create-task')!;
  expect(create.name).toBe('Create task');
  expect(create.checkCallback!(true)).toBe(false);
  plugin.settings.taskTools = true;
  expect(create.checkCallback!(true)).toBe(true);
  expect(openTask).not.toHaveBeenCalled();        // a check opens nothing
  create.checkCallback!(false);
  expect(openTask).toHaveBeenCalledWith({ mode: 'create' });
});

it('registers the related-notes panel and its command whatever the settings say, under the names they had as the task panel (#870)', () => {
  const { commands, views, activateView } = wired({});
  // A panel saved in the workspace layout comes back, and a hotkey set for the command still works.
  expect([...views.keys()]).toEqual(['vault-task-panel']);
  const open = commands.find(c => c.id === 'open-task-panel')!;
  expect(open).toMatchObject({ name: 'Open related notes panel' });
  expect(open.checkCallback).toBeUndefined();
  open.callback!();
  expect(activateView).toHaveBeenCalledWith('vault-task-panel');
});

it("reads and keeps the vault's types while a related-notes panel is open, with chips for every type off (#870)", async () => {
  const engine = { map: async () => MAP, key: async () => 'kind', types: vi.fn(async () => TYPES) };
  const { plugin, vaultMap, workspace } = wired({}, engine);
  workspace.getLeavesOfType = type => type === 'vault-task-panel' ? [{ view: {} }] : [];
  vaultMap.refresh();
  await settle();
  expect(plugin.settings.lastKnown.noteTypes).toEqual(TYPES);
});

it('shows "Edit task" only on a task: the note being edited, with Task tools on', () => {
  const { plugin, commands, workspace, openTask } = wired({ taskTools: true });
  const edit = commands.find(c => c.id === 'edit-task')!;
  expect(edit.checkCallback!(true)).toBe(false);  // no note
  workspace.active = PERSON;
  expect(edit.checkCallback!(true)).toBe(false);  // not a task
  workspace.active = TASK;
  expect(edit.checkCallback!(true)).toBe(true);
  edit.checkCallback!(false);
  expect(openTask).toHaveBeenCalledWith({ mode: 'edit', file: TASK });
  plugin.settings.taskTools = false;
  expect(edit.checkCallback!(true)).toBe(false);
});

it("adds \"Edit task\" to a task note's file menu, with Task tools on", () => {
  const { plugin, events, openTask } = wired({ taskTools: true });
  const items: Array<{ title: string; click: () => void }> = [];
  const menu = { addItem: (build: (item: unknown) => void) => {
    const item = { title: '', click: () => {}, setTitle(t: string) { this.title = t; return this; }, setIcon() { return this; }, onClick(c: () => void) { this.click = c; return this; } };
    build(item); items.push(item);
  } };
  events.get('file-menu')!(menu, PERSON);
  events.get('file-menu')!(menu, { path: 'Tasks' });   // a folder
  expect(items).toEqual([]);
  events.get('file-menu')!(menu, TASK);
  expect(items.map(i => i.title)).toEqual(['Edit task']);
  items[0]!.click();
  expect(openTask).toHaveBeenCalledWith({ mode: 'edit', file: TASK });
  plugin.settings.taskTools = false;
  events.get('file-menu')!(menu, TASK);
  expect(items).toHaveLength(1);
});

it('shows "Create the Tasks board" only with Task tools on', () => {
  const { plugin, commands } = wired({});
  const board = commands.find(c => c.id === 'create-tasks-board')!;
  expect(board.name).toBe('Create the Tasks board');
  expect(board.checkCallback!(true)).toBe(false);
  plugin.settings.taskTools = true;
  expect(board.checkCallback!(true)).toBe(true);
});

it("puts the names last read from this Engine in place at once, and keeps them while Engine can't be reached", async () => {
  const { vaultMap, typeKey, taskSchema, saveData } = wired({ lastKnown: JSON.parse(JSON.stringify(KNOWN)), taskTools: true });
  expect(vaultMap.current()).toEqual(MAP);
  expect(taskSchema.current()).toEqual(TASK_SCHEMA);
  expect(typeKey.current()).toBe('kind');
  await settle();
  expect(vaultMap.current().vault.taskDoneStatuses).toEqual(['finished']);
  expect(taskSchema.current()).toEqual(TASK_SCHEMA);
  // Nothing was read, so nothing is written back.
  expect(saveData).not.toHaveBeenCalled();
});

it('takes no copy that was read from another Engine', () => {
  const { vaultMap, taskSchema } = wired({ lastKnown: { ...KNOWN, engineUrl: 'https://other/mcp' } });
  expect(vaultMap.current().vault.taskDoneStatuses).toEqual(['done']);
  expect(taskSchema.current()).toBeNull();
});

it('keeps what Engine answers for the next start, once, a moment after it changes', async () => {
  const { plugin, vaultMap, taskSchema, saveData } = wired({ taskTools: true }, {
    map: async () => MAP, key: async () => 'kind', schema: async () => TASK_SCHEMA,
  });
  vaultMap.refresh();
  await settle();
  expect(taskSchema.current()).toEqual(TASK_SCHEMA);
  expect(plugin.settings.lastKnown).toEqual(KNOWN);
  expect(saveData).toHaveBeenCalledWith(plugin.settings);
  const writes = saveData.mock.calls.length;
  // The same answers again change nothing.
  plugin.rememberEngineNames();
  await settle();
  expect(saveData).toHaveBeenCalledTimes(writes);
});

it('keeps the copy when the vault map lands late and equal to what was shown, which tells no one', async () => {
  // A first connection to a vault with the default names: the schema lands, the timer runs, and
  // the map is still on its way. It then lands equal to the defaults, and so does the type key.
  let answerMap!: (map: VaultMap) => void;
  const defaults = vaultMapFrom(undefined);
  const { plugin, vaultMap, taskSchema, saveData } = wired({ taskTools: true }, {
    map: () => new Promise<VaultMap>((resolve) => { answerMap = resolve; }), key: async () => 'types', schema: async () => TASK_SCHEMA,
  });
  vaultMap.refresh();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(taskSchema.current()).toEqual(TASK_SCHEMA);
  expect(saveData).not.toHaveBeenCalled();        // the map is not this Engine's yet
  answerMap(defaults);
  await settle();
  expect(plugin.settings.lastKnown).toEqual({ engineUrl: URL, vaultMap: defaults, typeKey: 'types', taskSchema: TASK_SCHEMA, noteTypes: null });
  expect(saveData).toHaveBeenCalledTimes(1);
});

it('does not read the task schema while Task tools is off', async () => {
  const schema = vi.fn(async () => TASK_SCHEMA);
  const { vaultMap } = wired({}, { map: async () => MAP, key: async () => 'kind', schema });
  vaultMap.refresh();
  await settle();
  expect(schema).not.toHaveBeenCalled();
});

it("keeps the vault's types for the next start while chips for every type are on, and puts them in place then (#869)", async () => {
  const engine = { map: async () => MAP, key: async () => 'kind', schema: async () => TASK_SCHEMA, types: vi.fn(async () => TYPES) };
  const off = wired({ taskTools: true }, engine);
  off.vaultMap.refresh();
  await settle();
  expect(engine.types).not.toHaveBeenCalled();
  expect(off.plugin.settings.lastKnown.noteTypes).toBeNull();

  const on = wired({ taskTools: true, chipsForEveryType: true }, engine);
  on.vaultMap.refresh();
  await settle();
  expect(on.plugin.settings.lastKnown).toEqual({ ...KNOWN, noteTypes: TYPES });

  // The next start, with Engine unreachable.
  const restarted = wired({ chipsForEveryType: true, lastKnown: JSON.parse(JSON.stringify(on.plugin.settings.lastKnown)) });
  expect(restarted.noteTypes.byName().get('project')).toEqual(PROJECT);
  await settle();
  expect(restarted.noteTypes.byName().get('project')).toEqual(PROJECT);
});

it('keeps nothing under a new address until the Engine there has answered', async () => {
  const map = vi.fn<() => Promise<VaultMap>>().mockResolvedValueOnce(MAP).mockRejectedValue(new Error('offline'));
  const { plugin, vaultMap, taskSchema, saveData } = wired({ taskTools: true }, { map, key: async () => 'kind', schema: async () => TASK_SCHEMA });
  vaultMap.refresh();
  await settle();
  expect(plugin.settings.lastKnown).toEqual(KNOWN);
  // The address changes (saveSettings clears the copy and resets what was read).
  plugin.settings.engineUrl = 'https://other/mcp';
  delete plugin.settings.lastKnown;
  saveData.mockClear();
  vaultMap.reset();
  taskSchema.reset();
  await settle();
  // The old map is still shown, but it is not this Engine's: nothing is kept.
  expect(vaultMap.current()).toEqual(MAP);
  expect(plugin.settings.lastKnown).toBeUndefined();
  expect(saveData).not.toHaveBeenCalled();
});

it('saveSettings forgets the copy when the Engine address changes, and keeps it otherwise', async () => {
  const fixture = (engineUrl: string) => Object.assign(Object.create(VaultEnginePlugin.prototype), {
    app: { workspace: { getLeavesOfType: () => [] } }, inspectionSequence: 0,
    inspectionConnection: { url: URL, token: '', curatorUrl: '', curatorToken: '' },
    settings: { engineUrl, token: '', curatorUrl: '', curatorToken: '', lastKnown: KNOWN },
    saveData: vi.fn(async () => {}),
    projectWikis: { reset: vi.fn() }, typeKey: { reset: vi.fn(), seed: vi.fn() }, vaultMap: { reset: vi.fn(), seed: vi.fn() },
    taskSchema: { reset: vi.fn(), seed: vi.fn() }, noteTypes: { forget: vi.fn(), refresh: vi.fn(), seed: vi.fn() },
  });
  const same = fixture(URL);
  await same.saveSettings();
  expect(same.settings.lastKnown).toEqual(KNOWN);
  expect(same.taskSchema.reset).not.toHaveBeenCalled();
  const moved = fixture('https://other/mcp');
  await moved.saveSettings();
  expect(moved.settings.lastKnown).toBeUndefined();
  expect(moved.saveData).toHaveBeenCalledWith(expect.not.objectContaining({ lastKnown: expect.anything() }));
  expect(moved.taskSchema.reset).toHaveBeenCalledTimes(1);
  expect(moved.vaultMap.reset).toHaveBeenCalledTimes(1);
  expect(moved.noteTypes.forget).toHaveBeenCalledTimes(1);
  expect(moved.noteTypes.refresh).not.toHaveBeenCalled();  // not read while no setting needs them
  expect(moved.vaultMap.seed).not.toHaveBeenCalled();      // nothing is known of the new Engine
});

it('keeps task tools working when only the token changes while Engine cannot be reached', async () => {
  // The copy is for this address: a new token is still the same Engine.
  const offline = async (): Promise<never> => { throw new Error('offline'); };
  const vaultMap = new VaultMapIndex(offline);
  const typeKey = new EngineTypeKey(offline);
  const taskSchema = new TaskSchemaIndex(offline, () => vaultMap.current().vault.taskType);
  const plugin = Object.assign(Object.create(VaultEnginePlugin.prototype), {
    app: { workspace: { getLeavesOfType: () => [] } }, inspectionSequence: 0,
    inspectionConnection: { url: URL, token: 'old', curatorUrl: '', curatorToken: '' },
    settings: { engineUrl: URL, token: 'old', curatorUrl: '', curatorToken: '', lastKnown: JSON.parse(JSON.stringify(KNOWN)) },
    saveData: vi.fn(async () => {}), projectWikis: { reset: vi.fn() }, vaultMap, typeKey, taskSchema, noteTypes: new NoteTypesIndex(offline),
  });
  (plugin as unknown as { seedLastKnown(): void }).seedLastKnown();
  expect([vaultMap.isFromEngine(), typeKey.isFromEngine(), taskSchema.current()]).toEqual([true, true, TASK_SCHEMA]);
  plugin.settings.token = 'new';
  await plugin.saveSettings();
  await settle();
  expect(plugin.settings.lastKnown).toEqual(KNOWN);
  expect(vaultMap.current()).toEqual(MAP);
  expect(typeKey.current()).toBe('kind');
  expect([vaultMap.isFromEngine(), typeKey.isFromEngine(), taskSchema.current()]).toEqual([true, true, TASK_SCHEMA]);
});
