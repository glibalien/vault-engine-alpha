import { afterEach, expect, it, vi } from 'vitest';
import { act, within } from '@testing-library/react';
import type { TAbstractFile } from 'obsidian';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';
import { NoteRelations } from '../../src/related/relations.js';
import { RelatedPanelView } from '../../src/related/related-panel-view.js';
import { fakeVault } from '../tasks/fake-vault.js';
import { TYPES, VAULT } from '../tasks/fixtures.js';

const task = (fields: string) => `---\ntypes:\n  - task\n${fields}---\n`;
const NOTES = (): Record<string, string> => ({
  'Projects/Project Alpha.md': '---\ntypes:\n  - project\n---\n',
  'Projects/Project Beta.md': '---\ntypes:\n  - project\n---\n',
  'Tasks/Plan the launch.md': task('status: open\nproject:\n  - "[[Project Alpha]]"\n'),
});

const views: RelatedPanelView[] = [];
afterEach(async () => { for (const view of views.splice(0)) await act(() => view.onClose()); });

/** The panel's sidebar view over a vault the test holds, with Obsidian's rename event to send. */
async function opened(active: string | null) {
  const vault = fakeVault(NOTES());
  type Rename = (file: TAbstractFile, oldPath: string) => void;
  const renames: Rename[] = [];
  const openFile = vi.fn();
  const app = {
    ...vault.app,
    vault: { ...vault.app.vault, on: (name: string, fn: Rename) => { if (name === 'rename') renames.push(fn); return {}; } },
    workspace: { getLeaf: () => ({ openFile }) },
  };
  const types = new Map(TYPES.map(type => [type.name, type]));
  const chips = new ObsidianTaskChips(app as never, {
    vault: () => ({ vocabulary: VAULT, timeZone: 'UTC' }), typeKey: () => 'types', notify: vi.fn(), write: vi.fn(), types: () => types,
  });
  const refresh = vi.fn();
  const plugin = {
    taskChips: chips, noteRelations: new NoteRelations(app as never, chips, () => types), noteTypes: { refresh },
    settings: { taskTools: true }, openTask: vi.fn(), activeNotePath: () => active,
  };
  const view = new RelatedPanelView({ app } as never, plugin as never);
  Object.assign(view, { registerEvent: () => {} });
  views.push(view);
  await act(() => view.onOpen());
  const ui = within(view.contentEl);
  /** Send Obsidian's rename event: for a note or a folder, with the path it had. */
  const renamed = (file: TAbstractFile, oldPath: string) => act(() => { for (const fn of renames) fn(file, oldPath); });
  /** Move a note as Obsidian does: the same note at a new path, and a rename saying where it was. */
  const move = (from: string, to: string) => {
    vault.notes.set(to, vault.notes.get(from)!);
    vault.notes.delete(from);
    return renamed(app.vault.getAbstractFileByPath(to)!, from);
  };
  return { view, ui, plugin, move, renamed, app, vault, refresh };
}
const heading = (ui: ReturnType<typeof within>) => ui.getByRole('heading', { level: 4 }).textContent;

it('shows the note being edited when it opens, and follows the next one', async () => {
  const { view, ui } = await opened('Projects/Project Alpha.md');
  expect(heading(ui)).toBe('Tasks 1');
  await act(() => view.follow('Projects/Project Beta.md'));
  expect(heading(ui)).toBe('Tasks 0');
  // Focusing a sidebar leaves no note being edited: the panel stays on the last one.
  await act(() => view.follow(null));
  expect(heading(ui)).toBe('Tasks 0');
});

it('keeps a note that is renamed, and one whose folder is moved', async () => {
  const { ui, plugin, move, renamed, vault } = await opened('Projects/Project Alpha.md');
  const newTask = () => act(() => ui.getByRole('button', { name: 'New task' }).click());
  // Another note's rename is not this panel's business.
  await move('Projects/Project Beta.md', 'Projects/Project Gamma.md');
  await newTask();
  expect(plugin.openTask).toHaveBeenCalledTimes(1);
  // Renamed: the panel is on the same note, under its new name.
  await move('Projects/Project Alpha.md', 'Projects/Project One.md');
  await newTask();
  expect(plugin.openTask).toHaveBeenLastCalledWith({ mode: 'create', preset: { project: ['[[Project One]]'] } });
  // Its folder moved: Obsidian sends a rename for the folder, then one for each note inside it.
  vault.dirs.add('Work');
  await renamed(vault.app.vault.getAbstractFileByPath('Work')!, 'Projects');
  await move('Projects/Project One.md', 'Work/Project One.md');
  await newTask();
  expect(plugin.openTask).toHaveBeenCalledTimes(3);
  expect(ui.queryByText('Open a note to see its related notes.')).toBeNull();
});

it('starts a new task filed under the note shown', async () => {
  const { ui, plugin } = await opened('Projects/Project Alpha.md');
  await act(() => ui.getByRole('button', { name: 'New task' }).click());
  expect(plugin.openTask).toHaveBeenCalledWith({ mode: 'create', preset: { project: ['[[Project Alpha]]'] } });
});

it('is the panel saved layouts hold, reads the types its lists are by, and follows the Task tools setting (#870)', async () => {
  const { view, ui, plugin, refresh } = await opened('Projects/Project Alpha.md');
  expect([view.getViewType(), view.getDisplayText()]).toEqual(['vault-task-panel', 'Related notes']);
  expect(refresh).toHaveBeenCalled();
  plugin.settings.taskTools = false;
  await act(() => view.draw());
  expect(ui.queryByRole('button', { name: 'New task' })).toBeNull();
  expect(heading(ui)).toBe('Tasks 1');
});
