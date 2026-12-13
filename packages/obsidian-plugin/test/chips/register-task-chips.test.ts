import { expect, it, vi } from 'vitest';
import { MarkdownView } from 'obsidian';
import VaultEnginePlugin from '../../src/main.js';
import { VaultMapIndex, vaultMapFrom, type VaultMap } from '../../src/engine/vault-map.js';

vi.mock('../../src/view/engine-view.js', () => ({ EngineView: class {}, VIEW_TYPE_ENGINE: 'engine' }));
vi.mock('../../src/chat/chat-view.js', () => ({ ChatView: class {}, VIEW_TYPE_CHAT: 'chat' }));
vi.mock('../../src/boards/board-view.js', () => ({ BoardView: class {}, VIEW_TYPE_BOARD: 'board' }));
vi.mock('../../src/settings-tab.js', () => ({ VaultSettingTab: class {} }));
vi.mock('../../src/models/discover-modal.js', () => ({ DiscoverModelsModal: class {} }));
vi.mock('obsidian', async importOriginal => ({ ...(await importOriginal<object>()), Plugin: class {} }));

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The plugin's task chips wired up, with a vault map whose reads the test answers, Obsidian's
 *  cache events the test fires, and one open Reading view. */
function wired(taskChipsInNotes: boolean) {
  const reads: Array<(map: VaultMap) => void> = [];
  const vaultMap = new VaultMapIndex(() => new Promise<VaultMap>(resolve => { reads.push(resolve); }));
  const cache = new Map<string, (...args: unknown[]) => void>();
  const rerender = vi.fn();
  const reading = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, { previewMode: { rerender } });
  const plugin = Object.assign(Object.create(VaultEnginePlugin.prototype), {
    vaultMap,
    settings: { taskChipsInNotes },
    taskChips: { changed: vi.fn(), fileChanged: vi.fn() },
    app: {
      metadataCache: { on: (name: string, handler: (...args: unknown[]) => void) => { cache.set(name, handler); return {}; } },
      vault: { on: vi.fn(() => ({})) },
      workspace: { getLeavesOfType: vi.fn(() => [{ view: reading }]), openLinkText: vi.fn() },
    },
    registerEvent: vi.fn(), register: vi.fn(), registerMarkdownPostProcessor: vi.fn(), registerEditorExtension: vi.fn(),
  });
  (plugin as unknown as { registerTaskChips(): void }).registerTaskChips();
  vaultMap.refresh();
  return { reads, cache, rerender, plugin };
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
