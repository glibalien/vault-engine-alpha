import { expect, it, vi } from 'vitest';
import { Notice } from 'obsidian';

vi.mock('../../src/view/engine-view.js', () => ({ EngineView: class {}, VIEW_TYPE_ENGINE: 'engine' }));
vi.mock('../../src/chat/chat-view.js', () => ({ ChatView: class {}, VIEW_TYPE_CHAT: 'chat' }));
vi.mock('../../src/boards/board-view.js', () => ({ BoardView: class {}, VIEW_TYPE_BOARD: 'board' }));
vi.mock('../../src/settings-tab.js', () => ({ VaultSettingTab: class {} }));
vi.mock('../../src/models/discover-modal.js', () => ({ DiscoverModelsModal: class {} }));
vi.mock('obsidian', async importOriginal => ({ ...(await importOriginal<object>()), Plugin: class {} }));

const envelope = (data: unknown) => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] });
const boards: Array<{ id: string; name: string; updated_at: number; card_count: number }> = [];
let release: (() => void) | null = null;
const call = vi.fn(async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
  if (name === 'get-settings') return envelope({ domains: { vault: { effective: {} } } });
  if (name === 'list-boards') return envelope({ boards: [...boards] });
  if (name === 'save-board') {
    // Held until the test lets it land: the moment a second run would otherwise slip in.
    await new Promise<void>((resolve) => { release = resolve; });
    boards.push({ id: `b${boards.length}`, name: String(args['name']), updated_at: 0, card_count: 6 });
    return envelope({ id: `b${boards.length - 1}` });
  }
  throw new Error(`unexpected tool ${name}`);
});
const conn = { call, close: vi.fn(async () => {}), listTools: vi.fn(async () => []) };
vi.mock('../../src/engine/transport.js', async importOriginal => ({ ...(await importOriginal<object>()), connectEngine: vi.fn(async () => conn) }));
const { default: VaultEnginePlugin } = await import('../../src/main.js');

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
/** The notices shown, as the test stub of Obsidian keeps them. */
const notices = (): string[] => (Notice as unknown as { messages: string[] }).messages;

it('makes one Tasks board when the command is run twice before the first has saved (#814)', async () => {
  const activateView = vi.fn(async () => {});
  const boardSync = { show: vi.fn() };
  const plugin = Object.assign(Object.create(VaultEnginePlugin.prototype), {
    settings: { engineUrl: 'https://engine/mcp', token: 't' }, creatingTasksBoard: false, activateView, boardSync,
  }) as unknown as { createTasksBoard(): Promise<void> };
  const first = plugin.createTasksBoard();
  await flush();
  const second = plugin.createTasksBoard();
  await second;                                   // returns at once: one is on its way
  release!();
  await first;
  expect(call.mock.calls.filter(([tool]) => tool.name === 'save-board')).toHaveLength(1);
  expect(boards.map(b => b.name)).toEqual(['Tasks']);
  expect(activateView).toHaveBeenCalledTimes(1);
  expect(notices().at(-1)).toBe('Made the board “Tasks” with 5 views.');
  // The pane shows the board it made (#847), asked before the pane is opened.
  expect(boardSync.show).toHaveBeenCalledWith('b0');
  expect(boardSync.show.mock.invocationCallOrder[0]).toBeLessThan(activateView.mock.invocationCallOrder[0]!);
  // Once it has landed, running it again finds the board, makes no other, and shows that one.
  await plugin.createTasksBoard();
  expect(call.mock.calls.filter(([tool]) => tool.name === 'save-board')).toHaveLength(1);
  expect(notices().at(-1)).toBe('A board named “Tasks” is there already.');
  expect(boardSync.show).toHaveBeenLastCalledWith('b0');
  expect(conn.close).toHaveBeenCalledTimes(2);
});
