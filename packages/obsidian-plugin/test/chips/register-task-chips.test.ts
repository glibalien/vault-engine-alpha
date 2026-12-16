import { expect, it, vi } from 'vitest';
import { MarkdownView } from 'obsidian';
import VaultEnginePlugin from '../../src/main.js';
import { VaultMapIndex, vaultMapFrom, type VaultMap } from '../../src/engine/vault-map.js';
import { NoteTypesIndex, type DefinedType } from '../../src/engine/note-types.js';
import { stubFile } from '../tasks/fake-vault.js';
import { PERSON } from '../tasks/fixtures.js';

vi.mock('../../src/view/engine-view.js', () => ({ EngineView: class {}, VIEW_TYPE_ENGINE: 'engine' }));
vi.mock('../../src/chat/chat-view.js', () => ({ ChatView: class {}, VIEW_TYPE_CHAT: 'chat' }));
vi.mock('../../src/boards/board-view.js', () => ({ BoardView: class {}, VIEW_TYPE_BOARD: 'board' }));
vi.mock('../../src/settings-tab.js', () => ({ VaultSettingTab: class {} }));
vi.mock('../../src/models/discover-modal.js', () => ({ DiscoverModelsModal: class {} }));
vi.mock('obsidian', async importOriginal => ({ ...(await importOriginal<object>()), Plugin: class {} }));

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The plugin's task chips wired up, with a vault map whose reads the test answers, Obsidian's
 *  cache events the test fires, and one open Reading view. */
function wired(taskChipsInNotes: boolean, chipsForEveryType = false) {
  const reads: Array<(map: VaultMap) => void> = [];
  const vaultMap = new VaultMapIndex(() => new Promise<VaultMap>(resolve => { reads.push(resolve); }));
  const cache = new Map<string, (...args: unknown[]) => void>();
  const readTypes = vi.fn(async (): Promise<DefinedType[]> => [PERSON]);
  const noteTypes = new NoteTypesIndex(readTypes);
  const workspaceEvents = new Map<string, (...args: unknown[]) => void>();
  const rerender = vi.fn();
  const reading = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, { previewMode: { rerender } });
  const plugin = Object.assign(Object.create(VaultEnginePlugin.prototype), {
    vaultMap, noteTypes, typeKey: { current: () => 'kind' }, rememberEngineNames: vi.fn(),
    settings: { taskChipsInNotes, chipsForEveryType },
    taskChips: { changed: vi.fn(), fileChanged: vi.fn(), addToLinkMenu: vi.fn() },
    app: {
      metadataCache: { on: (name: string, handler: (...args: unknown[]) => void) => { cache.set(name, handler); return {}; } },
      vault: { on: vi.fn(() => ({})) },
      workspace: {
        getLeavesOfType: (type: string) => type === 'markdown' ? [{ view: reading }] : [], openLinkText: vi.fn(), iterateAllLeaves: vi.fn(),
        on: (name: string, handler: (...args: unknown[]) => void) => { workspaceEvents.set(name, handler); return {}; },
      },
    },
    registerEvent: vi.fn(), register: vi.fn(),
    registerDomEvent: (doc: Document, type: string, handler: EventListener, options: object) => doc.addEventListener(type, handler, options), registerMarkdownPostProcessor: vi.fn(), registerEditorExtension: vi.fn(),
  });
  (plugin as unknown as { registerTaskChips(): void }).registerTaskChips();
  vaultMap.refresh();
  return { reads, cache, rerender, plugin, readTypes, workspaceEvents };
}

const withTaskType = (taskType: string) => vaultMapFrom({ domains: { vault: { effective: { taskType } } } });

it('draws open Reading views again when the vault map names another task kind (#564)', async () => {
  const { reads, rerender, plugin } = wired(true);
  reads[0]!(withTaskType('todo'));
  await flush();
  expect(rerender).toHaveBeenCalledWith(true);
  expect(plugin.taskChips.changed).toHaveBeenCalled();
});

it('leaves Reading views alone when the task kind stays, or with chips in notes off', async () => {
  const same = wired(true);
  same.reads[0]!(vaultMapFrom({ domains: { vault: { effective: { wikiType: 'handbook' } } } }));
  await flush();
  expect(same.rerender).not.toHaveBeenCalled();
  const off = wired(false);
  off.reads[0]!(withTaskType('todo'));
  await flush();
  expect(off.rerender).not.toHaveBeenCalled();
});

it("draws open Reading views again once, when Obsidian has first read the vault", () => {
  const { cache, rerender } = wired(true);
  cache.get('resolved')!();
  cache.get('resolved')!();
  expect(rerender).toHaveBeenCalledTimes(1);
});

it("reads the vault's types only while chips for every type are on, and tells the chips and the stored copy when they land (#869)", async () => {
  const off = wired(true);
  off.workspaceEvents.get('file-open')!();
  await flush();
  expect(off.readTypes).not.toHaveBeenCalled();

  const on = wired(false, true);
  expect(on.readTypes).toHaveBeenCalledTimes(1);
  await flush();
  expect(on.plugin.taskChips.changed).toHaveBeenCalled();
  expect(on.plugin.rememberEngineNames).toHaveBeenCalled();
  // Opening another note reads again only once the last read is stale.
  on.workspaceEvents.get('file-open')!();
  expect(on.readTypes).toHaveBeenCalledTimes(1);
});

it('draws open Reading views again for chips of every type too, with "Task chips in notes" off (#869)', async () => {
  const { reads, rerender } = wired(false, true);
  reads[0]!(withTaskType('todo'));
  await flush();
  expect(rerender).toHaveBeenCalledWith(true);
});

it("adds a note's fields to the menu Obsidian opens for a link to it, where that menu is, and to no other menu (#869)", () => {
  const { plugin, workspaceEvents } = wired(false, true);
  const menu = {};
  const open = workspaceEvents.get('file-menu')!;
  const note = stubFile('Projects/Alpha.md');
  for (const source of ['file-explorer-context-menu', 'more-options', 'tab-header']) open(menu, note, source);
  open(menu, Object.assign(stubFile('Files/Plan.pdf'), { extension: 'pdf' }), 'link-context-menu');
  expect(plugin.taskChips.addToLinkMenu).not.toHaveBeenCalled();

  document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 60 }));
  open(menu, note, 'link-context-menu');
  expect(plugin.taskChips.addToLinkMenu).toHaveBeenCalledWith(menu, note, { x: 40, y: 60, doc: document });
});

it("lets fields be edited only by the types this Engine gave (#869)", async () => {
  const { plugin } = wired(false, true);
  const rule = () => (plugin as unknown as { fieldRule(): { types: Map<string, DefinedType>; typeKey: string; wikiType: string | null } | null }).fieldRule();
  // Not read yet: nothing is known of the vault's types.
  expect(rule()).toBeNull();
  await flush();
  expect(rule()).toEqual({ types: new Map([['person', PERSON]]), wikiType: 'wiki', typeKey: 'kind' });
  // The address changed: the types still shown are the former Engine's until the new one answers.
  plugin.noteTypes.forget();
  expect(rule()).toBeNull();
});
